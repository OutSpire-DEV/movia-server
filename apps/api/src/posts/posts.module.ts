import { perMin } from '../common/limits';
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiHeader } from '@nestjs/swagger';
import { Idempotent } from '../common/idempotency';
import { ReportTarget, Visibility } from '@prisma/client';
import { IsEnum, IsInt, IsOptional, IsString, Length, Min } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { mediaUrl } from '../common/media';
import { CursorQuery, cursorArgs, page } from '../common/pagination';
import { PrismaService } from '../common/prisma.service';
import { StorageService } from '../storage/storage.service';
import { postInclude, toPost, visibleWhere } from '../common/views';
import { NotificationsService } from '../notifications/notifications.module';
import { UploadsModule, UploadsService } from '../uploads/uploads.module';
import { UsersModule, UsersService } from '../users/users.module';

export class CreatePostDto {
  @IsString() frameId!: string;
  @IsString() @Length(1, 60) title!: string;
  @IsOptional() @IsString() @Length(0, 500) caption?: string;
  /** 업로드(POST_VIDEO) 완료 후 받은 key */
  @IsString() videoKey!: string;
  /** 업로드(THUMBNAIL) key. 없으면 서버 변환 때 만듦 */
  @IsOptional() @IsString() thumbnailKey?: string;
  @IsOptional() @IsInt() @Min(0) durationMs?: number;
  @IsOptional() @IsEnum(Visibility) visibility?: Visibility;
}

export class UpdatePostDto {
  /** 받은 version을 그대로 보내면, 그 사이 다른 기기에서 고쳤을 때 409(덮어쓰기 방지). 비우면 확인 안 함 */
  @IsOptional() @IsInt() @Min(1) version?: number;
  @IsOptional() @IsString() @Length(1, 60) title?: string;
  @IsOptional() @IsString() @Length(0, 500) caption?: string;
  @IsOptional() @IsEnum(Visibility) visibility?: Visibility;
}

export class CommentDto {
  @IsString() @Length(1, 500) body!: string;
}

export class ReportDto {
  @IsEnum(ReportTarget) targetType!: ReportTarget;
  @IsString() targetId!: string;
  @IsString() @Length(1, 300) reason!: string;
}

@Injectable()
export class PostsService {
  constructor(private prisma: PrismaService, private uploads: UploadsService, private users: UsersService, private noti: NotificationsService, private storage: StorageService) {}

  private async visible(id: string, meId?: string) {
    const p = await this.prisma.post.findFirst({ where: { AND: [{ id }, visibleWhere(meId, await this.users.followingIds(meId))] }, include: postInclude(meId) });
    if (!p) throw new NotFoundException('영상을 찾을 수 없습니다');
    return p;
  }

  async create(userId: string, dto: CreatePostDto) {
    const frame = await this.prisma.frame.findUnique({ where: { id: dto.frameId } });
    if (!frame || frame.status !== 'PUBLISHED') throw new BadRequestException('공개된 프레임이 아닙니다');
    await this.uploads.assertCompleted(userId, dto.videoKey, ['POST_VIDEO']);
    if (dto.thumbnailKey) await this.uploads.assertCompleted(userId, dto.thumbnailKey, ['THUMBNAIL']);
    const [p] = await this.prisma.$transaction([
      this.prisma.post.create({
        data: { userId, frameId: dto.frameId, title: dto.title, caption: dto.caption, videoKey: dto.videoKey, thumbnailKey: dto.thumbnailKey, durationMs: dto.durationMs, visibility: dto.visibility ?? 'PUBLIC' },
        include: postInclude(userId),
      }),
      this.prisma.frame.update({ where: { id: dto.frameId }, data: { useCount: { increment: 1 } } }),
    ]);
    return toPost(p);
  }

  async download(userId: string, id: string) {
    const p = await this.prisma.post.findUnique({ where: { id }, select: { userId: true, videoKey: true, deletedAt: true } });
    if (!p || p.deletedAt) throw new NotFoundException('영상을 찾을 수 없습니다');
    if (p.userId !== userId) throw new ForbiddenException('내 영상만 내려받을 수 있습니다');
    return { url: await this.storage.presignGet(p.videoKey, `movia-${id}.mp4`), expiresIn: Number(process.env.PRESIGN_TTL_SECONDS ?? 900) };
  }

