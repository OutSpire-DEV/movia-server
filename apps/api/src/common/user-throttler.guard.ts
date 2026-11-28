import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/** Render(onrender.com) 앞단은 Cloudflare라, req.ip에는 매번 다른 프록시 주소가 잡힐 수 있음.
 *  Cloudflare가 덮어써 넣는 CF-Connecting-IP(사용자가 보낸 값은 Cloudflare가 지움)를 먼저 쓰고, 없으면 기존처럼 req.ips/req.ip. */
export function clientIp(req: Record<string, any>): string {
  const cf = req.headers?.['cf-connecting-ip'];
  const v = Array.isArray(cf) ? cf[0] : cf;
  if (typeof v === 'string' && /^[0-9a-fA-F.:]{3,45}$/.test(v.trim())) return v.trim();
  return req.ips?.length ? req.ips[0] : req.ip;
}

/** 로그인한 사용자는 사용자 단위로, 아니면 IP 단위로 요청 수를 셈(같은 와이파이의 다른 사람끼리 막히지 않게) */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return req.user?.id ? `u:${req.user.id}` : `ip:${clientIp(req)}`;
  }
}
