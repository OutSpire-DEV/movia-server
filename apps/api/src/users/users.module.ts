import { perMin } from '../common/limits';
import { Throttle } from '@nestjs/throttler';
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { mediaUrl } from '../common/media';
import { CursorQuery, cursorArgs, decodeKeyset, encodeKeyset, page } from '../common/pagination';
import { PrismaService } from '../common/prisma.service';
import { postInclude, toPost, visibleWhere } from '../common/views';
import { NotificationsService } from '../notifications/notifications.module';

export class UpdateMeDto {
  @IsOptional() @IsString() @Length(1, 20) nickname?: string;
  @IsOptional() @IsString() @MaxLength(150) bio?: string;
  /** ISO 3166-1 두 글자(IN, KR) */
  @IsOptional() @IsString() @Length(2, 2) country?: string;
  /** 업로드(AVATAR)로 받은 key */
  @IsOptional() @IsString() avatarKey?: string;
}

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService, private noti: NotificationsService) {}

  async followingIds(userId?: string) {
    if (!userId) return [];
    const r = await this.prisma.follow.findMany({ where: { followerId: userId }, select: { followeeId: true } });
    return r.map((x) => x.followeeId);
  }

  async profile(id: string, meId?: string) {
    const u = await this.prisma.user.findUnique({
      where: { id },
      include: { creator: true, _count: { select: { followers: true, following: true, posts: { where: { deletedAt: null } } } } },
    });
    if (!u) throw new NotFoundException('사용자를 찾을 수 없습니다');
    const isFollowing = meId ? !!(await this.prisma.follow.findUnique({ where: { followerId_followeeId: { followerId: meId, followeeId: id } } })) : false;
    return {
      id: u.id, nickname: u.nickname, avatarUrl: mediaUrl(u.avatarUrl), bio: u.bio, country: u.country, role: u.role,
      creator: u.creator && u.creator.status === 'APPROVED' ? { id: u.creator.id, handle: u.creator.handle, displayName: u.creator.displayName } : null,
      followerCount: u._count.followers, followingCount: u._count.following, postCount: u._count.posts, isFollowing,
    };
  }

  async me(id: string) {
    const p = await this.profile(id);
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id }, include: { creator: true } });
    return {
      ...p, email: u.email, provider: u.provider,
      creatorApplication: u.creator ? { handle: u.creator.handle, status: u.creator.status } : null,
      premium: { active: u.isPremium, available: false, comingSoon: true },
      mileage: { enabled: false },
    };
  }

  async update(id: string, dto: UpdateMeDto) {
    await this.prisma.user.update({
      where: { id },
      data: { nickname: dto.nickname, bio: dto.bio, country: dto.country?.toUpperCase(), avatarUrl: dto.avatarKey },
    });
    return this.me(id);
  }

  async remove(id: string) {
    await this.prisma.user.delete({ where: { id } });
    return { deleted: true };
  }

  async follow(me: string, target: string) {
    if (me === target) throw new BadRequestException('자기 자신은 팔로우할 수 없습니다');
    await this.prisma.user.findUniqueOrThrow({ where: { id: target } });
    // 동시에 여러 번 눌러도 한 줄만(ON CONFLICT DO NOTHING), 알림도 처음 한 번만
    const r = await this.prisma.follow.createMany({ data: [{ followerId: me, followeeId: target }], skipDuplicates: true });
    if (r.count) await this.noti.notify(target, me, 'FOLLOW');
    return { following: true };
  }

  async unfollow(me: string, target: string) {
    await this.prisma.follow.deleteMany({ where: { followerId: me, followeeId: target } });
    return { following: false };
  }

  async followList(id: string, which: 'followers' | 'following', q: CursorQuery) {
    const limit = q.limit ?? 20;
    // 키셋 커서(createdAt + 상대 id): 목록을 넘기는 사이 새 팔로우가 생겨도 겹치거나 빠지지 않음
    const other = which === 'followers' ? 'followerId' : 'followeeId';
    const c = decodeKeyset(q.cursor);
    const rows = await this.prisma.follow.findMany({
      where: {
        ...(which === 'followers' ? { followeeId: id } : { followerId: id }),
        ...(c ? { OR: [{ createdAt: { lt: c.at } }, { createdAt: c.at, [other]: { lt: c.id } }] } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { [other]: 'desc' }],
      take: limit + 1,
      include: { [which === 'followers' ? 'follower' : 'followee']: { select: { id: true, nickname: true, avatarUrl: true } } },
    });
    const items = rows.slice(0, limit);
    const last: any = items[items.length - 1];
    return {
      data: items.map((r: any) => {
        const u = which === 'followers' ? r.follower : r.followee;
        return { ...u, avatarUrl: mediaUrl(u.avatarUrl) };
      }),
      meta: { nextCursor: rows.length > limit && last ? encodeKeyset(last.createdAt, last[other]) : null },
    };
  }

  async posts(userId: string, meId: string | undefined, q: CursorQuery) {
    const { limit, ...args } = cursorArgs(q);
    const rows = await this.prisma.post.findMany({
      where: { AND: [{ userId }, visibleWhere(meId, await this.followingIds(meId))] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: postInclude(meId),
      ...args,
    });
    const r = page(rows, limit);
    return { ...r, data: r.data.map(toPost) };
  }

  async saved(meId: string, q: CursorQuery) {
    const limit = q.limit ?? 20;
    const rows = await this.prisma.save.findMany({
      where: { userId: meId, post: { deletedAt: null } },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      ...(q.cursor ? { cursor: { userId_postId: { userId: meId, postId: q.cursor } }, skip: 1 } : {}),
      include: { post: { include: postInclude(meId) } },
    });
    const items = rows.slice(0, limit);
    return { data: items.map((s) => toPost(s.post)), meta: { nextCursor: rows.length > limit ? items[items.length - 1].postId : null } };
  }
}

@ApiTags('users')
@ApiBearerAuth()
@Controller()
export class UsersController {
  constructor(private svc: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: '마이페이지: 내 정보', description: '팔로워·팔로잉·게시물 수, premium(comingSoon), 크리에이터 신청 상태' })
  me(@CurrentUser() u: AuthUser) {
    return this.svc.me(u.id);
  }

  @Patch('me')
  @ApiOperation({ summary: '내 정보 수정' })
  update(@CurrentUser() u: AuthUser, @Body() dto: UpdateMeDto) {
    return this.svc.update(u.id, dto);
  }

  @Delete('me')
  @ApiOperation({ summary: '회원 탈퇴', description: '내 게시물·좋아요·댓글이 모두 지워짐' })
  remove(@CurrentUser() u: AuthUser) {
    return this.svc.remove(u.id);
  }

  @Get('me/posts')
  @ApiOperation({ summary: '마이페이지: 내 챌린지(비공개 포함)' })
  myPosts(@CurrentUser() u: AuthUser, @Query() q: CursorQuery) {
    return this.svc.posts(u.id, u.id, q);
  }

  @Get('me/saves')
  @ApiOperation({ summary: '마이페이지: 저장한 영상' })
  saves(@CurrentUser() u: AuthUser, @Query() q: CursorQuery) {
    return this.svc.saved(u.id, q);
  }

  @Public()
  @Get('users/:id')
  @ApiOperation({ summary: '다른 사용자 프로필' })
  profile(@Param('id') id: string, @CurrentUser() u?: AuthUser) {
    return this.svc.profile(id, u?.id);
  }

  @Public()
  @Get('users/:id/posts')
  @ApiOperation({ summary: '사용자의 공개 챌린지 영상' })
  posts(@Param('id') id: string, @Query() q: CursorQuery, @CurrentUser() u?: AuthUser) {
    return this.svc.posts(id, u?.id, q);
  }

  @Public()
  @Get('users/:id/followers')
  @ApiOperation({ summary: '팔로워 목록' })
  followers(@Param('id') id: string, @Query() q: CursorQuery) {
    return this.svc.followList(id, 'followers', q);
  }

  @Public()
  @Get('users/:id/following')
  @ApiOperation({ summary: '팔로잉 목록' })
  following(@Param('id') id: string, @Query() q: CursorQuery) {
    return this.svc.followList(id, 'following', q);
  }

  @Post('users/:id/follow')
  @Throttle(perMin(60))
  @HttpCode(200)
  @ApiOperation({ summary: '팔로우(구독)' })
  follow(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.follow(u.id, id);
  }

  @Delete('users/:id/follow')
  @ApiOperation({ summary: '팔로우 취소' })
  unfollow(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.unfollow(u.id, id);
  }
}

@Module({ controllers: [UsersController], providers: [UsersService], exports: [UsersService] })
export class UsersModule {}
