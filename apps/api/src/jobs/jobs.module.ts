import { BadRequestException, Body, CanActivate, ConflictException, Controller, ExecutionContext, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { timingSafeEqual } from 'crypto';
import { Public } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { NotificationsService } from '../notifications/notifications.module';
import { StorageService } from '../storage/storage.service';

/** 워커 전용: X-Worker-Token 헤더가 WORKER_TOKEN과 같아야 함 */
@Injectable()
export class WorkerTokenGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const want = process.env.WORKER_TOKEN;
    const got = ctx.switchToHttp().getRequest().headers['x-worker-token'];
    if (!want || typeof got !== 'string' || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want)))
      throw new UnauthorizedException('워커 토큰이 맞지 않습니다');
    return true;
  }
}

export class CompleteJobDto {
  /** 위 절반 색·아래 절반 마스크(stacked alpha) mp4 key */
  @IsString() alphaKey!: string;
  @IsString() thumbKey!: string;
  @IsOptional() @IsInt() @Min(0) durationMs?: number;
}

export class FailJobDto {
  @IsString() @Length(1, 1000) reason!: string;
}

export class JobProgressDto { @IsInt() @Min(0) @Max(100) progress!: number; }

export const MAX_ATTEMPTS = 3;
/** 워커가 이 시간 안에 complete/fail을 못 보내면(죽었거나 멈춤) 다른 워커가 다시 가져감 */
export const leaseSeconds = () => Number(process.env.JOB_LEASE_SECONDS ?? 900);

/** 실패 뒤 다시 큐에 넣을지(시도 횟수 기준) */
export const shouldRetry = (attempts: number, max = MAX_ATTEMPTS) => attempts < max;

@Injectable()
export class JobsService {
  constructor(private prisma: PrismaService, private storage: StorageService, private noti: NotificationsService) {}

  async progress(id: string, p: number) {
    const r = await this.prisma.$executeRaw`
      UPDATE "ProcessingJob" SET progress = GREATEST(progress, ${p}), "leaseUntil" = now() + make_interval(secs => ${leaseSeconds()})
      WHERE id = ${id} AND status = 'RUNNING'`;
    if (!r) throw new ConflictException({ code: 'JOB_STATE', message: 'RUNNING 상태가 아닙니다' });
    return { jobId: id, progress: p };
  }

  /** 가장 오래된 QUEUED 작업 하나를 RUNNING으로(여러 워커가 동시에 와도 하나만 가져감) */
  async claim(onlyId?: string) {
    const lease = leaseSeconds();
    // 임대가 끝났는데 시도 횟수를 다 쓴 작업은 FAILED로(프레임도)
    await this.prisma.$transaction(async (tx) => {
      const dead = await tx.$queryRaw<{ id: string; frameId: string }[]>`
        UPDATE "ProcessingJob" SET status = 'FAILED', "finishedAt" = now(), "lastError" = COALESCE("lastError", '') || ' [lease expired]'
        WHERE status = 'RUNNING' AND "leaseUntil" < now() AND attempts >= ${MAX_ATTEMPTS}
        RETURNING id, "frameId"`;
      if (dead.length) await tx.frame.updateMany({ where: { id: { in: dead.map((d) => d.frameId) } }, data: { status: 'FAILED' } });
    });
    // QUEUED 또는 임대가 끝난 RUNNING 하나를 잠그고 가져감. SKIP LOCKED라 워커 여러 개가 동시에 와도 서로 다른 작업
    const rows = await this.prisma.$queryRaw<{ id: string; frameId: string }[]>`
      UPDATE "ProcessingJob" SET status = 'RUNNING', "startedAt" = now(), attempts = attempts + 1,
        "leaseUntil" = now() + make_interval(secs => ${lease})
      WHERE id = (
        SELECT id FROM "ProcessingJob"
        WHERE (status = 'QUEUED' OR (status = 'RUNNING' AND "leaseUntil" < now() AND attempts < ${MAX_ATTEMPTS}))
          AND (${onlyId ?? null}::text IS NULL OR id = ${onlyId ?? null}::text)
        ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, "frameId"`;
    if (!rows.length) return null;
    const job = rows[0];
    const frame = await this.prisma.frame.findUniqueOrThrow({ where: { id: job.frameId } });
    if (!frame.sourceKey) throw new BadRequestException('프레임 원본이 없습니다');
    const base = `frame-alpha/${frame.id}/${job.id}`;
    const alphaKey = `${base}/alpha.mp4`;
    const thumbKey = `${base}/thumb.jpg`;
    return {
      jobId: job.id,
      frameId: frame.id,
      sourceKey: frame.sourceKey,
      sourceUrl: await this.storage.presignGet(frame.sourceKey),
      upload: {
        alphaKey, alphaUrl: await this.storage.presignPut(alphaKey, 'video/mp4'),
        thumbKey, thumbUrl: await this.storage.presignPut(thumbKey, 'image/jpeg'),
      },
    };
  }

