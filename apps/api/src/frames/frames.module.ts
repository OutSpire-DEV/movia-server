import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Injectable, Module, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Length, Max, Min, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { CursorQuery, cursorArgs, page } from '../common/pagination';
import { PrismaService } from '../common/prisma.service';
import { toFrame } from '../common/views';
import { startWorkflowTask } from '../common/workflows';
import { CreatorsModule, CreatorsService } from '../creators/creators.module';
import { UploadsModule, UploadsService } from '../uploads/uploads.module';

/** 카메라 화면 위에 크리에이터 누끼 영상을 놓는 방법(화면 비율 0~1 기준) */
export class FrameLayout {
  @ApiProperty({ example: 0.55, description: '크리에이터 영상 중심 x(0=왼쪽, 1=오른쪽)' }) @IsNumber() @Min(0) @Max(1) x!: number;
  @ApiProperty({ example: 0.6, description: '중심 y(0=위, 1=아래)' }) @IsNumber() @Min(0) @Max(1) y!: number;
  @ApiProperty({ example: 0.9, description: '화면 높이 대비 크리에이터 높이' }) @IsNumber() @Min(0.1) @Max(1.5) scale!: number;
  @ApiPropertyOptional({ default: false, description: '좌우 반전' }) @IsOptional() @IsBoolean() mirror?: boolean;
  @ApiPropertyOptional({ enum: ['front', 'back'], default: 'front', description: '크리에이터를 사용자 앞/뒤에(뒤는 사용자 누끼가 필요해 나중)' })
  @IsOptional() @IsIn(['front', 'back']) depth?: 'front' | 'back';
  @ApiPropertyOptional({ description: '테두리·스티커 등 꾸미기(자유 JSON)' }) @IsOptional() @IsObject() decoration?: Record<string, unknown>;
  @ApiPropertyOptional({ example: 0, description: '음원 시작 위치(ms)' }) @IsOptional() @IsNumber() @Min(0) audioStartMs?: number;
}

export class CreateFrameDto {
  @IsString() @Length(1, 60) title!: string;
  @IsOptional() @IsString() @Length(0, 300) description?: string;
  /** 업로드(FRAME_SOURCE)로 올린 크리에이터 춤 원본 key → 배경 제거 작업이 큐에 들어감 */
  @IsOptional() @IsString() sourceKey?: string;
  @IsOptional() @IsString() songId?: string;
  @IsOptional() @ValidateNested() @Type(() => FrameLayout) layout?: FrameLayout;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) tags?: string[];
  @ApiPropertyOptional({ minimum: 1, maximum: 3, description: '난이도 1 쉬움 · 2 보통 · 3 어려움' }) @IsOptional() @IsInt() @Min(1) @Max(3) difficulty?: number;
  @ApiPropertyOptional({ description: '박자(BPM, 모르면 비움)' }) @IsOptional() @IsInt() @Min(40) @Max(240) bpm?: number;
}

export class UpdateFrameDto {
  /** 낙관적 동시성: 받은 version을 보내면 그 사이 바뀌었을 때 409 */
  @IsOptional() @IsInt() @Min(1) version?: number;
  @IsOptional() @IsString() @Length(1, 60) title?: string;
  @IsOptional() @IsString() @Length(0, 300) description?: string;
  @IsOptional() @IsString() songId?: string;
  @IsOptional() @ValidateNested() @Type(() => FrameLayout) layout?: FrameLayout;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) tags?: string[];
  @IsOptional() @IsInt() @Min(1) @Max(3) difficulty?: number;
  @IsOptional() @IsInt() @Min(40) @Max(240) bpm?: number;
}

