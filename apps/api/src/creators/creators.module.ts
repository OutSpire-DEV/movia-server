import { Body, Controller, ForbiddenException, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser, Public, Roles } from '../common/decorators';
import { mediaUrl } from '../common/media';
import { CursorQuery, cursorArgs, page } from '../common/pagination';
import { PrismaService } from '../common/prisma.service';
import { toFrame } from '../common/views';

export class ApplyCreatorDto {
  /** 채널 주소에 쓰는 이름(영문 소문자·숫자·_ . 3~30자) */
  @IsString() @Matches(/^[a-z0-9_.]{3,30}$/) handle!: string;
  @IsString() @Length(1, 40) displayName!: string;
  @IsOptional() @IsString() @MaxLength(300) bio?: string;
}

@Injectable()
export class CreatorsService {
  constructor(private prisma: PrismaService) {}

  private out(c: any) {
    return {
      id: c.id, userId: c.userId, handle: c.handle, displayName: c.displayName, bio: c.bio, avatarUrl: mediaUrl(c.avatarUrl),
      followerCount: c.user?._count?.followers ?? undefined, frameCount: c._count?.frames ?? undefined,
    };
  }

  async list(q: CursorQuery) {
    const { limit, ...args } = cursorArgs(q);
    const rows = await this.prisma.creator.findMany({
      where: { status: 'APPROVED' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: { user: { select: { _count: { select: { followers: true } } } }, _count: { select: { frames: { where: { status: 'PUBLISHED' } } } } },
      ...args,
    });
    const r = page(rows, limit);
    return { ...r, data: r.data.map((c) => this.out(c)) };
  }

  /** 실시간 hot 크리에이터: 최근 7일 그 크리에이터 프레임으로 만든 영상의 좋아요·댓글·조회 + 새 팔로워 */
  async hot(limit = 10) {
    const rows = await this.prisma.$queryRaw<{ id: string; score: number }[]>`
      SELECT c.id,
        COALESCE((SELECT SUM(p."likeCount" * 2 + p."commentCount" * 3 + p."viewCount" * 0.1)
                  FROM "Post" p JOIN "Frame" f ON f.id = p."frameId"
                  WHERE f."creatorId" = c.id AND p."deletedAt" IS NULL AND p."createdAt" > now() - interval '7 days'), 0)
        + COALESCE((SELECT COUNT(*) * 5 FROM "Follow" fo WHERE fo."followeeId" = c."userId" AND fo."createdAt" > now() - interval '7 days'), 0)
        AS score
      FROM "Creator" c WHERE c.status = 'APPROVED'
      ORDER BY score DESC, c."createdAt" DESC LIMIT ${limit}`;
    const map = new Map(rows.map((r) => [r.id, Number(r.score)]));
    const cs = await this.prisma.creator.findMany({
      where: { id: { in: rows.map((r) => r.id) } },
      include: { user: { select: { _count: { select: { followers: true } } } }, _count: { select: { frames: { where: { status: 'PUBLISHED' } } } } },
    });
    return cs.map((c) => ({ ...this.out(c), hotScore: map.get(c.id) ?? 0 })).sort((a, b) => b.hotScore - a.hotScore);
  }

  async byHandle(handle: string, meId?: string) {
    const c = await this.prisma.creator.findUnique({
      where: { handle },
      include: {
        user: { select: { _count: { select: { followers: true } } } },
        frames: { where: { status: 'PUBLISHED' }, orderBy: { publishedAt: 'desc' }, take: 30, include: { song: true } },
      },
    });
    if (!c || c.status !== 'APPROVED') throw new NotFoundException('크리에이터를 찾을 수 없습니다');
    const isFollowing = meId ? !!(await this.prisma.follow.findUnique({ where: { followerId_followeeId: { followerId: meId, followeeId: c.userId } } })) : false;
    return { ...this.out(c), isFollowing, frames: c.frames.map((f) => toFrame({ ...f, creator: c })) };
  }

  async apply(userId: string, dto: ApplyCreatorDto) {
    const auto = process.env.AUTO_APPROVE_CREATORS !== 'false';
    const c = await this.prisma.creator.create({
      data: { userId, handle: dto.handle, displayName: dto.displayName, bio: dto.bio, status: auto ? 'APPROVED' : 'PENDING' },
    });
    if (auto) await this.prisma.user.update({ where: { id: userId }, data: { role: 'CREATOR' } });
    return { id: c.id, handle: c.handle, status: c.status, note: auto ? '데모 설정(AUTO_APPROVE_CREATORS)으로 바로 승인됨. 다시 로그인하면 CREATOR 권한' : '관리자 승인 대기' };
  }

  async approve(id: string) {
    const c = await this.prisma.creator.update({ where: { id }, data: { status: 'APPROVED' } });
    await this.prisma.user.update({ where: { id: c.userId }, data: { role: 'CREATOR' } });
    return { id, status: 'APPROVED' };
  }

  async mine(userId: string) {
    const c = await this.prisma.creator.findUnique({ where: { userId } });
    if (!c) throw new ForbiddenException('크리에이터가 아닙니다');
    return c;
  }
}

@ApiTags('creators')
@ApiBearerAuth()
@Controller('creators')
export class CreatorsController {
  constructor(private svc: CreatorsService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: '탐색 탭: 크리에이터 목록' })
  list(@Query() q: CursorQuery) {
    return this.svc.list(q);
  }

  @Public()
  @Get('hot')
  @ApiOperation({ summary: '챌린지 탭: 실시간 hot 크리에이터', description: '최근 7일 좋아요×2 + 댓글×3 + 조회×0.1 + 새 팔로워×5' })
  hot() {
    return this.svc.hot();
  }

  @Post('apply')
  @ApiOperation({ summary: '크리에이터 신청', description: '데모에서는 AUTO_APPROVE_CREATORS(기본 true)로 바로 승인' })
  apply(@CurrentUser() u: AuthUser, @Body() dto: ApplyCreatorDto) {
    return this.svc.apply(u.id, dto);
  }

  @Roles('ADMIN')
  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: '(관리자) 크리에이터 승인' })
  approve(@Param('id') id: string) {
    return this.svc.approve(id);
  }

  @Public()
  @Get(':handle')
  @ApiOperation({ summary: '크리에이터 채널(프로필 + 공개 프레임)' })
  byHandle(@Param('handle') handle: string, @CurrentUser() u?: AuthUser) {
    return this.svc.byHandle(handle, u?.id);
  }
}

@Module({ controllers: [CreatorsController], providers: [CreatorsService], exports: [CreatorsService] })
export class CreatorsModule {}
