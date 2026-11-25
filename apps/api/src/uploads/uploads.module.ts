import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, HttpCode, Injectable, Module, NotFoundException, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsInt, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';
import { UploadKind } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AuthUser, CurrentUser } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';
import { StorageService } from '../storage/storage.service';

const MB = 1024 * 1024;
const TYPES: Record<UploadKind, string[]> = {
  FRAME_SOURCE: ['video/mp4', 'video/quicktime', 'video/webm'],
  POST_VIDEO: ['video/mp4', 'video/webm', 'video/quicktime'],
  THUMBNAIL: ['image/jpeg', 'image/png', 'image/webp'],
  AVATAR: ['image/jpeg', 'image/png', 'image/webp'],
  EDIT_ASSET: ['video/mp4', 'video/webm', 'video/quicktime', 'image/jpeg', 'image/png', 'image/webp'],
  CAMERA_RAW: ['video/mp4', 'video/webm', 'video/quicktime'],
};
const EXT: Record<string, string> = {
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
};
const maxSize = (kind: UploadKind) =>
  (kind === 'THUMBNAIL' || kind === 'AVATAR' ? 5 : Number(process.env.MAX_VIDEO_MB ?? 500)) * MB;
const singleLimit = () => Number(process.env.SINGLE_PUT_MAX_MB ?? 100) * MB;
const PART = Number(process.env.MULTIPART_PART_MB ?? 8) * MB;

export class PresignDto {
  @ApiProperty({ enum: UploadKind }) @IsEnum(UploadKind) kind!: UploadKind;
  @ApiProperty({ example: 'video/mp4' }) @IsString() contentType!: string;
  @ApiProperty({ description: '바이트', example: 15_000_000 }) @IsInt() @Min(1) size!: number;
}