  async get(id: string, meId?: string) {
    return toPost(await this.visible(id, meId));
  }

  async update(userId: string, id: string, dto: UpdatePostDto) {
    const p = await this.prisma.post.findUnique({ where: { id } });
    if (!p || p.deletedAt) throw new NotFoundException('영상을 찾을 수 없습니다');
    if (p.userId !== userId) throw new ForbiddenException('내 영상이 아닙니다');
    const { version, ...data } = dto;
    const r = await this.prisma.post.updateMany({
      where: { id, deletedAt: null, ...(version !== undefined ? { version } : {}) },
      data: { ...data, version: { increment: 1 } },
    });
    if (!r.count) throw new ConflictException({ code: 'VERSION_CONFLICT', message: '다른 곳에서 먼저 고쳤습니다. 새로 불러온 뒤 다시 고치세요' });
    return this.get(id, userId);
  }

  async remove(user: AuthUser, id: string) {
    const p = await this.prisma.post.findUnique({ where: { id } });
    if (!p || p.deletedAt) throw new NotFoundException('영상을 찾을 수 없습니다');
    if (p.userId !== user.id && user.role !== 'ADMIN') throw new ForbiddenException('내 영상이 아닙니다');
    await this.prisma.post.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date() } });
    return { deleted: true };
  }

  async view(id: string) {
    await this.prisma.post.updateMany({ where: { id, deletedAt: null }, data: { viewCount: { increment: 1 } } });
    const p = await this.prisma.post.findUnique({ where: { id }, select: { viewCount: true } });
    return { viewCount: p?.viewCount ?? 0 };
  }

  async like(userId: string, id: string) {
    const p = await this.visible(id, userId);
    // 같은 사람이 동시에 50번 눌러도: 행은 ON CONFLICT DO NOTHING으로 하나, 숫자는 실제로 넣은 경우만 같은 트랜잭션에서 +1
    const added = await this.prisma.$transaction(async (tx) => {
      const r = await tx.like.createMany({ data: [{ userId, postId: id }], skipDuplicates: true });
      if (r.count) await tx.post.update({ where: { id }, data: { likeCount: { increment: r.count } } });
      return r.count;
    });
    if (added) await this.noti.notify(p.userId, userId, 'LIKE', { postId: id });
    return this.counts(id, true, undefined);
  }

  /** Creator's Pick: 프레임을 만든 크리에이터가 팬의 공개 영상을 골라 줌(on) 또는 취소. 팬에게 알림 */
  async pick(userId: string, id: string, on: boolean) {
    const p = await this.prisma.post.findUnique({ where: { id }, include: { frame: { include: { creator: { select: { userId: true } } } } } });
    if (!p || p.deletedAt) throw new NotFoundException('영상을 찾을 수 없습니다');
    if (p.frame.creator.userId !== userId) throw new ForbiddenException('이 프레임의 크리에이터만 고를 수 있습니다');
    if (on && p.visibility !== 'PUBLIC') throw new BadRequestException('공개 영상만 고를 수 있습니다');
    // 동시에 여러 번 눌러도 알림은 실제로 바뀐 한 번만
    const r = await this.prisma.post.updateMany({ where: { id, deletedAt: null, pickedAt: on ? null : { not: null } }, data: { pickedAt: on ? new Date() : null } });
    if (on && r.count) await this.noti.notify(p.userId, userId, 'CREATOR_PICK', { postId: id, frameId: p.frameId });
    return this.get(id, userId);
  }

  /** 프레임의 Creator's Pick 목록(공개 영상, 최근 고른 순) */
  async picks(frameId: string, meId: string | undefined, q: CursorQuery) {
    const { limit, ...args } = cursorArgs(q);
    const rows = await this.prisma.post.findMany({
      where: { frameId, deletedAt: null, visibility: 'PUBLIC', pickedAt: { not: null } },
      orderBy: [{ pickedAt: 'desc' }, { id: 'desc' }],
      include: postInclude(meId),
      ...args,
    });
    const r = page(rows, limit);
    return { ...r, data: r.data.map(toPost) };
  }

  async unlike(userId: string, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.like.deleteMany({ where: { userId, postId: id } });
      if (r.count) await tx.post.update({ where: { id }, data: { likeCount: { decrement: r.count } } });
    });
    return this.counts(id, false, undefined);
  }

  async save(userId: string, id: string) {
    await this.visible(id, userId);
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.save.createMany({ data: [{ userId, postId: id }], skipDuplicates: true });
      if (r.count) await tx.post.update({ where: { id }, data: { saveCount: { increment: r.count } } });
    });
    return this.counts(id, undefined, true);
  }

  async unsave(userId: string, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.save.deleteMany({ where: { userId, postId: id } });
      if (r.count) await tx.post.update({ where: { id }, data: { saveCount: { decrement: r.count } } });
    });
    return this.counts(id, undefined, false);
  }

  private async counts(id: string, liked?: boolean, saved?: boolean) {
    const p = await this.prisma.post.findUniqueOrThrow({ where: { id }, select: { likeCount: true, saveCount: true, commentCount: true } });
    return { postId: id, ...p, ...(liked !== undefined ? { likedByMe: liked } : {}), ...(saved !== undefined ? { savedByMe: saved } : {}) };
  }

  async comments(id: string, meId: string | undefined, q: CursorQuery) {
    await this.visible(id, meId);
    const { limit, ...args } = cursorArgs(q);
    const rows = await this.prisma.comment.findMany({
      where: { postId: id, deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: { user: { select: { id: true, nickname: true, avatarUrl: true } } },
      ...args,
    });
    const r = page(rows, limit);
    return { ...r, data: r.data.map((c) => ({ id: c.id, body: c.body, createdAt: c.createdAt, user: { ...c.user, avatarUrl: mediaUrl(c.user.avatarUrl) }, mine: c.userId === meId })) };
  }

  async comment(userId: string, id: string, dto: CommentDto) {
    const p = await this.visible(id, userId);
    const [c] = await this.prisma.$transaction([
      this.prisma.comment.create({ data: { postId: id, userId, body: dto.body.trim() }, include: { user: { select: { id: true, nickname: true, avatarUrl: true } } } }),
      this.prisma.post.update({ where: { id }, data: { commentCount: { increment: 1 } } }),
    ]);
    await this.noti.notify(p.userId, userId, 'COMMENT', { postId: id, commentId: c.id });
    return { id: c.id, body: c.body, createdAt: c.createdAt, user: c.user, mine: true };
  }

  async deleteComment(user: AuthUser, commentId: string) {
    const c = await this.prisma.comment.findUnique({ where: { id: commentId }, include: { post: true } });
    if (!c || c.deletedAt) throw new NotFoundException('댓글을 찾을 수 없습니다');
    // 댓글 쓴 사람, 영상 주인, 관리자만
    if (c.userId !== user.id && c.post.userId !== user.id && user.role !== 'ADMIN') throw new ForbiddenException('지울 수 없습니다');
    // 동시에 두 번 지워도 숫자는 한 번만 줄어듦
    await this.prisma.$transaction(async (tx) => {
      const r = await tx.comment.updateMany({ where: { id: commentId, deletedAt: null }, data: { deletedAt: new Date() } });
      if (r.count) await tx.post.update({ where: { id: c.postId }, data: { commentCount: { decrement: 1 } } });
    });
    return { deleted: true };
  }

  async report(userId: string, dto: ReportDto) {
    const r = await this.prisma.report.create({ data: { reporterId: userId, ...dto } });
    return { id: r.id, received: true };
  }
}

