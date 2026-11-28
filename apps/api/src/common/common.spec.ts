import { BadRequestException, CallHandler, ConflictException, ExecutionContext, UnprocessableEntityException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { lastValueFrom, of, throwError } from 'rxjs';
import { IdempotencyInterceptor, requestHash, validKey } from './idempotency';
import { perMin } from './limits';
import { cursorArgs, decodeKeyset, encodeKeyset, offsetCursor, offsetFrom, page } from './pagination';
import { isUniqueViolation, withPool } from './prisma.service';
import { UserThrottlerGuard } from './user-throttler.guard';

describe('pagination', () => {
  it('limit+1개를 받아 다음 커서를 만든다', () => {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(page(rows, 2)).toEqual({ data: [{ id: 'a' }, { id: 'b' }], meta: { nextCursor: 'b' } });
    expect(page(rows, 3).meta.nextCursor).toBeNull();
  });
  it('cursorArgs: 커서가 있으면 그 행을 건너뜀', () => {
    expect(cursorArgs({ limit: 5 })).toEqual({ take: 6, limit: 5 });
    expect(cursorArgs({ cursor: 'x', limit: 5 })).toEqual({ take: 6, cursor: { id: 'x' }, skip: 1, limit: 5 });
  });
  it('키셋 커서 왕복, 망가진 값은 null', () => {
    const at = new Date('2026-11-20T01:02:03.004Z');
    expect(decodeKeyset(encodeKeyset(at, 'u1'))).toEqual({ at, id: 'u1' });
    expect(decodeKeyset('%%%')).toBeNull();
    expect(decodeKeyset(undefined)).toBeNull();
    expect(decodeKeyset(Buffer.from('nope|').toString('base64url'))).toBeNull();
  });
  it('오프셋 커서: 음수·문자는 0', () => {
    expect(offsetFrom(offsetCursor(40))).toBe(40);
    expect(offsetFrom(Buffer.from('-3').toString('base64url'))).toBe(0);
    expect(offsetFrom('zzz')).toBe(0);
    expect(offsetFrom()).toBe(0);
  });
});

describe('DB 연결 풀', () => {
  it('connection_limit·pool_timeout이 없으면 붙이고, 있으면 그대로', () => {
    expect(withPool('postgresql://h/db', 7)).toBe('postgresql://h/db?connection_limit=7&pool_timeout=10');
    expect(withPool('postgresql://h/db?schema=x', 7)).toBe('postgresql://h/db?schema=x&connection_limit=7&pool_timeout=10');
    expect(withPool('postgresql://h/db?connection_limit=3&pool_timeout=5', 7)).toBe('postgresql://h/db?connection_limit=3&pool_timeout=5');
    expect(withPool(undefined)).toBeUndefined();
  });
  it('P2002만 고유 제약 위반으로 봄', () => {
    const e = new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });
    expect(isUniqueViolation(e)).toBe(true);
    expect(isUniqueViolation(new Error('x'))).toBe(false);
  });
});

describe('요청 수 제한', () => {
  const OLD = process.env.RATE_LIMIT_MULTIPLIER;
  afterEach(() => (process.env.RATE_LIMIT_MULTIPLIER = OLD));
  it('배수 적용, 최소 1', () => {
    process.env.RATE_LIMIT_MULTIPLIER = '0.01';
    expect(perMin(60).default.limit).toBe(1);
    process.env.RATE_LIMIT_MULTIPLIER = '2';
    expect(perMin(60)).toEqual({ default: { limit: 120, ttl: 60_000 } });
  });
  it('로그인 사용자는 사용자 id, 아니면 IP로 셈', async () => {
    const g = Object.create(UserThrottlerGuard.prototype) as UserThrottlerGuard;
    const tracker = (req: any) => (g as any).getTracker(req);
    expect(await tracker({ user: { id: 'u1' }, ip: '1.1.1.1' })).toBe('u:u1');
    expect(await tracker({ ip: '1.1.1.1', ips: [] })).toBe('ip:1.1.1.1');
    expect(await tracker({ ip: '10.0.0.1', ips: ['2.2.2.2'] })).toBe('ip:2.2.2.2');
    // Render 앞단 Cloudflare: 프록시 주소가 바뀌어도 CF-Connecting-IP로 같은 사람으로 셈
    expect(await tracker({ ip: '172.71.1.1', ips: ['172.71.1.1'], headers: { 'cf-connecting-ip': '3.3.3.3' } })).toBe('ip:3.3.3.3');
    expect(await tracker({ ip: '172.71.9.9', ips: ['172.71.9.9'], headers: { 'cf-connecting-ip': '2001:db8::1' } })).toBe('ip:2001:db8::1');
    // 이상한 값이면 무시하고 기존 방식
    expect(await tracker({ ip: '10.0.0.1', ips: ['2.2.2.2'], headers: { 'cf-connecting-ip': 'not an ip<script>' } })).toBe('ip:2.2.2.2');
  });
});

