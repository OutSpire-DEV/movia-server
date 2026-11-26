import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../common/decorators';
import { PrismaService, ShutdownState } from '../common/prisma.service';

const STARTED = Date.now();
const version = () => process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? 'local';

type Q = { status: string; n: bigint | number; oldest: Date | null };

@ApiTags('health')
@Controller('health')
@Public()
@SkipThrottle()
export class HealthController {
  constructor(private prisma: PrismaService, private shutdown: ShutdownState) {}

  @Get()
  @ApiOperation({ summary: '헬스체크(Render healthCheckPath·외부 가동 확인)', description: 'DB까지 확인. 종료 중이면 503(드레인)' })
  async health() {
    if (this.shutdown.draining) throw new ServiceUnavailableException('종료 중');
    const t = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException('DB 연결 실패');
    }
    return { status: 'ok', db: 'ok', dbMs: Date.now() - t, version: version(), uptimeSec: Math.round((Date.now() - STARTED) / 1000), time: new Date().toISOString() };
  }

  @Get('deep')
  @ApiOperation({
    summary: '운영 지표(작업 대기열)',
    description: '배경 제거(ProcessingJob)·서버 합성(CompositeJob)·편집 렌더(RenderJob)의 상태별 개수, 가장 오래 기다린 작업(초), 24시간 실패 수. 개인정보 없음',
  })
  async deep() {
    const base = await this.health();
    const queue = async (table: 'ProcessingJob' | 'CompositeJob' | 'RenderJob') => {
      const rows = await this.prisma.$queryRawUnsafe<Q[]>(
        `SELECT status::text AS status, count(*) AS n, min("createdAt") FILTER (WHERE status = 'QUEUED') AS oldest FROM "${table}" GROUP BY status`,
      );
      const failed24h = await this.prisma.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM "${table}" WHERE status = 'FAILED' AND "finishedAt" >= now() - interval '24 hours'`,
      );
      const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
      const oldest = rows.find((r) => r.status === 'QUEUED')?.oldest ?? null;
      return {
        queued: by.QUEUED ?? 0, running: by.RUNNING ?? 0, done: by.DONE ?? 0, failed: by.FAILED ?? 0,
        oldestQueuedSec: oldest ? Math.round((Date.now() - new Date(oldest).getTime()) / 1000) : null,
        failed24h: Number(failed24h[0]?.n ?? 0),
      };
    };
    const [frames, composites, renders] = await Promise.all([queue('ProcessingJob'), queue('CompositeJob'), queue('RenderJob')]);
    const mem = process.memoryUsage();
    return {
      ...base,
      queues: { frames, composites, renders },
      workflows: !!(process.env.RENDER_API_KEY && process.env.RENDER_WORKFLOW),
      memoryMb: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
    };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
