import { BeforeApplicationShutdown, Global, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

/**
 * 연결 풀: DATABASE_URL에 connection_limit이 없으면 DB_POOL_SIZE(기본 10)와 pool_timeout 10초를 붙임.
 * Render starter 인스턴스 1개 + Postgres basic(동시 연결 수 제한)을 생각한 기본값.
 */
export function withPool(url: string | undefined, size = Number(process.env.DB_POOL_SIZE ?? 10)): string | undefined {
  if (!url) return url;
  const add: string[] = [];
  if (!/[?&]connection_limit=/.test(url)) add.push(`connection_limit=${size}`);
  if (!/[?&]pool_timeout=/.test(url)) add.push('pool_timeout=10');
  if (!add.length) return url;
  return url + (url.includes('?') ? '&' : '?') + add.join('&');
}

/** P2002(고유 제약 위반) = 동시에 같은 것을 만들려다 진 쪽 */
export const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor() {
    const url = withPool(process.env.DATABASE_URL);
    super(url ? { datasources: { db: { url } } } : undefined);
  }
  async onModuleInit() {
    await this.$connect();
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }
}

/** 종료 신호를 받으면 헬스체크를 503으로 → 로드밸런서가 새 요청을 보내지 않는 동안 진행 중 요청을 마침 */
@Injectable()
export class ShutdownState implements BeforeApplicationShutdown {
  private log = new Logger('Shutdown');
  draining = false;
  async beforeApplicationShutdown(signal?: string) {
    this.draining = true;
    const wait = Number(process.env.SHUTDOWN_DRAIN_MS ?? (process.env.NODE_ENV === 'test' ? 0 : 5000));
    this.log.log(`${signal ?? 'shutdown'}: 새 요청 받지 않음, ${wait}ms 동안 진행 중 요청 마무리`);
    if (wait) await new Promise((r) => setTimeout(r, wait));
  }
}

@Global()
@Module({ providers: [PrismaService, ShutdownState], exports: [PrismaService, ShutdownState] })
export class PrismaModule {}
