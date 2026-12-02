import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiPropertyOptional, ApiProperty, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Max, Min, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { startWorkflowTask } from '../common/workflows';
import { leaseSeconds, MAX_ATTEMPTS, shouldRetry, WorkerTokenGuard } from '../jobs/jobs.module';
import { StorageService } from '../storage/storage.service';
import { UploadsModule, UploadsService } from '../uploads/uploads.module';

/**
 * 서버 합성(11/25): 사용자는 카메라 원본만 올리고, 서버(워커·Render Workflows)가 프레임과 합성한다.
 * - 같은 바닥선·비슷한 키로 사용자 옆에 자동 배치, 손떨림·패닝 따라가기, 사용자가 더 가까우면 사용자가 앞
 * - 색·밝기·흐림·노이즈 맞추기, 라이트 랩, 발밑 그림자, 카메라 소리 유지
 * 흐름: 업로드(kind=CAMERA_RAW) → POST /composites → GET /composites/:id (progress) → DONE이면 videoKey로 POST /posts
 */
export const LUTS = ['warm_film', 'cool_night', 'mono_soft', 'punch'] as const;

/** 사용자가 촬영 화면에서 끌어 놓은 크리에이터 위치(9:16 화면 비율 0~1) */
export class CompositePlacement {
  @ApiProperty({ example: 0.72, description: '크리에이터 발 가운데 x(0=왼쪽, 1=오른쪽)' }) @IsNumber() @Min(-0.2) @Max(1.2) x!: number;
  @ApiProperty({ example: 0.9, description: '크리에이터 발 높이 y(0=위, 1=아래). 위로 올릴수록 뒤에 선 것' }) @IsNumber() @Min(0.3) @Max(1.2) y!: number;
  @ApiPropertyOptional({ example: 0.6, description: '키/화면 높이. 비우면 원근(사용자 키·발 위치)으로 자동' }) @IsOptional() @IsNumber() @Min(0.15) @Max(1.5) scale?: number;
  @ApiPropertyOptional({ description: '좌우 반전' }) @IsOptional() @IsBoolean() mirror?: boolean;
  @ApiPropertyOptional({ description: 'true면 x·y·scale이 촬영 화면의 프레임 박스(가운데 x, 아래 y, 박스 높이). 서버가 크리에이터의 실제 발·키로 바꿔 미리보기와 같게 놓음' })
  @IsOptional() @IsBoolean() box?: boolean;
}

export class CreateCompositeDto {
  @ApiProperty({ description: '공개된 프레임 id' }) @IsString() frameId!: string;
  @ApiProperty({ description: '업로드 완료한 카메라 원본 key(kind=CAMERA_RAW)' }) @IsString() camKey!: string;
  @ApiPropertyOptional({ default: 1.05, description: '크리에이터 키 / 내 키(기본 1.05: 화면에서 크리에이터가 작아 보이지 않게)' }) @IsOptional() @IsNumber() @Min(0.6) @Max(1.4) heightRatio?: number;
  @ApiPropertyOptional({ enum: ['auto', 'left', 'right'], default: 'auto', description: '크리에이터를 내 어느 쪽에' }) @IsOptional() @IsIn(['auto', 'left', 'right']) side?: string;
  @ApiPropertyOptional({ default: true, description: '자동 배치·카메라 따라가기·앞뒤 순서(false면 프레임 기본 배치)' }) @IsOptional() @IsBoolean() scene?: boolean;
  @ApiPropertyOptional({ enum: LUTS, description: '전체 색감(선택)' }) @IsOptional() @IsIn(LUTS as unknown as string[]) look?: string;
  @ApiPropertyOptional({ type: CompositePlacement, description: '사용자가 정한 배치. 있으면 자동 배치 대신 이 위치(카메라 따라가기·앞뒤 가림은 그대로)' })
  @IsOptional() @ValidateNested() @Type(() => CompositePlacement) placement?: CompositePlacement;
  @ApiPropertyOptional({ description: '촬영 시작 시점 프레임 위치(ms, 카메라와 프레임 박자 맞춤)' }) @IsOptional() @IsInt() @Min(0) @Max(600000) frameOffsetMs?: number;
}
export class CompositeProgressDto { @IsInt() @Min(0) @Max(100) progress!: number; }
export class CompleteCompositeDto { @IsString() outputKey!: string; @IsOptional() @IsInt() @Min(0) durationMs?: number; @IsOptional() report?: Record<string, unknown>; }
export class FailCompositeDto { @IsString() @Length(1, 1000) reason!: string; }

@Injectable()
export class CompositesService {
  constructor(private prisma: PrismaService, private storage: StorageService, private uploads: UploadsService) {}

