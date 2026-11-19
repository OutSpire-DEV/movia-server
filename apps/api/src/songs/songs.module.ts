import { Body, Controller, Get, Injectable, Module, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { LicenseType } from '@prisma/client';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUrl, Length, Max, Min } from 'class-validator';
import { Public, Roles } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';

export class CreateSongDto {
  @IsString() @Length(1, 100) title!: string;
  @IsString() @Length(1, 100) artist!: string;
  /** OWNED(크리에이터 소유)·CC0·CC_BY·LICENSED(계약)·PREVIEW_ONLY(iTunes 미리듣기, 영상에 넣지 않음)·BYO(사용자가 다른 앱으로 틂) */
  @IsEnum(LicenseType) licenseType!: LicenseType;
  @IsOptional() @IsString() attribution?: string;
  @IsOptional() @IsUrl() sourceUrl?: string;
  @IsOptional() @IsString() audioKey?: string;
  @IsOptional() @IsInt() @Min(40) @Max(240) bpm?: number;
  @IsOptional() @IsBoolean() allowInVideo?: boolean;
}

export class SongQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() q?: string;
}

const ALLOW: Record<LicenseType, boolean> = { OWNED: true, CC0: true, CC_BY: true, LICENSED: true, PREVIEW_ONLY: false, BYO: false };

@Injectable()
export class SongsService {
  constructor(private prisma: PrismaService) {}
  list(q?: string) {
    return this.prisma.song.findMany({
      where: q ? { OR: [{ title: { contains: q, mode: 'insensitive' } }, { artist: { contains: q, mode: 'insensitive' } }] } : {},
      orderBy: { createdAt: 'desc' }, take: 50,
    });
  }
  create(dto: CreateSongDto) {
    // 영상에 넣어도 되는지는 라이선스 종류로 정함(PREVIEW_ONLY·BYO는 항상 false)
    const allowInVideo = ALLOW[dto.licenseType] ? dto.allowInVideo ?? true : false;
    return this.prisma.song.create({ data: { ...dto, allowInVideo } });
  }
}

@ApiTags('songs')
@ApiBearerAuth()
@Controller('songs')
export class SongsController {
  constructor(private svc: SongsService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: '음원 목록·검색', description: 'allowInVideo=false인 음원은 영상에 넣지 않음' })
  list(@Query() q: SongQuery) {
    return this.svc.list(q.q);
  }

  @Roles('CREATOR', 'ADMIN')
  @Post()
  @ApiOperation({ summary: '(크리에이터) 음원 등록', description: '권리 있는 음원만. licenseType 필수' })
  create(@Body() dto: CreateSongDto) {
    return this.svc.create(dto);
  }
}

@Module({ controllers: [SongsController], providers: [SongsService] })
export class SongsModule {}
