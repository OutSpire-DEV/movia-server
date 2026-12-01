import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL = process.env.MOVIA_E2E_DB_URL;
process.env.JWT_SECRET = 'test-secret';
process.env.WORKER_TOKEN = 'test-worker-token';
process.env.SKIP_UPLOAD_HEAD = 'true';
process.env.RATE_LIMIT_PER_MIN = '10000';

import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup';
import { StorageService } from '../src/storage/storage.service';

/** 저장소(R2)는 가짜로: 사전 서명 URL 모양만 돌려줌 */
const fakeStorage = {
  bucket: 'test',
  presignPut: async (key: string) => `https://storage.test/${key}?X-Amz-Signature=put`,
  presignGet: async (key: string) => `https://storage.test/${key}?X-Amz-Signature=get`,
  presignPart: async (key: string, _u: string, n: number) => `https://storage.test/${key}?partNumber=${n}`,
  head: async () => ({ size: 1 }),
  createMultipart: async () => 'fake-upload-id',
  completeMultipart: async () => undefined,
  abortMultipart: async () => undefined,
};

describe('MOVIA API e2e', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  const api = (p: string) => `/api/v1${p}`;

  let creatorToken: string;
  let fanToken: string;
  let fanId: string;
  let creatorUserId: string;
  let frameId: string;
  let postId: string;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(StorageService).useValue(fakeStorage).compile();
    app = mod.createNestApplication();
    setupApp(app);
    await app.init();
    http = request(app.getHttpServer());
  });

  afterAll(async () => {
    await app.close();
  });

  it('health', async () => {
    const r = await http.get('/health').expect(200);
    expect(r.body.data.db).toBe('ok');
  });

  it('swagger json 제공', async () => {
    const r = await http.get('/api/docs-json').expect(200);
    expect(Object.keys(r.body.paths).length).toBeGreaterThan(40);
  });

  it('로그인 없이 보호된 API는 401, 오류 모양 { error: { code, message } }', async () => {
    const r = await http.get(api('/me')).expect(401);
    expect(r.body.error.code).toBe('UNAUTHORIZED');
  });

  it('게스트 로그인 2명(크리에이터 될 사람, 팬)', async () => {
    const a = await http.post(api('/auth/guest')).send({ nickname: 'creator1' }).expect(200);
    creatorToken = a.body.data.accessToken;
    creatorUserId = a.body.data.user.id;
    const b = await http.post(api('/auth/guest')).send({ nickname: 'fan1' }).expect(200);
    fanToken = b.body.data.accessToken;
    fanId = b.body.data.user.id;
    expect(fanToken).toBeTruthy();
  });

  it('구글 로그인은 GOOGLE_CLIENT_ID 없으면 503', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    await http.post(api('/auth/google')).send({ idToken: 'x' }).expect(503);
  });

  it('크리에이터 신청 → 승인(데모 자동)', async () => {
    await http.post(api('/creators/apply')).set('Authorization', `Bearer ${creatorToken}`).send({ handle: 'creator_one', displayName: 'Creator One' }).expect(201);
    const me = await http.get(api('/me')).set('Authorization', `Bearer ${creatorToken}`).expect(200);
    expect(me.body.data.creatorApplication.status).toBe('APPROVED');
    expect(me.body.data.premium.comingSoon).toBe(true);
  });

  it('업로드: 단일 PUT 주소 → complete → 프레임 만들기(배경 제거 작업 등록)', async () => {
    const p = await http.post(api('/uploads/presign')).set('Authorization', `Bearer ${creatorToken}`)
      .send({ kind: 'FRAME_SOURCE', contentType: 'video/mp4', size: 20_000_000 }).expect(201);
    expect(p.body.data.url).toContain('https://storage.test/frame-source/');
    expect(p.body.data.method).toBe('PUT');
    const c = await http.post(api(`/uploads/${p.body.data.uploadId}/complete`)).set('Authorization', `Bearer ${creatorToken}`).expect(200);
    expect(c.body.data.status).toBe('COMPLETED');
    const f = await http.post(api('/frames')).set('Authorization', `Bearer ${creatorToken}`)
      .send({ title: 'Test Frame', sourceKey: p.body.data.key, layout: { x: 0.7, y: 0.5, scale: 0.9 } }).expect(201);
    frameId = f.body.data.id;
    expect(f.body.data.status).toBe('PROCESSING');
  });

  it('100MB 넘으면 USE_MULTIPART, 멀티파트 시작 → 조각 주소 → 완료', async () => {
    const big = 250 * 1024 * 1024;
    const r = await http.post(api('/uploads/presign')).set('Authorization', `Bearer ${fanToken}`).send({ kind: 'POST_VIDEO', contentType: 'video/mp4', size: big }).expect(400);
    expect(r.body.error.code).toBe('USE_MULTIPART');
    const m = await http.post(api('/uploads/multipart')).set('Authorization', `Bearer ${fanToken}`).send({ kind: 'POST_VIDEO', contentType: 'video/mp4', size: big }).expect(201);
    expect(m.body.data.partCount).toBe(Math.ceil(big / (8 * 1024 * 1024)));
    const urls = await http.post(api(`/uploads/multipart/${m.body.data.uploadId}/part-urls`)).set('Authorization', `Bearer ${fanToken}`).send({ partNumbers: [1, 2] }).expect(200);
    expect(urls.body.data.urls).toHaveLength(2);
    const parts = Array.from({ length: m.body.data.partCount }, (_, i) => ({ partNumber: i + 1, etag: `"e${i + 1}"` }));
    await http.post(api(`/uploads/multipart/${m.body.data.uploadId}/complete`)).set('Authorization', `Bearer ${fanToken}`).send({ parts }).expect(200);
  });

  it('워커: 토큰 없으면 401, 작업 가져오기 → 완료 → 프레임 READY → 공개 → 크리에이터 알림', async () => {
    await http.post(api('/internal/jobs/claim')).expect(401);
    const j = await http.post(api('/internal/jobs/claim')).set('X-Worker-Token', 'test-worker-token').expect(200);
    expect(j.body.data.frameId).toBe(frameId);
    expect(j.body.data.upload.alphaUrl).toContain('alpha.mp4');
    await http.post(api(`/internal/jobs/${j.body.data.jobId}/complete`)).set('X-Worker-Token', 'test-worker-token')
      .send({ alphaKey: j.body.data.upload.alphaKey, thumbKey: j.body.data.upload.thumbKey, durationMs: 15000 }).expect(200);
    const empty = await http.post(api('/internal/jobs/claim')).set('X-Worker-Token', 'test-worker-token').expect(200);
    expect(empty.body.data).toBeNull();
    const pub = await http.post(api(`/frames/${frameId}/publish`)).set('Authorization', `Bearer ${creatorToken}`).expect(200);
    expect(pub.body.data.status).toBe('PUBLISHED');
    const noti = await http.get(api('/notifications')).set('Authorization', `Bearer ${creatorToken}`).expect(200);
    expect(noti.body.data[0].type).toBe('FRAME_READY');
  });

  it('팬: 영상 업로드 → 게시물 만들기', async () => {
    const p = await http.post(api('/uploads/presign')).set('Authorization', `Bearer ${fanToken}`).send({ kind: 'POST_VIDEO', contentType: 'video/webm', size: 12_000_000 }).expect(201);
    await http.post(api(`/uploads/${p.body.data.uploadId}/complete`)).set('Authorization', `Bearer ${fanToken}`).expect(200);
    const post = await http.post(api('/posts')).set('Authorization', `Bearer ${fanToken}`).send({ frameId, title: '첫 챌린지', videoKey: p.body.data.key }).expect(201);
    postId = post.body.data.id;
    expect(post.body.data.frame.creator.handle).toBe('creator_one');
  });

  it('피드: 홈·hot·트렌드 프레임·검색', async () => {
    const home = await http.get(api('/feeds/home')).set('Authorization', `Bearer ${creatorToken}`).expect(200);
    expect(home.body.data.recommended.map((p: any) => p.id)).toContain(postId);
    // 다른 테스트 파일의 게시물도 같은 DB에 있을 수 있어 '포함'으로 확인
    const hot = await http.get(api('/feeds/hot?period=24h&limit=50')).expect(200);
    expect(hot.body.data.map((p: any) => p.id)).toContain(postId);
    const tf = await http.get(api('/feeds/trending-frames?limit=50')).expect(200);
    expect(tf.body.data.map((f: any) => f.id)).toContain(frameId);
    const s = await http.get(api('/search?q=creator_one')).expect(200);
    expect(s.body.data.creators.map((c: any) => c.handle)).toContain('creator_one');
    // 검색 결과에서 바로 팔로우할 수 있게 userId 포함
    expect(s.body.data.creators.find((c: any) => c.handle === 'creator_one').userId).toEqual(expect.any(String));
  });

  it('좋아요 → 취소 (두 번 눌러도 1)', async () => {
    const auth = { Authorization: `Bearer ${creatorToken}` };
    await http.post(api(`/posts/${postId}/like`)).set(auth).expect(200);
    const l2 = await http.post(api(`/posts/${postId}/like`)).set(auth).expect(200);
    expect(l2.body.data.likeCount).toBe(1);
    expect(l2.body.data.likedByMe).toBe(true);
    const u = await http.delete(api(`/posts/${postId}/like`)).set(auth).expect(200);
    expect(u.body.data.likeCount).toBe(0);
  });

  it('댓글 쓰기·목록·삭제, 영상 주인에게 알림', async () => {
    const c = await http.post(api(`/posts/${postId}/comments`)).set('Authorization', `Bearer ${creatorToken}`).send({ body: '멋져요!' }).expect(201);
    const list = await http.get(api(`/posts/${postId}/comments`)).expect(200);
    expect(list.body.data[0].body).toBe('멋져요!');
    const n = await http.get(api('/notifications/unread-count')).set('Authorization', `Bearer ${fanToken}`).expect(200);
    expect(n.body.data.count).toBeGreaterThanOrEqual(1);
    await http.delete(api(`/comments/${c.body.data.id}`)).set('Authorization', `Bearer ${fanToken}`).expect(200);
    const p = await http.get(api(`/posts/${postId}`)).expect(200);
    expect(p.body.data.commentCount).toBe(0);
  });

  it('저장 → 마이페이지 저장 목록', async () => {
    await http.post(api(`/posts/${postId}/save`)).set('Authorization', `Bearer ${creatorToken}`).expect(200);
    const s = await http.get(api('/me/saves')).set('Authorization', `Bearer ${creatorToken}`).expect(200);
    expect(s.body.data[0].id).toBe(postId);
    expect(s.body.data[0].savedByMe).toBe(true);
  });

  it('팔로우 → 구독 피드, 팔로워 수, 자기 자신은 400', async () => {
    await http.post(api(`/users/${fanId}/follow`)).set('Authorization', `Bearer ${creatorToken}`).expect(200);
    const f = await http.get(api('/feeds/following')).set('Authorization', `Bearer ${creatorToken}`).expect(200);
    expect(f.body.data.map((p: any) => p.id)).toContain(postId);
    const prof = await http.get(api(`/users/${fanId}`)).set('Authorization', `Bearer ${creatorToken}`).expect(200);
    expect(prof.body.data.followerCount).toBe(1);
    expect(prof.body.data.isFollowing).toBe(true);
    await http.post(api(`/users/${creatorUserId}/follow`)).set('Authorization', `Bearer ${creatorToken}`).expect(400);
  });

  it('조회수 +1, 비공개로 바꾸면 남은 못 봄, 신고', async () => {
    await http.post(api(`/posts/${postId}/view`)).expect(200);
    await http.patch(api(`/posts/${postId}`)).set('Authorization', `Bearer ${fanToken}`).send({ visibility: 'PRIVATE' }).expect(200);
    await http.get(api(`/posts/${postId}`)).expect(404);
    const mine = await http.get(api(`/posts/${postId}`)).set('Authorization', `Bearer ${fanToken}`).expect(200);
    expect(mine.body.data.viewCount).toBe(1);
    await http.post(api('/reports')).set('Authorization', `Bearer ${creatorToken}`).send({ targetType: 'POST', targetId: postId, reason: '테스트' }).expect(201);
  });

  it('입력 검사: 허용 안 된 형식·모르는 필드는 400', async () => {
    await http.post(api('/uploads/presign')).set('Authorization', `Bearer ${fanToken}`).send({ kind: 'POST_VIDEO', contentType: 'application/x-msdownload', size: 10 }).expect(400);
    await http.post(api('/posts')).set('Authorization', `Bearer ${fanToken}`).send({ frameId, title: 'x', videoKey: 'nope', hacker: 1 }).expect(400);
  });
});