export class FrameQuery extends CursorQuery {
  @ApiPropertyOptional({ description: '크리에이터 handle로 거르기' }) @IsOptional() @IsString() creator?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() tag?: string;
  @ApiPropertyOptional({ description: '난이도 이하만(1~3, 초보는 1)' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(3) maxDifficulty?: number;
  @ApiPropertyOptional({ description: '이 길이(ms) 이하만' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1000) maxDurationMs?: number;
}

@Injectable()
export class FramesService {
  constructor(private prisma: PrismaService, private creators: CreatorsService, private uploads: UploadsService) {}

  async list(q: FrameQuery) {
    const { limit, ...args } = cursorArgs(q);
    const rows = await this.prisma.frame.findMany({
      where: {
        status: 'PUBLISHED', ...(q.creator ? { creator: { handle: q.creator } } : {}), ...(q.tag ? { tags: { has: q.tag } } : {}),
        ...(q.maxDifficulty ? { OR: [{ difficulty: { lte: q.maxDifficulty } }, { difficulty: null }] } : {}),
        ...(q.maxDurationMs ? { durationMs: { lte: q.maxDurationMs } } : {}),
      },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      include: { creator: true, song: true },
      ...args,
    });
    const r = page(rows, limit);
    return { ...r, data: r.data.map(toFrame) };
  }

  async get(id: string, meId?: string) {
    const f = await this.prisma.frame.findUnique({ where: { id }, include: { creator: true, song: true } });
    if (!f) throw new NotFoundException('프레임을 찾을 수 없습니다');
    if (f.status !== 'PUBLISHED' && f.creator.userId !== meId) throw new NotFoundException('프레임을 찾을 수 없습니다');
    const savedByMe = meId ? !!(await this.prisma.frameSave.findUnique({ where: { userId_frameId: { userId: meId, frameId: id } } })) : undefined;
    return { ...toFrame(f), ...(savedByMe !== undefined ? { savedByMe } : {}) };
  }

  /** 프레임 북마크(나중에 이 프레임으로 촬영). 공개 프레임만, 여러 번 눌러도 1개 */
  async save(userId: string, id: string) {
    const f = await this.prisma.frame.findUnique({ where: { id }, select: { status: true } });
    if (!f || f.status !== 'PUBLISHED') throw new NotFoundException('프레임을 찾을 수 없습니다');
    await this.prisma.frameSave.createMany({ data: [{ userId, frameId: id }], skipDuplicates: true });
    return { frameId: id, savedByMe: true };
  }

  async unsave(userId: string, id: string) {
    await this.prisma.frameSave.deleteMany({ where: { userId, frameId: id } });
    return { frameId: id, savedByMe: false };
  }

  /** 내가 북마크한 프레임(최근 저장 순, 커서 = 프레임 id). 비공개로 바뀐 프레임은 뺌 */
  async saved(userId: string, q: CursorQuery) {
    const limit = q.limit ?? 20;
    const rows = await this.prisma.frameSave.findMany({
      where: { userId, frame: { status: 'PUBLISHED' } },
      orderBy: [{ createdAt: 'desc' }, { frameId: 'desc' }],
      take: limit + 1,
      ...(q.cursor ? { cursor: { userId_frameId: { userId, frameId: q.cursor } }, skip: 1 } : {}),
      include: { frame: { include: { creator: true, song: true } } },
    });
    const items = rows.slice(0, limit);
    return { data: items.map((s) => ({ ...toFrame(s.frame), savedByMe: true })), meta: { nextCursor: rows.length > limit ? items[items.length - 1].frameId : null } };
  }

  async create(userId: string, dto: CreateFrameDto) {
    const c = await this.creators.mine(userId);
    if (c.status !== 'APPROVED') throw new ForbiddenException('승인된 크리에이터만 프레임을 만들 수 있습니다');
    if (dto.sourceKey) await this.uploads.assertCompleted(userId, dto.sourceKey, ['FRAME_SOURCE']);
    const f = await this.prisma.frame.create({
      data: {
        creatorId: c.id, title: dto.title, description: dto.description, songId: dto.songId, tags: dto.tags ?? [],
        layout: (dto.layout ?? { x: 0.7, y: 0.55, scale: 0.9, mirror: false, depth: 'front' }) as any,
        sourceKey: dto.sourceKey, status: dto.sourceKey ? 'PROCESSING' : 'DRAFT', difficulty: dto.difficulty, bpm: dto.bpm,
        ...(dto.sourceKey ? { jobs: { create: { type: 'FRAME_MATTING' } } } : {}),
      },
      include: { creator: true, song: true, jobs: { select: { id: true } } },
    });
    // Render Workflows가 설정돼 있으면 바로 배경 제거 실행(아니면 워커가 claim)
    for (const j of f.jobs) void startWorkflowTask('make_frame', j.id);
    return toFrame(f);
  }

  private async own(userId: string, id: string) {
    const f = await this.prisma.frame.findUnique({ where: { id }, include: { creator: true } });
    if (!f) throw new NotFoundException('프레임을 찾을 수 없습니다');
    if (f.creator.userId !== userId) throw new ForbiddenException('내 프레임이 아닙니다');
    return f;
  }

  async update(userId: string, id: string, dto: UpdateFrameDto) {
    await this.own(userId, id);
    const { version, ...data } = dto;
    const r = await this.prisma.frame.updateMany({
      where: { id, ...(version !== undefined ? { version } : {}) },
      data: { ...data, layout: data.layout as any, version: { increment: 1 } },
    });
    if (!r.count) throw new ConflictException({ code: 'VERSION_CONFLICT', message: '다른 곳에서 먼저 고쳤습니다. 새로 불러온 뒤 다시 고치세요' });
    return toFrame(await this.prisma.frame.findUniqueOrThrow({ where: { id }, include: { creator: true, song: true } }));
  }

  async publish(userId: string, id: string) {
    const f0 = await this.own(userId, id);
    if (f0.status !== 'READY' && f0.status !== 'PUBLISHED') throw new BadRequestException(`배경 제거가 끝난(READY) 프레임만 공개할 수 있습니다. 지금: ${f0.status}`);
    const f = await this.prisma.frame.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: f0.publishedAt ?? new Date() }, include: { creator: true, song: true } });
    return toFrame(f);
  }

