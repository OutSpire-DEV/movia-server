import { perMin } from '../common/limits';
import { Body, Controller, HttpCode, Injectable, Module, Post, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { OAuth2Client } from 'google-auth-library';
import { randomUUID } from 'crypto';
import { Public } from '../common/decorators';
import { PrismaService } from '../common/prisma.service';

export class GoogleLoginDto {
  /** 프론트에서 Google Identity Services로 받은 ID 토큰(credential) */
  @IsString() @IsNotEmpty()
  idToken!: string;
  /** 게스트로 쓰던 토큰(선택). 주면 게스트가 찍은 영상·저장·편집을 이 구글 계정으로 옮김 */
  @IsOptional() @IsString()
  guestToken?: string;
}

export class GuestLoginDto {
  @IsOptional() @IsString() @MaxLength(20)
  nickname?: string;
}

@Injectable()
export class AuthService {
  private google = new OAuth2Client();
  constructor(private prisma: PrismaService, private jwt: JwtService) {}

  private async issue(user: { id: string; role: string; nickname: string; avatarUrl: string | null }) {
    const accessToken = await this.jwt.signAsync({ sub: user.id, role: user.role });
    return { accessToken, tokenType: 'Bearer', user: { id: user.id, nickname: user.nickname, avatarUrl: user.avatarUrl, role: user.role } };
  }

  /** 게스트 → 구글: 구글 계정이 처음이면 게스트 계정을 그대로 구글 계정으로 바꾸고(모든 기록 유지),
   *  이미 있으면 게스트의 게시물·편집·합성·업로드·프레임 북마크를 옮긴 뒤 게스트 계정을 지움 */
  private async guestUser(guestToken?: string) {
    if (!guestToken) return null;
    try {
      const p: any = await this.jwt.verifyAsync(guestToken);
      const u = await this.prisma.user.findUnique({ where: { id: p.sub } });
      return u?.provider === 'GUEST' ? u : null;
    } catch {
      return null;
    }
  }

  async google_(idToken: string, guestToken?: string) {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) throw new ServiceUnavailableException('GOOGLE_CLIENT_ID가 설정되지 않았습니다');
    let payload;
    try {
      payload = (await this.google.verifyIdToken({ idToken, audience: clientId })).getPayload();
    } catch {
      throw new UnauthorizedException('구글 토큰 확인에 실패했습니다');
    }
    if (!payload?.sub) throw new UnauthorizedException('구글 토큰에 사용자 정보가 없습니다');
    const guest = await this.guestUser(guestToken);
    if (guest) {
      const existing = await this.prisma.user.findUnique({ where: { provider_providerId: { provider: 'GOOGLE', providerId: payload.sub } } });
      if (!existing) {
        const up = await this.prisma.user.update({ where: { id: guest.id }, data: {
          provider: 'GOOGLE', providerId: payload.sub, email: payload.email ?? null,
          nickname: guest.nickname.startsWith('guest-') ? (payload.name ?? guest.nickname).slice(0, 20) : guest.nickname,
          avatarUrl: guest.avatarUrl ?? payload.picture ?? null } });
        return { ...(await this.issue(up)), linkedGuest: true };
      }
      await this.mergeGuest(guest.id, existing.id);
      return { ...(await this.issue(existing)), linkedGuest: true };
    }
    const user = await this.prisma.user.upsert({
      where: { provider_providerId: { provider: 'GOOGLE', providerId: payload.sub } },
      update: { email: payload.email ?? undefined },
      create: {
        provider: 'GOOGLE', providerId: payload.sub, email: payload.email,
        nickname: (payload.name ?? payload.email?.split('@')[0] ?? 'dancer').slice(0, 20), avatarUrl: payload.picture,
      },
    });
    return this.issue(user);
  }

  async mergeGuest(guestId: string, toId: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.post.updateMany({ where: { userId: guestId }, data: { userId: toId } });
      await tx.edit.updateMany({ where: { userId: guestId }, data: { userId: toId } });
      await tx.compositeJob.updateMany({ where: { userId: guestId }, data: { userId: toId } });
      await tx.uploadSession.updateMany({ where: { userId: guestId }, data: { userId: toId } });
      await tx.$executeRaw`INSERT INTO "FrameSave" ("userId","frameId","createdAt") SELECT ${toId}, "frameId", "createdAt" FROM "FrameSave" WHERE "userId" = ${guestId} ON CONFLICT DO NOTHING`;
      await tx.user.delete({ where: { id: guestId } });
    });
  }

  async guest(nickname?: string) {
    if (process.env.ALLOW_GUEST === 'false') throw new ServiceUnavailableException('게스트 로그인이 꺼져 있습니다');
    const id = randomUUID();
    const user = await this.prisma.user.create({
      data: { provider: 'GUEST', providerId: id, nickname: nickname?.trim() || `guest-${id.slice(0, 6)}` },
    });
    return this.issue(user);
  }
}

@ApiTags('auth')
@Controller('auth')
@Public()
@Throttle(perMin(20))
export class AuthController {
  constructor(private auth: AuthService) {}

  @Post('google')
  @HttpCode(200)
  @ApiOperation({ summary: '구글 로그인', description: 'Google ID 토큰을 검증하고 MOVIA JWT를 발급합니다. 이후 모든 요청에 Authorization: Bearer <accessToken>' })
  google(@Body() dto: GoogleLoginDto) {
    return this.auth.google_(dto.idToken, dto.guestToken);
  }

  @Post('guest')
  @HttpCode(200)
  @ApiOperation({ summary: '게스트 로그인(데모용)', description: 'ALLOW_GUEST=false면 꺼짐' })
  guest(@Body() dto: GuestLoginDto) {
    return this.auth.guest(dto.nickname);
  }
}

@Module({
  imports: [
    JwtModule.registerAsync({
      global: true,
      useFactory: () => ({
        secret: process.env.JWT_SECRET ?? 'dev-only-change-me',
        signOptions: { expiresIn: (process.env.JWT_EXPIRES_IN ?? '7d') as any },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService],
})
export class AuthModule {}
