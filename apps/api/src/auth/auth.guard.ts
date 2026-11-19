import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { IS_PUBLIC, ROLES } from '../common/decorators';

/** 전역 가드: Bearer JWT 확인. @Public()이면 토큰이 없어도 통과(있으면 user 채움). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private jwt: JwtService, private reflector: Reflector) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    const header: string | undefined = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (token) {
      try {
        const p = await this.jwt.verifyAsync<{ sub: string; role: string }>(token);
        req.user = { id: p.sub, role: p.role };
      } catch {
        if (!isPublic) throw new UnauthorizedException('로그인이 만료되었거나 잘못된 토큰입니다');
      }
    }
    if (!isPublic && !req.user) throw new UnauthorizedException('로그인이 필요합니다');
    const roles = this.reflector.getAllAndOverride<string[]>(ROLES, [ctx.getHandler(), ctx.getClass()]);
    if (roles?.length && !roles.includes(req.user?.role)) throw new ForbiddenException('권한이 없습니다');
    return true;
  }
}