@ApiTags('posts')
@ApiBearerAuth()
@Controller()
export class PostsController {
  constructor(private svc: PostsService) {}

  @Post('posts')
  @Idempotent()
  @Throttle(perMin(10))
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: '재시도해도 한 번만 만들어지게(8~128자, 24시간)' })
  @ApiOperation({ summary: '챌린지 영상 올리기', description: '순서: 업로드(POST_VIDEO) 완료 → 여기에 videoKey + frameId' })
  create(@CurrentUser() u: AuthUser, @Body() dto: CreatePostDto) {
    return this.svc.create(u.id, dto);
  }

  @Public()
  @Get('posts/:id')
  @ApiOperation({ summary: '영상 상세(시청)' })
  get(@Param('id') id: string, @CurrentUser() u?: AuthUser) {
    return this.svc.get(id, u?.id);
  }

  @Get('posts/:id/download')
  @ApiOperation({ summary: '내 영상 내려받기(서명 URL, 파일로 저장)', description: '내 게시물만. 인스타·틱톡에 올리거나 폰에 저장할 때' })
  download(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.download(u.id, id);
  }

  @Patch('posts/:id')
  @ApiOperation({ summary: '내 영상 제목·설명·공개 범위 수정' })
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: UpdatePostDto) {
    return this.svc.update(u.id, id, dto);
  }

  @Delete('posts/:id')
  @ApiOperation({ summary: '내 영상 삭제' })
  remove(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.remove(u, id);
  }

  @Public()
  @Post('posts/:id/view')
  @HttpCode(200)
  @Throttle(perMin(30))
  @ApiOperation({ summary: '조회수 +1', description: '영상 재생이 시작될 때 한 번' })
  view(@Param('id') id: string) {
    return this.svc.view(id);
  }

  @Post('posts/:id/like')
  @HttpCode(200)
  @Throttle(perMin(60))
  @ApiOperation({ summary: '좋아요' })
  like(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.like(u.id, id);
  }

  @Post('posts/:id/pick')
  @HttpCode(200)
  @Throttle(perMin(60))
  @ApiOperation({ summary: "Creator's Pick: 내 프레임으로 찍은 팬 영상 골라 주기", description: '이 프레임의 크리에이터만. 공개 영상만. 팬에게 CREATOR_PICK 알림' })
  pick(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.pick(u.id, id, true);
  }

  @Delete('posts/:id/pick')
  @ApiOperation({ summary: "Creator's Pick 취소" })
  unpick(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.pick(u.id, id, false);
  }

  @Public()
  @Get('frames/:id/picks')
  @ApiOperation({ summary: "프레임의 Creator's Pick 목록", description: '크리에이터가 고른 공개 팬 영상, 최근 고른 순(커서)' })
  picks(@Param('id') id: string, @Query() q: CursorQuery, @CurrentUser() u?: AuthUser) {
    return this.svc.picks(id, u?.id, q);
  }

  @Delete('posts/:id/like')
  @ApiOperation({ summary: '좋아요 취소' })
  unlike(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.unlike(u.id, id);
  }

  @Post('posts/:id/save')
  @HttpCode(200)
  @Throttle(perMin(60))
  @ApiOperation({ summary: '저장' })
  save(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.save(u.id, id);
  }

  @Delete('posts/:id/save')
  @ApiOperation({ summary: '저장 취소' })
  unsave(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.unsave(u.id, id);
  }

  @Public()
  @Get('posts/:id/comments')
  @ApiOperation({ summary: '댓글 목록(최신순)' })
  comments(@Param('id') id: string, @Query() q: CursorQuery, @CurrentUser() u?: AuthUser) {
    return this.svc.comments(id, u?.id, q);
  }

  @Post('posts/:id/comments')
  @Idempotent()
  @Throttle(perMin(20))
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: '재시도해도 댓글이 한 번만 달리게' })
  @ApiOperation({ summary: '댓글 쓰기' })
  comment(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: CommentDto) {
    return this.svc.comment(u.id, id, dto);
  }

  @Delete('comments/:id')
  @ApiOperation({ summary: '댓글 삭제', description: '쓴 사람·영상 주인·관리자' })
  deleteComment(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.deleteComment(u, id);
  }

  @Post('reports')
  @ApiOperation({ summary: '신고(영상·댓글·사용자·프레임)' })
  report(@CurrentUser() u: AuthUser, @Body() dto: ReportDto) {
    return this.svc.report(u.id, dto);
  }
}

@Module({ imports: [UploadsModule, UsersModule], controllers: [PostsController], providers: [PostsService] })
export class PostsModule {}