  /** 공개 취소: 탐색·검색·새 촬영에서 빠짐(이미 올라온 게시물은 그대로). 다시 publish하면 공개 */
  async unpublish(userId: string, id: string) {
    const f0 = await this.own(userId, id);
    if (f0.status !== 'PUBLISHED') throw new BadRequestException(`공개된 프레임만 공개를 취소할 수 있습니다. 지금: ${f0.status}`);
    const f = await this.prisma.frame.update({ where: { id }, data: { status: 'READY' }, include: { creator: true, song: true } });
    return toFrame(f);
  }

  async studio(userId: string) {
    const c = await this.creators.mine(userId);
    const rows = await this.prisma.frame.findMany({
      where: { creatorId: c.id }, orderBy: { createdAt: 'desc' },
      include: { creator: true, song: true, jobs: { orderBy: { createdAt: 'desc' }, take: 1 }, _count: { select: { posts: true } } },
    });
    return rows.map((f) => ({ ...toFrame(f), postCount: f._count.posts, job: f.jobs[0] ? { status: f.jobs[0].status, progress: f.jobs[0].progress, lastError: f.jobs[0].lastError } : null }));
  }
}

@ApiTags('frames')
@ApiBearerAuth()
@Controller('me')
export class FrameSavesController {
  constructor(private svc: FramesService) {}

  @Get('frame-saves')
  @ApiOperation({ summary: '마이페이지: 북마크한 프레임', description: '프레임 목록과 같은 모양 + savedByMe. 커서 = 프레임 id' })
  list(@CurrentUser() u: AuthUser, @Query() q: CursorQuery) {
    return this.svc.saved(u.id, q);
  }
}

@ApiTags('frames')
@ApiBearerAuth()
@Controller('frames')
export class FramesController {
  constructor(private svc: FramesService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: '공개 프레임 목록(촬영 버튼 → 프레임 고르기)' })
  list(@Query() q: FrameQuery) {
    return this.svc.list(q);
  }

  @Get('studio')
  @ApiOperation({ summary: '(크리에이터) 내 프레임 전체와 처리 상태' })
  studio(@CurrentUser() u: AuthUser) {
    return this.svc.studio(u.id);
  }

  @Public()
  @Get(':id')
  @ApiOperation({ summary: '프레임 상세', description: 'alphaVideoUrl = 위 절반 색·아래 절반 마스크(stacked alpha) mp4 → WebGL로 카메라 위에 합성' })
  get(@Param('id') id: string, @CurrentUser() u?: AuthUser) {
    return this.svc.get(id, u?.id);
  }

  @Post(':id/save')
  @HttpCode(200)
  @ApiOperation({ summary: '프레임 북마크(나중에 이 프레임으로 촬영)', description: '공개 프레임만. 여러 번 불러도 1개' })
  save(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.save(u.id, id);
  }

  @Delete(':id/save')
  @ApiOperation({ summary: '프레임 북마크 취소' })
  unsave(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.unsave(u.id, id);
  }

  @Post()
  @ApiOperation({ summary: '(크리에이터) 프레임 만들기', description: 'sourceKey가 있으면 PROCESSING + 배경 제거 작업 등록 → 워커가 끝내면 READY' })
  create(@CurrentUser() u: AuthUser, @Body() dto: CreateFrameDto) {
    return this.svc.create(u.id, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: '(크리에이터) 제목·배치·태그 수정' })
  update(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: UpdateFrameDto) {
    return this.svc.update(u.id, id, dto);
  }

  @Post(':id/publish')
  @HttpCode(200)
  @ApiOperation({ summary: '(크리에이터) 공개', description: 'READY일 때만' })
  publish(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.publish(u.id, id);
  }

  @Post(':id/unpublish')
  @HttpCode(200)
  @ApiOperation({ summary: '(크리에이터) 공개 취소', description: '탐색·검색·새 촬영에서 빠짐. 이미 올라온 게시물은 그대로. 다시 공개하려면 publish' })
  unpublish(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.unpublish(u.id, id);
  }
}

@Module({ imports: [CreatorsModule, UploadsModule], controllers: [FramesController, FrameSavesController], providers: [FramesService] })
export class FramesModule {}