  private async running(id: string) {
    const j = await this.prisma.processingJob.findUnique({ where: { id }, include: { frame: { include: { creator: true } } } });
    if (!j) throw new NotFoundException('작업을 찾을 수 없습니다');
    if (j.status !== 'RUNNING') throw new ConflictException({ code: 'JOB_STATE', message: `RUNNING 상태가 아닙니다(${j.status})` });
    return j;
  }

  async complete(id: string, dto: CompleteJobDto) {
    const j0 = await this.prisma.processingJob.findUnique({ where: { id }, include: { frame: { include: { creator: true } } } });
    if (!j0) throw new NotFoundException('작업을 찾을 수 없습니다');
    // RUNNING → DONE을 이긴 요청만 프레임을 READY로 바꾸고 알림(재전송·중복 호출은 같은 답)
    const won = await this.prisma.$transaction(async (tx) => {
      const r = await tx.processingJob.updateMany({ where: { id, status: 'RUNNING' }, data: { status: 'DONE', finishedAt: new Date(), leaseUntil: null, result: dto as any } });
      if (!r.count) return false;
      await tx.frame.update({ where: { id: j0.frameId }, data: { status: 'READY', alphaVideoKey: dto.alphaKey, thumbnailKey: dto.thumbKey, durationMs: dto.durationMs } });
      return true;
    });
    if (!won) {
      const cur = await this.prisma.processingJob.findUniqueOrThrow({ where: { id } });
      if (cur.status === 'DONE') return { jobId: id, status: 'DONE', alreadyDone: true };
      throw new ConflictException({ code: 'JOB_STATE', message: `RUNNING 상태가 아닙니다(${cur.status})` });
    }
    await this.noti.notify(j0.frame.creator.userId, null, 'FRAME_READY', { frameId: j0.frameId });
    return { jobId: id, status: 'DONE' };
  }

  async fail(id: string, dto: FailJobDto) {
    const j = await this.running(id);
    const retry = shouldRetry(j.attempts);
    const ok = await this.prisma.$transaction(async (tx) => {
      const r = await tx.processingJob.updateMany({
        where: { id, status: 'RUNNING' },
        data: { status: retry ? 'QUEUED' : 'FAILED', lastError: dto.reason, leaseUntil: null, finishedAt: retry ? null : new Date() },
      });
      if (r.count && !retry) await tx.frame.update({ where: { id: j.frameId }, data: { status: 'FAILED' } });
      return r.count > 0;
    });
    if (!ok) throw new ConflictException({ code: 'JOB_STATE', message: '이미 다른 상태로 바뀐 작업입니다' });
    return { jobId: id, status: retry ? 'QUEUED' : 'FAILED', attempts: j.attempts };
  }
}

@ApiTags('internal (worker)')
@ApiHeader({ name: 'X-Worker-Token', required: true })
@Controller('internal/jobs')
@Public()
@SkipThrottle()
@UseGuards(WorkerTokenGuard)
export class JobsController {
  constructor(private svc: JobsService) {}

  @Get('claim')
  @ApiOperation({ summary: '(워커) 배경 제거 작업 하나 가져오기', description: '없으면 data: null. sourceUrl로 원본 받기 → upload.alphaUrl·thumbUrl로 PUT → complete' })
  claimGet() {
    return this.svc.claim();
  }

  @Post('claim')
  @HttpCode(200)
  @ApiOperation({ summary: '(워커) 작업 가져오기(POST도 같음)' })
  claim() {
    return this.svc.claim();
  }

  @Post(':id/claim')
  @HttpCode(200)
  @ApiOperation({ summary: '(Render Workflows) 이 작업 하나만 가져오기', description: '이미 처리 중·끝났으면 data: null' })
  claimOne(@Param('id') id: string) {
    return this.svc.claim(id);
  }

  @Post(':id/progress')
  @HttpCode(200)
  @ApiOperation({ summary: '(워커) 진행률 0~100 + 임대 연장(크리에이터 스튜디오에 표시)' })
  progress(@Param('id') id: string, @Body() dto: JobProgressDto) {
    return this.svc.progress(id, dto.progress);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @ApiOperation({ summary: '(워커) 작업 완료 → 프레임 READY + 크리에이터 알림' })
  complete(@Param('id') id: string, @Body() dto: CompleteJobDto) {
    return this.svc.complete(id, dto);
  }

  @Post(':id/fail')
  @HttpCode(200)
  @ApiOperation({ summary: '(워커) 작업 실패', description: '3번까지 다시 QUEUED, 그 뒤 FAILED' })
  fail(@Param('id') id: string, @Body() dto: FailJobDto) {
    return this.svc.fail(id, dto);
  }
}

@Module({ controllers: [JobsController], providers: [JobsService, WorkerTokenGuard] })
export class JobsModule {}
