import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { IsIn, IsOptional } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { CursorQuery, cursorArgs, offsetCursor, offsetFrom, page } from '../common/pagination';
import { PrismaService } from '../common/prisma.service';
import { postInclude, toFrame, toPost, visibleWhere } from '../common/views';
import { UsersModule, UsersService } from '../users/users.module';

export class TrendQuery extends CursorQuery {
  @ApiPropertyOptional({ enum: ['24h', '7d', '30d'], default: '7d' })
  @IsOptional() @IsIn(['24h', '7d', '30d'])
  period?: '24h' | '7d' | '30d' = '7d';
}

const INTERVAL = { '24h': '24 hours', '7d': '7 days', '30d': '30 days' } as const;

/**
 * hot 점수 = (좋아요×2 + 댓글×3 + 조회×0.1) / (지난 시간(시간) + 2)^1.5
 * 새 영상이 반응을 빨리 얻으면 위로, 시간이 지나면 자연히 내려감
 */
const HOT = Prisma.sql`("likeCount" * 2 + "commentCount" * 3 + "viewCount" * 0.1) / power(extract(epoch from (now() - "createdAt")) / 3600 + 2, 1.5)`;

@Injectable()
export class FeedsService {
  constructor(private prisma: PrismaService, private users: UsersService) {}

  private async byIds(ids: string[], meId?: string) {
    const rows = await this.prisma.post.findMany({ where: { id: { in: ids } }, include: postInclude(meId) });
    const m = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => m.get(id)).filter(Boolean).map(toPost);
  }

  async hot(meId: string | undefined, q: TrendQuery, excludeMine = false) {
    const limit = q.limit ?? 20;
    const off = offsetFrom(q.cursor);
    const since = INTERVAL[q.period ?? '7d'];
    const rows = await this.prisma.$queryRaw<{ id: string; score: number }[]>`
      SELECT id, ${HOT} AS score FROM "Post"
      WHERE "deletedAt" IS NULL AND visibility = 'PUBLIC' AND "createdAt" > now() - ${since}::interval
      ${excludeMine && meId ? Prisma.sql`AND "userId" <> ${meId}` : Prisma.empty}
      ORDER BY score DESC, "createdAt" DESC
      OFFSET ${off} LIMIT ${limit + 1}`;
    const ids = rows.slice(0, limit).map((r) => r.id);
    const score = new Map(rows.map((r) => [r.id, Number(r.score)]));
    const data = (await this.byIds(ids, meId)).map((p) => ({ ...p, hotScore: Math.round((score.get(p.id) ?? 0) * 1000) / 1000 }));
    return { data, meta: { nextCursor: rows.length > limit ? offsetCursor(off + limit) : null } };
  }

  async following(meId: string, q: CursorQuery) {
    const ids = await this.users.followingIds(meId);
    if (!ids.length) return { data: [], meta: { nextCursor: null, hint: '팔로우한 사람이 없습니다' } };
    const { limit, ...args } = cursorArgs(q);
    const rows = await this.prisma.post.findMany({
      where: { AND: [{ userId: { in: ids } }, visibleWhere(meId, ids)] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: postInclude(meId),
      ...args,
    });
    const r = page(rows, limit);
    return { ...r, data: r.data.map(toPost) };
  }

  /** 홈 탭 한 번에: 알림 수 + 추천 10 + 구독한 사람 최신 10 */
  async home(meId?: string) {
    const [recommended, following, unread] = await Promise.all([
      this.hot(meId, { limit: 10, period: '30d' }, true),
      meId ? this.following(meId, { limit: 10 }) : Promise.resolve({ data: [], meta: { nextCursor: null } }),
      meId ? this.prisma.notification.count({ where: { recipientId: meId, readAt: null } }) : Promise.resolve(0),
    ]);
    return { unreadNotifications: unread, recommended: recommended.data, recommendedNextCursor: recommended.meta.nextCursor, following: following.data };
  }

  /** 탐색 탭 실시간 트렌드: 최근 영상이 많이 만들어진 프레임(= 챌린지) */
  async trendingFrames(q: TrendQuery) {
    const limit = q.limit ?? 20;
    const off = offsetFrom(q.cursor);
    const since = INTERVAL[q.period ?? '7d'];
    const rows = await this.prisma.$queryRaw<{ id: string; recent: number }[]>`
      SELECT f.id, COUNT(p.id)::int AS recent
      FROM "Frame" f LEFT JOIN "Post" p ON p."frameId" = f.id AND p."deletedAt" IS NULL AND p."createdAt" > now() - ${since}::interval
      WHERE f.status = 'PUBLISHED'
      GROUP BY f.id ORDER BY recent DESC, f."publishedAt" DESC
      OFFSET ${off} LIMIT ${limit + 1}`;
    const ids = rows.slice(0, limit).map((r) => r.id);
    const recent = new Map(rows.map((r) => [r.id, Number(r.recent)]));
    const fs = await this.prisma.frame.findMany({ where: { id: { in: ids } }, include: { creator: true, song: true } });
    const m = new Map(fs.map((f) => [f.id, f]));
    const data = ids.map((id) => m.get(id)).filter(Boolean).map((f) => ({ ...toFrame(f), recentPosts: recent.get(f!.id) ?? 0 }));
    return { data, meta: { nextCursor: rows.length > limit ? offsetCursor(off + limit) : null } };
  }
}

@ApiTags('feeds')
@ApiBearerAuth()
@Controller('feeds')
export class FeedsController {
  constructor(private svc: FeedsService) {}

  @Public()
  @Get('home')
  @ApiOperation({ summary: '홈 탭(한 번에)', description: '안 읽은 알림 수 + 추천 챌린지 10 + 구독한 사람 최신 영상 10. 더 보기는 /feeds/recommended, /feeds/following' })
  home(@CurrentUser() u?: AuthUser) {
    return this.svc.home(u?.id);
  }

  @Public()
  @Get('recommended')
  @ApiOperation({ summary: '추천 챌린지 영상(hot 점수, 최근 30일)' })
  recommended(@Query() q: CursorQuery, @CurrentUser() u?: AuthUser) {
    return this.svc.hot(u?.id, { ...q, period: '30d' }, true);
  }

  @Get('following')
  @ApiOperation({ summary: '구독한 사람의 최신 영상' })
  following(@CurrentUser() u: AuthUser, @Query() q: CursorQuery) {
    return this.svc.following(u.id, q);
  }

  @Public()
  @Get('hot')
  @ApiOperation({ summary: '챌린지 탭: 실시간 hot 보드', description: 'hot = (좋아요×2 + 댓글×3 + 조회×0.1) / (경과 시간+2)^1.5, period 24h/7d/30d' })
  hot(@Query() q: TrendQuery, @CurrentUser() u?: AuthUser) {
    return this.svc.hot(u?.id, q);
  }

  @Public()
  @Get('trending-frames')
  @ApiOperation({ summary: '탐색 탭: 실시간 트렌드 챌린지(프레임)', description: '최근 그 프레임으로 올라온 영상 수 순서 → "챌린지 하기" 버튼은 프레임 id로 촬영 화면' })
  trendingFrames(@Query() q: TrendQuery) {
    return this.svc.trendingFrames(q);
  }
}

@Module({ imports: [UsersModule], controllers: [FeedsController], providers: [FeedsService] })
export class FeedsModule {}