  async create(user: AuthUser, dto: CreateCompositeDto) {
    const frame = await this.prisma.frame.findUnique({ where: { id: dto.frameId }, select: { status: true, alphaVideoKey: true } });
    if (!frame || frame.status !== 'PUBLISHED' || !frame.alphaVideoKey) throw new BadRequestException('공개된 프레임이 아닙니다');
    await this.uploads.assertCompleted(user.id, dto.camKey, ['CAMERA_RAW']);
    const active = await this.prisma.compositeJob.count({ where: { userId: user.id, status: { in: ['QUEUED', 'RUNNING'] } } });
    if (active >= 2) throw new ConflictException({ code: 'COMPOSITE_BUSY', message: '진행 중인 합성이 끝난 뒤 다시 요청하세요' });
    const { frameId, camKey, ...options } = dto;
    const j = await this.prisma.compositeJob.create({ data: { userId: user.id, frameId, camKey, options: options as any }, select: { id: true, status: true, progress: true, createdAt: true } });
    void startWorkflowTask('composite_post', j.id);
    return j;
  }

  async status(user: AuthUser, id: string) {
    const j = await this.prisma.compositeJob.findUnique({ where: { id } });
    if (!j || j.userId !== user.id) throw new NotFoundException('합성 작업을 찾을 수 없습니다');
    const url = j.status === 'DONE' && j.outputKey ? await this.storage.presignGet(j.outputKey) : null;
    return { id: j.id, status: j.status, progress: j.progress, frameId: j.frameId, videoKey: j.status === 'DONE' ? j.outputKey : null, url,
      report: j.report ?? null, error: j.status === 'FAILED' ? j.lastError : null, createdAt: j.createdAt, finishedAt: j.finishedAt };
  }

  // ── 워커·Workflows용 ──
  /** id가 있으면 그 작업만(Workflows run 하나 = 작업 하나), 없으면 가장 오래된 대기 작업 */
  async claim(id?: string) {
    const lease = leaseSeconds();
    await this.prisma.$executeRaw`
      UPDATE "CompositeJob" SET status = 'FAILED', "finishedAt" = now(), "lastError" = COALESCE("lastError", '') || ' [lease expired]'
      WHERE status = 'RUNNING' AND "leaseUntil" < now() AND attempts >= ${MAX_ATTEMPTS}`;
    const rows = id
      ? await this.prisma.$queryRaw<any[]>`
        UPDATE "CompositeJob" SET status = 'RUNNING', "startedAt" = now(), attempts = attempts + 1, progress = 0,
          "leaseUntil" = now() + make_interval(secs => ${lease})
        WHERE id = ${id} AND (status = 'QUEUED' OR (status = 'RUNNING' AND "leaseUntil" < now() AND attempts < ${MAX_ATTEMPTS}))
        RETURNING id, "userId", "frameId", "camKey", options`
      : await this.prisma.$queryRaw<any[]>`
        UPDATE "CompositeJob" SET status = 'RUNNING', "startedAt" = now(), attempts = attempts + 1, progress = 0,
          "leaseUntil" = now() + make_interval(secs => ${lease})
        WHERE id = (SELECT id FROM "CompositeJob" WHERE status = 'QUEUED' OR (status = 'RUNNING' AND "leaseUntil" < now() AND attempts < ${MAX_ATTEMPTS})
                    ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, "userId", "frameId", "camKey", options`;
    if (!rows.length) return null;
    const j = rows[0];
    const f = await this.prisma.frame.findUniqueOrThrow({ where: { id: j.frameId }, select: { alphaVideoKey: true, layout: true, durationMs: true } });
    const outputKey = `post-video/${j.userId}/composite-${j.id}.mp4`;
    return {
      jobId: j.id, options: j.options ?? {}, layout: f.layout ?? null, frameDurationMs: f.durationMs,
      camUrl: await this.storage.presignGet(j.camKey), frameUrl: await this.storage.presignGet(f.alphaVideoKey!),
      upload: { outputKey, url: await this.storage.presignPut(outputKey, 'video/mp4') },
    };
  }
  async progress(id: string, p: number) {
    const r = await this.prisma.$executeRaw`
      UPDATE "CompositeJob" SET progress = GREATEST(progress, ${p}), "leaseUntil" = now() + make_interval(secs => ${leaseSeconds()})
      WHERE id = ${id} AND status = 'RUNNING'`;
    if (!r) throw new ConflictException({ code: 'JOB_STATE', message: 'RUNNING 상태가 아닙니다' });
    return { id, progress: p };
  }
  async complete(id: string, dto: CompleteCompositeDto) {
    const job = await this.prisma.compositeJob.findUnique({ where: { id }, select: { userId: true, status: true } });
    if (!job) throw new NotFoundException('합성 작업을 찾을 수 없습니다');
    if (dto.outputKey !== `post-video/${job.userId}/composite-${id}.mp4`) throw new BadRequestException('outputKey가 claim 때 받은 키와 다릅니다');
    const r = await this.prisma.compositeJob.updateMany({ where: { id, status: 'RUNNING' },
      data: { status: 'DONE', progress: 100, outputKey: dto.outputKey, durationMs: dto.durationMs, report: (dto.report ?? undefined) as any, finishedAt: new Date(), leaseUntil: null } });
    if (!r.count) {
      if (job.status === 'DONE') return { id, status: 'DONE', alreadyDone: true };
      throw new ConflictException({ code: 'JOB_STATE', message: `RUNNING 상태가 아닙니다(${job.status})` });
    }
    // 합성 결과 = 업로드 완료된 게시 영상 → POST /posts { videoKey } 가 바로 통과
    await this.prisma.uploadSession.upsert({
      where: { key: dto.outputKey },
      create: { userId: job.userId, kind: 'POST_VIDEO', key: dto.outputKey, contentType: 'video/mp4', status: 'COMPLETED', completedAt: new Date() },
      update: {},
    });
    const f = await this.prisma.compositeJob.findUnique({ where: { id }, select: { frameId: true } });
    await this.prisma.notification.create({ data: { recipientId: job.userId, type: 'COMPOSITE_DONE', frameId: f?.frameId } }).catch(() => undefined);
    return { id, status: 'DONE', videoKey: dto.outputKey };
  }
  async fail(id: string, dto: FailCompositeDto) {
    const j = await this.prisma.compositeJob.findUnique({ where: { id } });
    if (!j || j.status !== 'RUNNING') throw new ConflictException({ code: 'JOB_STATE', message: 'RUNNING 상태가 아닙니다' });
    const retry = shouldRetry(j.attempts);
    await this.prisma.compositeJob.updateMany({ where: { id, status: 'RUNNING' }, data: { status: retry ? 'QUEUED' : 'FAILED', lastError: dto.reason, leaseUntil: null, finishedAt: retry ? null : new Date() } });
    if (retry) void startWorkflowTask('composite_post', id);
    return { id, status: retry ? 'QUEUED' : 'FAILED', attempts: j.attempts };
  }
}