export class PartUrlsDto {
  @ApiProperty({ type: [Number], example: [1, 2, 3] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsInt({ each: true }) @Min(1, { each: true }) @Max(10000, { each: true })
  partNumbers!: number[];
}

export class PartDto {
  @ApiProperty() @IsInt() @Min(1) partNumber!: number;
  @ApiProperty({ description: 'PUT 응답 헤더의 ETag(따옴표 포함 그대로)' }) @IsString() etag!: string;
}
export class CompleteMultipartDto {
  @ApiProperty({ type: [PartDto] }) @IsArray() @ValidateNested({ each: true }) @Type(() => PartDto) parts!: PartDto[];
}

export class MultipartCreateDto extends PresignDto {
  @ApiPropertyOptional({ description: '조각 크기(바이트, 최소 5MB). 비우면 8MB' }) @IsOptional() @IsInt() @Min(5 * MB) partSize?: number;
}

@Injectable()
export class UploadsService {
  constructor(private prisma: PrismaService, private storage: StorageService) {}

  private check(dto: PresignDto) {
    if (!TYPES[dto.kind].includes(dto.contentType)) throw new BadRequestException(`${dto.kind}에 쓸 수 없는 형식: ${dto.contentType}`);
    if (dto.size > maxSize(dto.kind)) throw new BadRequestException(`파일이 너무 큽니다(최대 ${maxSize(dto.kind) / MB}MB)`);
  }
  private key(userId: string, dto: PresignDto) {
    return `${dto.kind.toLowerCase().replace('_', '-')}/${userId}/${randomUUID()}.${EXT[dto.contentType]}`;
  }
  private async own(userId: string, id: string) {
    const s = await this.prisma.uploadSession.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('업로드를 찾을 수 없습니다');
    if (s.userId !== userId) throw new ForbiddenException('내 업로드가 아닙니다');
    return s;
  }

  async presign(userId: string, dto: PresignDto) {
    this.check(dto);
    if (dto.size > singleLimit())
      throw new BadRequestException({ code: 'USE_MULTIPART', message: `${singleLimit() / MB}MB가 넘으면 /uploads/multipart를 쓰세요` });
    const key = this.key(userId, dto);
    const s = await this.prisma.uploadSession.create({ data: { userId, kind: dto.kind, key, contentType: dto.contentType, size: BigInt(dto.size) } });
    const url = await this.storage.presignPut(key, dto.contentType);
    return { uploadId: s.id, key, method: 'PUT', url, headers: { 'Content-Type': dto.contentType }, expiresIn: Number(process.env.PRESIGN_TTL_SECONDS ?? 900) };
  }

  async completeSingle(userId: string, id: string) {
    const s = await this.own(userId, id);
    if (s.uploadId) throw new BadRequestException('멀티파트 업로드는 /uploads/multipart/:id/complete를 쓰세요');
    if (process.env.SKIP_UPLOAD_HEAD !== 'true') {
      const head = await this.storage.head(s.key);
      if (!head) throw new BadRequestException('저장소에 파일이 없습니다. PUT이 끝났는지 확인하세요');
    }
    // 상태 기계: CREATED → COMPLETED 한 번만. 두 번째 호출은 아무것도 바꾸지 않고 같은 답
    const r = await this.prisma.uploadSession.updateMany({ where: { id, status: 'CREATED' }, data: { status: 'COMPLETED', completedAt: new Date() } });
    if (!r.count) return this.settled(id);
    return { uploadId: id, key: s.key, status: 'COMPLETED' };
  }

  /** 이미 끝난 업로드에 다시 complete가 오면: COMPLETED면 같은 답(멱등), ABORTED면 409 */
  private async settled(id: string) {
    const s = await this.prisma.uploadSession.findUniqueOrThrow({ where: { id } });
    if (s.status === 'COMPLETED') return { uploadId: id, key: s.key, status: 'COMPLETED', alreadyCompleted: true };
    throw new ConflictException({ code: 'UPLOAD_STATE', message: `이 업로드는 ${s.status} 상태라 완료할 수 없습니다` });
  }

  async createMultipart(userId: string, dto: MultipartCreateDto) {
    this.check(dto);
    const partSize = dto.partSize ?? PART;
    const partCount = Math.ceil(dto.size / partSize);
    if (partCount > 10000) throw new BadRequestException('조각이 너무 많습니다. partSize를 키우세요');
    const key = this.key(userId, dto);
    const uploadId = await this.storage.createMultipart(key, dto.contentType);
    const s = await this.prisma.uploadSession.create({
      data: { userId, kind: dto.kind, key, contentType: dto.contentType, size: BigInt(dto.size), uploadId, partSize, partCount, status: 'UPLOADING' },
    });
    return { uploadId: s.id, key, partSize, partCount };
  }

  async partUrls(userId: string, id: string, dto: PartUrlsDto) {
    const s = await this.own(userId, id);
    if (!s.uploadId || s.status !== 'UPLOADING') throw new BadRequestException('진행 중인 멀티파트 업로드가 아닙니다');
    const bad = dto.partNumbers.find((n) => n > (s.partCount ?? 0));
    if (bad) throw new BadRequestException(`조각 번호 ${bad}는 범위 밖입니다(1~${s.partCount})`);
    const urls = await Promise.all(dto.partNumbers.map(async (n) => ({ partNumber: n, url: await this.storage.presignPart(s.key, s.uploadId!, n) })));
    return { urls };
  }

  async completeMultipart(userId: string, id: string, dto: CompleteMultipartDto) {
    const s = await this.own(userId, id);
    if (!s.uploadId) throw new BadRequestException('멀티파트 업로드가 아닙니다');
    if (dto.parts.length !== s.partCount) throw new BadRequestException(`조각 ${s.partCount}개가 모두 필요합니다(받은 것 ${dto.parts.length}개)`);
    const nums = new Set(dto.parts.map((p) => p.partNumber));
    if (nums.size !== dto.parts.length || [...nums].some((n) => n < 1 || n > (s.partCount ?? 0))) throw new BadRequestException('조각 번호가 겹치거나 범위 밖입니다');
    // UPLOADING → COMPLETING을 먼저 차지한 요청만 저장소 합치기를 부름(동시에 두 번 와도 한 번만)
    const claim = await this.prisma.uploadSession.updateMany({ where: { id, status: 'UPLOADING' }, data: { status: 'COMPLETING' } });
    if (!claim.count) {
      const cur = await this.prisma.uploadSession.findUniqueOrThrow({ where: { id } });
      if (cur.status === 'COMPLETING') throw new ConflictException({ code: 'UPLOAD_COMPLETING', message: '합치는 중입니다. 잠시 뒤 다시 확인하세요' });
      return this.settled(id);
    }
    try {
      await this.storage.completeMultipart(s.key, s.uploadId, [...dto.parts].sort((a, b) => a.partNumber - b.partNumber));
    } catch (e) {
      await this.prisma.uploadSession.updateMany({ where: { id, status: 'COMPLETING' }, data: { status: 'UPLOADING' } });
      throw e;
    }
    await this.prisma.uploadSession.updateMany({ where: { id, status: 'COMPLETING' }, data: { status: 'COMPLETED', completedAt: new Date() } });
    return { uploadId: id, key: s.key, status: 'COMPLETED' };
  }

  async abort(userId: string, id: string) {
    const s = await this.own(userId, id);
    // 끝난 업로드는 취소 불가, 이미 취소된 것은 같은 답
    const r = await this.prisma.uploadSession.updateMany({ where: { id, status: { in: ['CREATED', 'UPLOADING'] } }, data: { status: 'ABORTED' } });
    if (!r.count) {
      const cur = await this.prisma.uploadSession.findUniqueOrThrow({ where: { id } });
      if (cur.status === 'ABORTED') return { uploadId: id, status: 'ABORTED', alreadyAborted: true };
      throw new ConflictException({ code: 'UPLOAD_STATE', message: `이 업로드는 ${cur.status} 상태라 취소할 수 없습니다` });
    }
    if (s.uploadId) await this.storage.abortMultipart(s.key, s.uploadId).catch(() => undefined); // 저장소 수명 규칙이 남은 조각을 지움
    return { uploadId: id, status: 'ABORTED' };
  }

  /** 게시물·프레임 만들 때: 내 업로드이고 끝났는지 */
  async assertCompleted(userId: string, key: string, kinds: UploadKind[]) {
    const s = await this.prisma.uploadSession.findUnique({ where: { key } });
    if (!s || s.userId !== userId || !kinds.includes(s.kind)) throw new BadRequestException('올바른 업로드 키가 아닙니다');
    if (s.status !== 'COMPLETED') throw new BadRequestException('업로드가 끝나지 않았습니다(complete를 먼저 호출)');
    return s;
  }
}

@ApiTags('uploads')
@ApiBearerAuth()
@Controller('uploads')
export class UploadsController {
  constructor(private svc: UploadsService) {}

  @Post('presign')
  @ApiOperation({ summary: '① 단일 PUT 업로드 주소 받기', description: '받은 url로 PUT(Content-Type 헤더 그대로) → 끝나면 POST /uploads/:id/complete. 100MB 초과면 USE_MULTIPART 오류 → 멀티파트로' })
  presign(@CurrentUser() u: AuthUser, @Body() dto: PresignDto) {
    return this.svc.presign(u.id, dto);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @ApiOperation({ summary: '② 단일 PUT 업로드 완료 알리기', description: '저장소에 파일이 있는지 확인하고 COMPLETED로 바꿈. 이 key를 게시물/프레임에 씀' })
  complete(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.completeSingle(u.id, id);
  }

  @Post('multipart')
  @ApiOperation({ summary: '멀티파트 ① 시작', description: '단일 PUT이 실패했거나 큰 파일일 때. partSize·partCount를 돌려줌' })
  createMultipart(@CurrentUser() u: AuthUser, @Body() dto: MultipartCreateDto) {
    return this.svc.createMultipart(u.id, dto);
  }

  @Post('multipart/:id/part-urls')
  @HttpCode(200)
  @ApiOperation({ summary: '멀티파트 ② 조각 주소 받기', description: '조각마다 PUT → 응답 헤더 ETag 저장. 실패한 조각만 다시 받아 재시도' })
  partUrls(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: PartUrlsDto) {
    return this.svc.partUrls(u.id, id, dto);
  }

  @Post('multipart/:id/complete')
  @HttpCode(200)
  @ApiOperation({ summary: '멀티파트 ③ 합치기', description: '모든 조각의 { partNumber, etag }' })
  completeMultipart(@CurrentUser() u: AuthUser, @Param('id') id: string, @Body() dto: CompleteMultipartDto) {
    return this.svc.completeMultipart(u.id, id, dto);
  }

  @Delete('multipart/:id')
  @ApiOperation({ summary: '멀티파트 취소', description: '저장소에 남은 조각도 지움' })
  abort(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.abort(u.id, id);
  }
}

@Module({ controllers: [UploadsController], providers: [UploadsService], exports: [UploadsService] })
export class UploadsModule {}
