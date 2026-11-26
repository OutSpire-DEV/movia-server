import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'crypto';

/** 운영자 전용: X-Admin-Token 헤더가 ADMIN_TOKEN과 같아야 함(없으면 항상 막힘) */
@Injectable()
export class AdminTokenGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const want = process.env.ADMIN_TOKEN;
    const got = ctx.switchToHttp().getRequest().headers['x-admin-token'];
    if (!want || typeof got !== 'string' || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want)))
      throw new UnauthorizedException('운영자 토큰이 맞지 않습니다');
    return true;
  }
}
