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

  async google_(idToken: string) {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) throw new ServiceUnavailableException('GOOGLE_CLIENT_ID가 설정되지 않았습니다');
    let payload;
    try {
      payload = (await this.google.verifyIdToken({ idToken, audience: clientId })).getPayload();
    } catch {
      throw new UnauthorizedException('구글 토큰 확인에 실패했습니다');
    }
    if (!payload?.sub) throw new UnauthorizedException('구글 토큰에 사용자 정보가 없습니다');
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
    return this.auth.google_(dto.idToken);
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
