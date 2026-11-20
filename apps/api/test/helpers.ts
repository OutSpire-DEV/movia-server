import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL = process.env.MOVIA_E2E_DB_URL;
process.env.JWT_SECRET = 'test-secret';
process.env.WORKER_TOKEN = 'test-worker-token';
process.env.SKIP_UPLOAD_HEAD = 'true';
process.env.RATE_LIMIT_PER_MIN = '100000';
process.env.RATE_LIMIT_MULTIPLIER ??= '1000';
process.env.NODE_ENV = 'test';

import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/common/prisma.service';
import { setupApp } from '../src/setup';
import { StorageService } from '../src/storage/storage.service';

/** 저장소(R2) 가짜: 호출 횟수를 세어 '한 번만 불렸는지' 확인 */
export function makeFakeStorage() {
  const calls = { completeMultipart: 0, abortMultipart: 0 };
  return {
    calls,
    bucket: 'test',
    presignPut: async (key: string) => `https://storage.test/${key}?X-Amz-Signature=put`,
    presignGet: async (key: string) => `https://storage.test/${key}?X-Amz-Signature=get`,
    presignPart: async (key: string, _u: string, n: number) => `https://storage.test/${key}?partNumber=${n}`,
    head: async () => ({ size: 1 }),
    createMultipart: async () => 'fake-upload-id',
    completeMultipart: async () => {
      calls.completeMultipart++;
      await new Promise((r) => setTimeout(r, 30)); // 실제 저장소처럼 시간이 걸림 → 경쟁 상황 재현
    },
    abortMultipart: async () => {
      calls.abortMultipart++;
    },
  };
}

export async function createApp(storage = makeFakeStorage()) {
  const mod = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(StorageService).useValue(storage).compile();
  const app: INestApplication = mod.createNestApplication();
  setupApp(app);
  await app.init();
  return { app, http: request(app.getHttpServer()), prisma: app.get(PrismaService), storage };
}

export const api = (p: string) => `/api/v1${p}`;
export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

let seq = 0;
/** 로그인 API(분당 제한 있음)를 거치지 않고 DB에 사용자를 만들고 토큰을 직접 발급 */
export async function directUser(app: INestApplication, prisma: PrismaService, name = 'd') {
  const { JwtService } = await import('@nestjs/jwt');
  const u = await prisma.user.create({ data: { provider: 'GUEST', providerId: `t-${Date.now()}-${++seq}`, nickname: `${name}${seq}` } });
  return { id: u.id, token: await app.get(JwtService).signAsync({ sub: u.id, role: u.role }) };
}
export async function guest(http: ReturnType<typeof request>, name = 'u') {
  const r = await http.post(api('/auth/guest')).send({ nickname: `${name}${++seq}` }).expect(200);
  return { token: r.body.data.accessToken as string, id: r.body.data.user.id as string };
}

export async function upload(http: ReturnType<typeof request>, token: string, kind = 'POST_VIDEO', contentType = 'video/mp4') {
  const p = await http.post(api('/uploads/presign')).set(bearer(token)).send({ kind, contentType, size: 1_000_000 }).expect(201);
  return p.body.data as { uploadId: string; key: string };
}

/** 크리에이터 + 공개된 프레임 하나 (워커 흐름 대신 DB로 READY 처리) */
export async function publishedFrame(http: ReturnType<typeof request>, prisma: PrismaService, app?: INestApplication) {
  const c = app ? await directUser(app, prisma, 'creator') : await guest(http, 'creator');
  await http.post(api('/creators/apply')).set(bearer(c.token)).send({ handle: `cr_${Date.now()}_${++seq}`, displayName: 'C' }).expect(201);
  const f = await http.post(api('/frames')).set(bearer(c.token)).send({ title: 'F' }).expect(201);
  await prisma.frame.update({ where: { id: f.body.data.id }, data: { status: 'READY' } });
  await http.post(api(`/frames/${f.body.data.id}/publish`)).set(bearer(c.token)).expect(200);
  return { creator: c, frameId: f.body.data.id as string };
}

export async function makePost(http: ReturnType<typeof request>, token: string, frameId: string, title = 'p') {
  const u = await upload(http, token);
  await http.post(api(`/uploads/${u.uploadId}/complete`)).set(bearer(token)).expect(200);
  const r = await http.post(api('/posts')).set(bearer(token)).send({ frameId, title, videoKey: u.key }).expect(201);
  return r.body.data.id as string;
}

export const times = <T>(n: number, f: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => f(i)));
