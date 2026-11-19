import { BadRequestException, Body, CanActivate, Controller, ExecutionContext, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { IsInt, IsOptional, IsString, Length, Min } from 'class-validator';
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

const MAX_ATTEMPTS = 3;

@Injectable()
export class JobsService {
  constructor(private prisma: PrismaService, private storage: StorageService, private noti: NotificationsService) {}

  /** 가장 오래된 QUEUED 작업 하나를 RUNNING으로(여러 워커가 동시에 와도 하나만 가져감) */
  async claim() {
    const rows = await this.prisma.$queryRaw<{ id: string; frameId: string }[]>`
      UPDATE "ProcessingJob" SET status = 'RUNNING', "startedAt" = now(), attempts = attempts + 1
      WHERE id = (SELECT id FROM "ProcessingJob" WHERE status = 'QUEUED' ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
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
    if (j.status !== 'RUNNING') throw new BadRequestException(`RUNNING 상태가 아닙니다(${j.status})`);
    return j;
  }

  async complete(id: string, dto: CompleteJobDto) {
    const j = await this.running(id);
    await this.prisma.$transaction([
      this.prisma.processingJob.update({ where: { id }, data: { status: 'DONE', finishedAt: new Date(), result: dto as any } }),
      this.prisma.frame.update({ where: { id: j.frameId }, data: { status: 'READY', alphaVideoKey: dto.alphaKey, thumbnailKey: dto.thumbKey, durationMs: dto.durationMs } }),
    ]);
    await this.noti.notify(j.frame.creator.userId, null, 'FRAME_READY', { frameId: j.frameId });
    return { jobId: id, status: 'DONE' };
  }

  async fail(id: string, dto: FailJobDto) {
    const j = await this.running(id);
    const retry = j.attempts < MAX_ATTEMPTS;
    await this.prisma.$transaction([
      this.prisma.processingJob.update({ where: { id }, data: { status: retry ? 'QUEUED' : 'FAILED', lastError: dto.reason, finishedAt: retry ? null : new Date() } }),
      ...(retry ? [] : [this.prisma.frame.update({ where: { id: j.frameId }, data: { status: 'FAILED' } })]),
    ]);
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
