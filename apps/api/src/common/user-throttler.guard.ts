import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/** 로그인한 사용자는 사용자 단위로, 아니면 IP 단위로 요청 수를 셈(같은 와이파이의 다른 사람끼리 막히지 않게) */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    return req.user?.id ? `u:${req.user.id}` : `ip:${req.ips?.length ? req.ips[0] : req.ip}`;
  }
}
