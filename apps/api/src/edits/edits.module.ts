import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Injectable, Module, NotFoundException, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { IsInt, IsObject, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { startWorkflowTask } from '../common/workflows';
import { StorageService } from '../storage/storage.service';
import { leaseSeconds, MAX_ATTEMPTS, shouldRetry, WorkerTokenGuard } from '../jobs/jobs.module';

/** 사용자 파일을 EDL 자산으로 쓸 수 있는 업로드 종류(키 앞부분) */
export const USER_KINDS = ['post-video', 'edit-asset'] as const;

/**
 * 편집기 API 초안(11/22).
 * - 브라우저: EDL 저장(/edits) → 렌더 요청(/edits/:id/renders) → 상태 확인(/renders/:id) → 완료되면 서명 URL
 * - 렌더 워커(apps/render-worker): /internal/renders/claim → progress → complete/fail (ProcessingJob과 같은 임대·재시도)
 * EDL 전체 형식은 렌더 워커가 JSON Schema(packages/edl/schema/edl.schema.json)로 다시 검사한다.
 * 여기서는 크기·개수 제한과 '남의 파일을 못 쓰게' 하는 자산 경로 검사만 한다.
 */
export const EDL_LIMITS = { bytes: 512 * 1024, main: 200, overlays: 200, audio: 50, assets: 100, maxSeconds: 180 };

/** 자산 경로: 기본 에셋(assets/...) 또는 본인 업로드(uploads/{userId}/...)만 허용 */
export function checkEdl(edl: any, userId: string): string[] {
  const errs: string[] = [];
  if (!edl || typeof edl !== 'object') return ['EDL이 객체가 아님'];
  if (edl.version !== 1) errs.push('version은 1');
  const size = Buffer.byteLength(JSON.stringify(edl));
  if (size > EDL_LIMITS.bytes) errs.push(`EDL이 너무 큼(${size}B)`);
  for (const k of ['main', 'overlays', 'audio'] as const) {
    const v = edl[k];
    if (v !== undefined && !Array.isArray(v)) errs.push(`${k}는 배열`);
    if (Array.isArray(v) && v.length > EDL_LIMITS[k]) errs.push(`${k} 항목이 너무 많음`);
  }
  if (!Array.isArray(edl.main) || !edl.main.length) errs.push('main 트랙이 비어 있음');
  const assets = edl.assets && typeof edl.assets === 'object' ? Object.entries<any>(edl.assets) : [];
  if (assets.length > EDL_LIMITS.assets) errs.push('자산이 너무 많음');
  for (const [id, a] of assets) {
    const src = typeof a?.src === 'string' ? a.src : '';
    // 자산 경로 = 기본 에셋(assets/...) 또는 업로드 키 규칙 {종류}/{userId}/...(post-video·edit-asset). 다른 사람 파일은 못 씀
    const ok = /^assets\/[\w./-]+$/.test(src) || USER_KINDS.some((k) => src.startsWith(`${k}/${userId}/`));
    if (!ok || src.includes('..')) errs.push(`자산 ${id}: 허용되지 않은 경로`);
  }
  const used = new Set([...(edl.main || []), ...(edl.overlays || []), ...(edl.audio || [])].map((x: any) => x?.asset).filter(Boolean));
  for (const id of used) if (!edl.assets?.[id as string]) errs.push(`없는 자산 참조: ${id}`);
  return errs;
}

export class CreateEditDto {
  @IsOptional() @IsString() @Length(0, 100) title?: string;
  @IsObject() edl!: Record<string, unknown>;
}
export class UpdateEditDto extends CreateEditDto {
  @IsInt() @Min(1) version!: number;
}
export class RenderProgressDto {
  @IsInt() @Min(0) @Max(100) progress!: number;
}
export class CompleteRenderDto {
  @IsString() outputKey!: string;
  @IsOptional() @IsInt() @Min(0) durationMs?: number;
}
export class FailRenderDto {
  @IsString() @Length(1, 1000) reason!: string;
}

@Injectable()
export class EditsService {
  constructor(private prisma: PrismaService, private storage: StorageService) {}

  private valid(edl: any, userId: string) {
    const errs = checkEdl(edl, userId);
    if (errs.length) throw new BadRequestException({ code: 'EDL_INVALID', message: errs.slice(0, 10).join('; ') });
  }
  private async mine(id: string, userId: string) {
    const e = await this.prisma.edit.findUnique({ where: { id } });
    if (!e) throw new NotFoundException('편집을 찾을 수 없습니다');
    if (e.userId !== userId) throw new ForbiddenException('내 편집이 아닙니다');
    return e;
  }

  create(user: AuthUser, dto: CreateEditDto) {
    this.valid(dto.edl, user.id);
    return this.prisma.edit.create({ data: { userId: user.id, title: dto.title ?? '', edl: dto.edl as any }, select: { id: true, version: true, createdAt: true } });
  }
  list(user: AuthUser) {
    return this.prisma.edit.findMany({ where: { userId: user.id }, orderBy: { updatedAt: 'desc' }, take: 50, select: { id: true, title: true, version: true, updatedAt: true } });
  }
  get(user: AuthUser, id: string) {
    return this.mine(id, user.id);
  }
  async update(user: AuthUser, id: string, dto: UpdateEditDto) {
    await this.mine(id, user.id);
    this.valid(dto.edl, user.id);
    // 같은 version일 때만 덮어씀(다른 기기에서 먼저 저장했으면 409)
    const r = await this.prisma.edit.updateMany({ where: { id, version: dto.version }, data: { edl: dto.edl as any, title: dto.title, version: { increment: 1 } } });
    if (!r.count) throw new ConflictException({ code: 'VERSION_CONFLICT', message: '다른 곳에서 먼저 저장했습니다. 다시 불러온 뒤 저장하세요' });
    return { id, version: dto.version + 1 };
  }
  async remove(user: AuthUser, id: string) {
    await this.mine(id, user.id);
    await this.prisma.edit.delete({ where: { id } });
    return { id, deleted: true };
  }

  async requestRender(user: AuthUser, id: string) {
    const e = await this.mine(id, user.id);
    this.valid(e.edl, user.id);
    // 한 사람이 동시에 돌릴 수 있는 렌더는 2개까지(서버 비용 보호)
    const active = await this.prisma.renderJob.count({ where: { userId: user.id, status: { in: ['QUEUED', 'RUNNING'] } } });
    if (active >= 2) throw new ConflictException({ code: 'RENDER_BUSY', message: '진행 중인 렌더가 끝난 뒤 다시 요청하세요' });
    const j = await this.prisma.renderJob.create({ data: { editId: e.id, userId: user.id, edl: e.edl as any }, select: { id: true, status: true, createdAt: true } });
    // Render Workflows가 설정돼 있으면 바로 렌더 실행(아니면 렌더 워커가 claim)
    void startWorkflowTask('render_edit', j.id);
    return j;
  }
  async renderStatus(user: AuthUser, id: string) {
    const j = await this.prisma.renderJob.findUnique({ where: { id }, select: { id: true, userId: true, editId: true, status: true, progress: true, outputKey: true, lastError: true, createdAt: true, finishedAt: true } });
    if (!j || j.userId !== user.id) throw new NotFoundException('렌더를 찾을 수 없습니다');
    const url = j.status === 'DONE' && j.outputKey ? await this.storage.presignGet(j.outputKey) : null;
    const { userId, ...pub } = j;
    // videoKey: 이 값을 그대로 POST /posts { videoKey }에 넣으면 렌더 결과가 게시물이 됨
    return { ...pub, url, videoKey: j.status === 'DONE' ? j.outputKey : null };
  }

  // ── 렌더 워커용 ──
  async claim(id?: string) {
    const lease = leaseSeconds();
    await this.prisma.$executeRaw`
      UPDATE "RenderJob" SET status = 'FAILED', "finishedAt" = now(), "lastError" = COALESCE("lastError", '') || ' [lease expired]'
      WHERE status = 'RUNNING' AND "leaseUntil" < now() AND attempts >= ${MAX_ATTEMPTS}`;
    const rows = id
      ? await this.prisma.$queryRaw<{ id: string; userId: string; edl: unknown }[]>`
        UPDATE "RenderJob" SET status = 'RUNNING', "startedAt" = now(), attempts = attempts + 1, progress = 0,
          "leaseUntil" = now() + make_interval(secs => ${lease})
        WHERE id = ${id} AND (status = 'QUEUED' OR (status = 'RUNNING' AND "leaseUntil" < now() AND attempts < ${MAX_ATTEMPTS}))
        RETURNING id, "userId", edl`
      : await this.prisma.$queryRaw<{ id: string; userId: string; edl: unknown }[]>`
        UPDATE "RenderJob" SET status = 'RUNNING', "startedAt" = now(), attempts = attempts + 1, progress = 0,
          "leaseUntil" = now() + make_interval(secs => ${lease})
        WHERE id = (SELECT id FROM "RenderJob" WHERE status = 'QUEUED' OR (status = 'RUNNING' AND "leaseUntil" < now() AND attempts < ${MAX_ATTEMPTS})
                    ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id, "userId", edl`;
    if (!rows.length) return null;
    const j = rows[0];
    // 결과도 업로드 키 규칙대로 post-video/{userId}/... → 끝나면 업로드 완료로 기록해 POST /posts의 videoKey로 바로 씀
    const outputKey = `post-video/${j.userId}/render-${j.id}.mp4`;
    // 워커가 자산을 받을 서명 URL(키 → URL)과 결과를 올릴 PUT URL
    const srcs = Object.values<any>((j.edl as any).assets || {}).map((a) => a.src as string).filter((s) => USER_KINDS.some((k) => s.startsWith(`${k}/`)));
    const assetUrls: Record<string, string> = {};
    for (const s of srcs) assetUrls[s] = await this.storage.presignGet(s);
    return { renderId: j.id, edl: j.edl, assetUrls, upload: { outputKey, url: await this.storage.presignPut(outputKey, 'video/mp4') } };
  }
  async progress(id: string, p: number) {
    // 진행률은 RUNNING일 때만, 줄어들지 않게. 임대도 연장(긴 렌더가 다른 워커에 뺏기지 않게)
    const r = await this.prisma.$executeRaw`
      UPDATE "RenderJob" SET progress = GREATEST(progress, ${p}), "leaseUntil" = now() + make_interval(secs => ${leaseSeconds()})
      WHERE id = ${id} AND status = 'RUNNING'`;
    if (!r) throw new ConflictException({ code: 'JOB_STATE', message: 'RUNNING 상태가 아닙니다' });
    return { renderId: id, progress: p };
  }
  async complete(id: string, dto: CompleteRenderDto) {
    const job = await this.prisma.renderJob.findUnique({ where: { id }, select: { userId: true } });
    if (!job) throw new NotFoundException('렌더를 찾을 수 없습니다');
    if (dto.outputKey !== `post-video/${job.userId}/render-${id}.mp4`) throw new BadRequestException('outputKey가 claim 때 받은 키와 다릅니다');
    const r = await this.prisma.renderJob.updateMany({ where: { id, status: 'RUNNING' }, data: { status: 'DONE', progress: 100, outputKey: dto.outputKey, durationMs: dto.durationMs, finishedAt: new Date(), leaseUntil: null } });
    if (!r.count) {
      const cur = await this.prisma.renderJob.findUnique({ where: { id } });
      if (cur?.status === 'DONE') return { renderId: id, status: 'DONE', alreadyDone: true };
      throw new ConflictException({ code: 'JOB_STATE', message: `RUNNING 상태가 아닙니다(${cur?.status ?? '없음'})` });
    }
    // 렌더 결과를 '업로드 완료된 게시 영상'으로 기록 → POST /posts의 업로드 확인(assertCompleted)을 그대로 통과
    await this.prisma.uploadSession.upsert({
      where: { key: dto.outputKey },
      create: { userId: job.userId, kind: 'POST_VIDEO', key: dto.outputKey, contentType: 'video/mp4', status: 'COMPLETED', completedAt: new Date() },
      update: {},
    });
    return { renderId: id, status: 'DONE', videoKey: dto.outputKey };
  }
  async fail(id: string, dto: FailRenderDto) {
    const j = await this.prisma.renderJob.findUnique({ where: { id } });
    if (!j || j.status !== 'RUNNING') throw new ConflictException({ code: 'JOB_STATE', message: 'RUNNING 상태가 아닙니다' });
    const retry = shouldRetry(j.attempts);
    await this.prisma.renderJob.updateMany({ where: { id, status: 'RUNNING' }, data: { status: retry ? 'QUEUED' : 'FAILED', lastError: dto.reason, leaseUntil: null, finishedAt: retry ? null : new Date() } });
    if (retry) void startWorkflowTask('render_edit', id);
    return { renderId: id, status: retry ? 'QUEUED' : 'FAILED', attempts: j.attempts };
  }
}

@ApiTags('edits')
@ApiBearerAuth()
@Controller()
export class EditsController {
  constructor(private svc: EditsService) {}

  @Post('edits') @ApiOperation({ summary: '편집 저장(새로)', description: 'body: { title?, edl }. 자산은 assets/… 또는 uploads/{내 id}/…만' })
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateEditDto) { return this.svc.create(u, dto); }

  @Get('edits') @ApiOperation({ summary: '내 편집 목록(최근 50개)' })
  list(@CurrentUser() u: AuthUser) { return this.svc.list(u); }

  @Get('edits/:id') @ApiOperation({ summary: '편집 불러오기' })
  get(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.get(u, id); }

  @Put('edits/:id') @ApiOperation({ summary: '편집 저장(덮어쓰기)', description: 'version이 다르면 409 VERSION_CONFLICT' })
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: UpdateEditDto) { return this.svc.update(u, id, dto); }

  @Delete('edits/:id') @ApiOperation({ summary: '편집 삭제' })
  remove(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.remove(u, id); }

  @Post('edits/:id/renders') @HttpCode(202) @ApiOperation({ summary: '서버 렌더 요청', description: 'Idempotency-Key 권장. 1인 동시 2개까지' })
  render(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.requestRender(u, id); }

  @Get('renders/:id') @ApiOperation({ summary: '렌더 상태', description: 'DONE이면 url(서명 URL)' })
  status(@CurrentUser() u: AuthUser, @Param('id') id: string) { return this.svc.renderStatus(u, id); }
}

