import {
  BadRequestException, CallHandler, ConflictException, ExecutionContext, Injectable, NestInterceptor,
  SetMetadata, UnprocessableEntityException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { from, Observable, of, throwError } from 'rxjs';
import { catchError, mergeMap, switchMap } from 'rxjs/operators';
import { PrismaService } from './prisma.service';

export const IDEMPOTENT = 'idempotent';
/** 이 POST는 Idempotency-Key 헤더를 지원함(네트워크 재시도로 같은 글이 두 번 생기지 않게) */
export const Idempotent = () => SetMetadata(IDEMPOTENT, true);

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/** 요청 지문: 메서드 + 경로 + 본문(키 순서 무관) */
export function requestHash(method: string, path: string, body: unknown): string {
  const stable = (v: any): any =>
    Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v;
  return createHash('sha256').update(JSON.stringify([method.toUpperCase(), path, stable(body ?? null)])).digest('hex');
}

export function validKey(key: unknown): key is string {
  return typeof key === 'string' && /^[A-Za-z0-9_\-:.]{8,128}$/.test(key);
}

/**
 * 처음 온 키: PENDING으로 자리 잡고 실행 → 응답 저장(DONE).
 * 같은 키·같은 요청: 저장한 응답을 그대로(Idempotent-Replayed: true).
 * 같은 키·다른 요청: 422. 아직 처리 중: 409. 실패하면 자리를 지워 다시 시도할 수 있게.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private prisma: PrismaService, private reflector: Reflector) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (!this.reflector.get<boolean>(IDEMPOTENT, ctx.getHandler())) return next.handle();
    const req = ctx.switchToHttp().getRequest();
    const res = ctx.switchToHttp().getResponse();
    const key = req.headers['idempotency-key'];
    if (key === undefined || !req.user) return next.handle();
    if (!validKey(key)) throw new BadRequestException('Idempotency-Key는 영문·숫자·-_:. 8~128자여야 합니다');
    const userId: string = req.user.id;
    const path = String(req.originalUrl ?? req.url).split('?')[0];
    const hash = requestHash(req.method, path, req.body);

    return from(this.begin(userId, key, req.method, path, hash)).pipe(
      switchMap((prev) => {
        if (prev) {
          res.setHeader('Idempotent-Replayed', 'true');
          return of(prev);
        }
        return next.handle().pipe(
          mergeMap(async (body) => {
            await this.prisma.idempotencyKey.update({
              where: { userId_key: { userId, key } },
              data: { status: 'DONE', statusCode: res.statusCode, response: (body ?? null) as Prisma.InputJsonValue },
            });
            return body;
          }),
          catchError((err) =>
            from(this.prisma.idempotencyKey.deleteMany({ where: { userId, key, status: 'PENDING' } })).pipe(switchMap(() => throwError(() => err))),
          ),
        );
      }),
    );
  }

  private async begin(userId: string, key: string, method: string, path: string, hash: string): Promise<unknown | null> {
    await this.prisma.idempotencyKey.deleteMany({ where: { userId, key, createdAt: { lt: new Date(Date.now() - IDEMPOTENCY_TTL_MS) } } });
    try {
      await this.prisma.idempotencyKey.create({ data: { userId, key, method, path, requestHash: hash, status: 'PENDING' } });
      return null;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      const ex = await this.prisma.idempotencyKey.findUnique({ where: { userId_key: { userId, key } } });
      if (!ex) throw new ConflictException({ code: 'IDEMPOTENCY_IN_PROGRESS', message: '같은 요청을 처리하고 있습니다. 잠시 뒤 다시 보내세요' });
      if (ex.requestHash !== hash) throw new UnprocessableEntityException({ code: 'IDEMPOTENCY_KEY_REUSED', message: '이 Idempotency-Key는 다른 요청에 이미 쓰였습니다' });
      if (ex.status !== 'DONE') throw new ConflictException({ code: 'IDEMPOTENCY_IN_PROGRESS', message: '같은 요청을 처리하고 있습니다. 잠시 뒤 다시 보내세요' });
      return ex.response;
    }
  }
}