@ApiTags('composites')
@ApiBearerAuth()
@Controller('composites')
export class CompositesController {
  constructor(private svc: CompositesService) {}

  @Post() @HttpCode(202)
  @ApiOperation({ summary: '서버 합성 요청(카메라 원본 + 프레임 → 자연스러운 합성 영상)', description: '1인 동시 2개까지. 완료되면 GET /composites/:id 의 videoKey로 POST /posts' })
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateCompositeDto) { return this.svc.create(u, dto); }

  @Get(':id') @ApiOperation({ summary: '합성 상태(QUEUED·RUNNING·DONE·FAILED, progress 0~100)', description: 'DONE이면 url(미리보기 서명 URL)과 videoKey' })
  get(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.status(u, id); }
}

@ApiTags('internal (worker)')
@ApiHeader({ name: 'X-Worker-Token', required: true })
@Controller('internal/composites')
@Public()
@SkipThrottle()
@UseGuards(WorkerTokenGuard)
export class CompositeWorkerController {
  constructor(private svc: CompositesService) {}

  @Post('claim') @HttpCode(200) @ApiOperation({ summary: '(워커) 대기 중인 합성 하나 가져오기' })
  claim() { return this.svc.claim(); }

  @Post(':id/claim') @HttpCode(200) @ApiOperation({ summary: '(Render Workflows) 이 합성 작업 가져오기', description: '이미 처리 중이거나 끝났으면 data = null' })
  claimOne(@Param('id') id: string) { return this.svc.claim(id); }

  @Post(':id/progress') @HttpCode(200) @ApiOperation({ summary: '(워커) 진행률 + 임대 연장' })
  progress(@Param('id') id: string, @Body() dto: CompositeProgressDto) { return this.svc.progress(id, dto.progress); }

  @Post(':id/complete') @HttpCode(200) @ApiOperation({ summary: '(워커) 완료' })
  complete(@Param('id') id: string, @Body() dto: CompleteCompositeDto) { return this.svc.complete(id, dto); }

  @Post(':id/fail') @HttpCode(200) @ApiOperation({ summary: '(워커) 실패', description: '3번까지 다시 QUEUED' })
  fail(@Param('id') id: string, @Body() dto: FailCompositeDto) { return this.svc.fail(id, dto); }
}

@Module({ imports: [UploadsModule], controllers: [CompositesController, CompositeWorkerController], providers: [CompositesService, WorkerTokenGuard] })
export class CompositesModule {}
