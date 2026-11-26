import { Body, Controller, Delete, Get, HttpCode, Injectable, Module, Post, Res, UseGuards } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Transform } from 'class-transformer';
import { Equals, IsBoolean, IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { existsSync } from 'fs';
import { join } from 'path';
import { AdminTokenGuard } from '../common/admin.guard';
import { Public } from '../common/decorators';
import { perMin } from '../common/limits';
import { PrismaService } from '../common/prisma.service';
import { LANDING_HTML } from './landing';

/**
 * 대기자 명단 + 가격 질문(오디언스 증거). 이름·전화·IP는 받지 않음. 이메일은 소문자로 1명 1줄(다시 내면 답만 갱신).
 * 통계 API는 이메일을 절대 내보내지 않음. 삭제 요청은 운영자가 DELETE /admin/waitlist {email}로 처리.
 */
export const PRICE = ['free_only', 'inr_49', 'inr_99', 'inr_149', 'inr_299', 'usd_equivalent'] as const;
export const USE = ['weekly', 'monthly', 'try_once', 'not_sure'] as const;
const up = (v: string) => v.toUpperCase();

export class JoinWaitlistDto {
  @ApiProperty() @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value)) @IsEmail() @MaxLength(200) email!: string;
  @ApiPropertyOptional({ example: 'IN' }) @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value)) @Matches(/^[A-Z]{2}$/) country?: string;
  @ApiProperty({ enum: ['fan', 'creator'] }) @IsIn(['fan', 'creator']) role!: string;
  @ApiProperty() @IsBoolean() followsTushar!: boolean;
  @ApiProperty({ enum: PRICE, description: '한 달에 낼 수 있는 금액(크리에이터 멤버십)' }) @IsIn(PRICE as unknown as string[]) priceAnswer!: string;
  @ApiProperty({ enum: USE }) @IsIn(USE as unknown as string[]) wouldUse!: string;
  @ApiPropertyOptional({ description: '들어온 곳(?src=)' }) @IsOptional() @IsString() @Length(0, 40) @Matches(/^[\w.-]*$/) source?: string;
  @ApiProperty({ description: '연락 동의(필수)' }) @Equals(true) consent!: boolean;
}
export class DeleteWaitlistDto { @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value)) @IsEmail() email!: string; }

@Injectable()
export class WaitlistService {
  constructor(private prisma: PrismaService) {}

  async join(dto: JoinWaitlistDto) {
    const data = {
      country: dto.country ?? null, role: up(dto.role) as any, followsTushar: dto.followsTushar,
      priceAnswer: up(dto.priceAnswer) as any, wouldUse: up(dto.wouldUse) as any, source: dto.source || null,
    };
    const r = await this.prisma.waitlistEntry.upsert({ where: { email: dto.email }, create: { email: dto.email, ...data }, update: data, select: { createdAt: true, updatedAt: true } });
    return { joined: true, updated: r.updatedAt.getTime() - r.createdAt.getTime() > 1000 };
  }

  async stats() {
    const by = async (field: 'priceAnswer' | 'role' | 'country' | 'source' | 'wouldUse' | 'followsTushar') => {
      const rows = await this.prisma.waitlistEntry.groupBy({ by: [field], _count: { _all: true } });
      return Object.fromEntries(rows.map((r: any) => [String(r[field] ?? 'unknown').toLowerCase(), r._count._all]));
    };
    const total = await this.prisma.waitlistEntry.count();
    const last7d = await this.prisma.waitlistEntry.count({ where: { createdAt: { gte: new Date(Date.now() - 7 * 86400_000) } } });
    const price = await by('priceAnswer');
    const paying = total - (price.free_only ?? 0);
    return {
      total, last7d, willingToPayShare: total ? Math.round((paying / total) * 1000) / 1000 : null,
      byPrice: price, byRole: await by('role'), byWouldUse: await by('wouldUse'), byFollowsTushar: await by('followsTushar'),
      byCountry: await by('country'), bySource: await by('source'), generatedAt: new Date().toISOString(),
    };
  }

  async remove(email: string) {
    const r = await this.prisma.waitlistEntry.deleteMany({ where: { email } });
    return { deleted: r.count };
  }
}

@ApiTags('waitlist')
@Controller('waitlist')
@Public()
export class WaitlistController {
  constructor(private svc: WaitlistService) {}

  @Post() @HttpCode(200) @Throttle(perMin(6))
  @ApiOperation({ summary: '대기자 등록 + 가격 질문(공개)', description: '같은 이메일로 다시 내면 답만 갱신. 이름·전화·IP 저장 안 함' })
  join(@Body() dto: JoinWaitlistDto) { return this.svc.join(dto); }
}

@ApiTags('admin')
@ApiHeader({ name: 'X-Admin-Token', required: true })
@Controller('admin/waitlist')
@Public()
@SkipThrottle()
@UseGuards(AdminTokenGuard)
export class WaitlistAdminController {
  constructor(private svc: WaitlistService) {}

  @Get('stats') @ApiOperation({ summary: '(운영자) 대기자 통계(가격·역할·나라·유입, 이메일 없음)' })
  stats() { return this.svc.stats(); }

  @Delete() @ApiOperation({ summary: '(운영자) 삭제 요청 처리', description: 'body { email }' })
  remove(@Body() dto: DeleteWaitlistDto) { return this.svc.remove(dto.email); }
}

/** 소개·대기자 페이지(GET /, /join). 외부 스크립트·추적 없음, 인라인만 */
// 빌드 위치(dist/…)와 실행 위치(Render rootDir = apps/api)가 달라도 찾게
const assetPath = (name: string) =>
  [join(process.cwd(), 'assets', 'landing', name), join(__dirname, '..', '..', 'assets', 'landing', name), join(__dirname, '..', '..', '..', 'assets', 'landing', name)]
    .find((p) => existsSync(p)) ?? null;
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

@Controller()
@Public()
@SkipThrottle()
export class LandingController {
  @Get(['', 'join']) @ApiExcludeEndpoint()
  page(@Res() res: any) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(LANDING_HTML);
  }

  @Get(['join/demo.mp4', 'join/poster.jpg']) @ApiExcludeEndpoint()
  asset(@Res() res: any) {
    const name = String(res.req.path).endsWith('.mp4') ? 'demo.mp4' : 'poster.jpg';
    const p = assetPath(name);
    if (!p) return res.status(404).end();
    // sendFile: Range 요청 지원(아이폰 사파리 영상 재생에 필요)
    res.sendFile(p, { maxAge: 86400_000, headers: { 'Content-Type': name.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg' } });
  }
}

@Module({ controllers: [WaitlistController, WaitlistAdminController, LandingController], providers: [WaitlistService, AdminTokenGuard] })
export class WaitlistModule {}