describe('Idempotency', () => {
  it('지문: 본문 키 순서와 무관, 경로·메서드·값이 다르면 다름', () => {
    const a = requestHash('post', '/p', { b: 1, a: { y: [1, { z: 2, w: 3 }], x: 0 } });
    const b = requestHash('POST', '/p', { a: { x: 0, y: [1, { w: 3, z: 2 }] }, b: 1 });
    expect(a).toBe(b);
    expect(requestHash('POST', '/p', { b: 2 })).not.toBe(requestHash('POST', '/p', { b: 1 }));
    expect(requestHash('POST', '/q', {})).not.toBe(requestHash('POST', '/p', {}));
    expect(requestHash('POST', '/p', undefined)).toBe(requestHash('POST', '/p', null));
  });
  it('키 형식', () => {
    expect(validKey('abcd-1234')).toBe(true);
    expect(validKey('short')).toBe(false);
    expect(validKey('x'.repeat(129))).toBe(false);
    expect(validKey('has space 1234')).toBe(false);
    expect(validKey(123)).toBe(false);
  });

  /** 가짜 Prisma로 인터셉터 갈래를 모두 확인 */
  function setup(existing: any, opts: { createFails?: boolean } = {}) {
    const store: any = { rows: existing ? [existing] : [] };
    const prisma: any = {
      idempotencyKey: {
        deleteMany: jest.fn(async () => ({ count: 0 })),
        create: jest.fn(async () => {
          if (opts.createFails) throw new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' });
          return {};
        }),
        findUnique: jest.fn(async () => store.rows[0] ?? null),
        update: jest.fn(async () => ({})),
      },
    };
    const reflector = { get: () => true } as unknown as Reflector;
    const res = { statusCode: 201, setHeader: jest.fn() };
    const req = { headers: { 'idempotency-key': 'key-12345' }, user: { id: 'u' }, method: 'POST', originalUrl: '/api/v1/posts?x=1', body: { a: 1 } };
    const ctx = { getHandler: () => null, switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as unknown as ExecutionContext;
    return { i: new IdempotencyInterceptor(prisma, reflector), prisma, ctx, res, req };
  }
  const handler = (v: unknown): CallHandler => ({ handle: () => of(v) });

  it('처음 온 키: 실행하고 응답을 저장', async () => {
    const { i, prisma, ctx } = setup(null);
    expect(await lastValueFrom(i.intercept(ctx, handler({ id: 'p1' })))).toEqual({ id: 'p1' });
    expect(prisma.idempotencyKey.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'DONE', response: { id: 'p1' } }) }));
  });
  it('끝난 같은 요청: 저장된 응답 + 헤더, 핸들러는 실행 안 함', async () => {
    const hash = requestHash('POST', '/api/v1/posts', { a: 1 });
    const { i, ctx, res } = setup({ requestHash: hash, status: 'DONE', response: { id: 'old' } }, { createFails: true });
    const h = { handle: jest.fn(() => of({ id: 'new' })) };
    expect(await lastValueFrom(i.intercept(ctx, h))).toEqual({ id: 'old' });
    expect(h.handle).not.toHaveBeenCalled();
    expect(res.setHeader).toHaveBeenCalledWith('Idempotent-Replayed', 'true');
  });
  it('같은 키, 다른 본문 → 422 / 처리 중 → 409 / 막 지워진 경우 → 409', async () => {
    const a = setup({ requestHash: 'other', status: 'DONE' }, { createFails: true });
    await expect(lastValueFrom(a.i.intercept(a.ctx, handler(1)))).rejects.toBeInstanceOf(UnprocessableEntityException);
    const hash = requestHash('POST', '/api/v1/posts', { a: 1 });
    const b = setup({ requestHash: hash, status: 'PENDING' }, { createFails: true });
    await expect(lastValueFrom(b.i.intercept(b.ctx, handler(1)))).rejects.toBeInstanceOf(ConflictException);
    const c = setup(null, { createFails: true });
    await expect(lastValueFrom(c.i.intercept(c.ctx, handler(1)))).rejects.toBeInstanceOf(ConflictException);
  });
  it('핸들러가 실패하면 자리를 지워 다시 시도할 수 있게', async () => {
    const { i, prisma, ctx } = setup(null);
    const boom: CallHandler = { handle: () => throwError(() => new Error('boom')) };
    await expect(lastValueFrom(i.intercept(ctx, boom))).rejects.toThrow('boom');
    expect(prisma.idempotencyKey.deleteMany).toHaveBeenLastCalledWith({ where: { userId: 'u', key: 'key-12345', status: 'PENDING' } });
  });
  it('잘못된 키 → 400, 헤더 없거나 로그인 안 했으면 그냥 통과', async () => {
    const a = setup(null);
    a.req.headers['idempotency-key'] = 'bad';
    expect(() => a.i.intercept(a.ctx, handler(1))).toThrow(BadRequestException);
    const b = setup(null);
    delete (b.req.headers as any)['idempotency-key'];
    expect(await lastValueFrom(b.i.intercept(b.ctx, handler(7)))).toBe(7);
    const c = setup(null);
    (c.req as any).user = undefined;
    expect(await lastValueFrom(c.i.intercept(c.ctx, handler(8)))).toBe(8);
  });
  it('@Idempotent가 없는 핸들러는 건드리지 않음', async () => {
    const { prisma, ctx } = setup(null);
    const i = new IdempotencyInterceptor(prisma, { get: () => false } as unknown as Reflector);
    expect(await lastValueFrom(i.intercept(ctx, handler(9)))).toBe(9);
    expect(prisma.idempotencyKey.create).not.toHaveBeenCalled();
  });
});