@ApiTags('internal (worker)')
@ApiHeader({ name: 'X-Worker-Token', required: true })
@Controller('internal/renders')
@Public()
@SkipThrottle()
@UseGuards(WorkerTokenGuard)
export class RenderWorkerController {
  constructor(private svc: EditsService) {}

  @Post('claim') @HttpCode(200) @ApiOperation({ summary: '(렌더 워커) 렌더 작업 하나 가져오기' })
  claim() { return this.svc.claim(); }

  @Post(':id/claim') @HttpCode(200) @ApiOperation({ summary: '(Render Workflows) 이 렌더 작업 가져오기', description: '이미 처리 중이거나 끝났으면 data = null' })
  claimOne(@Param('id') id: string) { return this.svc.claim(id); }

  @Post(':id/progress') @HttpCode(200) @ApiOperation({ summary: '(렌더 워커) 진행률 + 임대 연장' })
  progress(@Param('id') id: string, @Body() dto: RenderProgressDto) { return this.svc.progress(id, dto.progress); }

  @Post(':id/complete') @HttpCode(200) @ApiOperation({ summary: '(렌더 워커) 완료' })
  complete(@Param('id') id: string, @Body() dto: CompleteRenderDto) { return this.svc.complete(id, dto); }

  @Post(':id/fail') @HttpCode(200) @ApiOperation({ summary: '(렌더 워커) 실패', description: '3번까지 다시 QUEUED' })
  fail(@Param('id') id: string, @Body() dto: FailRenderDto) { return this.svc.fail(id, dto); }
}

@Module({ controllers: [EditsController, RenderWorkerController], providers: [EditsService, WorkerTokenGuard] })
export class EditsModule {}
