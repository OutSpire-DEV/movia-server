import { api, bearer, createApp, guest, makePost, publishedFrame, upload } from './helpers';
import { AuthService } from '../src/auth/auth.module';

/** 11/25: 서버 합성·Render Workflows 연결·프레임 진행률/난이도·내려받기·게스트 계정 잇기 */
describe('composites & user convenience', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  const W = { 'X-Worker-Token': 'test-worker-token' };
  const calls: any[] = [];
  const realFetch = global.fetch;
  beforeAll(async () => {
    process.env.WORKER_TOKEN = 'test-worker-token';
    ctx = await createApp();
  });
  afterAll(async () => { global.fetch = realFetch; delete process.env.RENDER_API_KEY; delete process.env.RENDER_WORKFLOW; await ctx.app.close(); });

  async function readyFrame() {
    const f = await publishedFrame(ctx.http, ctx.prisma, ctx.app);
    await ctx.prisma.frame.update({ where: { id: f.frameId }, data: { alphaVideoKey: `frame-alpha/${f.frameId}/x/alpha.mp4`, difficulty: 1, durationMs: 15000 } });
    return f;
  }
  async function camUpload(token: string) {
    const u = await upload(ctx.http, token, 'CAMERA_RAW', 'video/webm');
    expect(u.key.startsWith('camera-raw/')).toBe(true);
    await ctx.http.post(api(`/uploads/${u.uploadId}/complete`)).set(bearer(token)).expect(200);
    return u.key;
  }

  it('카메라 원본 → 합성 요청 → (Workflows 실행) → 워커 처리 → videoKey로 게시', async () => {
    process.env.RENDER_API_KEY = 'rk_test'; process.env.RENDER_WORKFLOW = 'movia-wf';
    global.fetch = (async (url: any, init: any) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return new Response(JSON.stringify({ id: 'trn-1' }), { status: 200 }); }) as any;
    const f = await readyFrame();
    const me = await guest(ctx.http, 'cm');
    const other = await guest(ctx.http, 'ot');
    const camKey = await camUpload(me.token);
    // 남의 카메라 원본은 못 씀
    await ctx.http.post(api('/composites')).set(bearer(other.token)).send({ frameId: f.frameId, camKey }).expect(400);
    await ctx.http.post(api('/composites')).set(bearer(me.token)).send({ frameId: f.frameId, camKey, placement: { x: 0.5, y: 5 } }).expect(400);
    const c = await ctx.http.post(api('/composites')).set(bearer(me.token)).send({ frameId: f.frameId, camKey, side: 'auto', look: 'warm_film', placement: { x: 0.72, y: 0.9, mirror: true } }).expect(202);
    const id = c.body.data.id;
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.find((x) => x.body.task === 'movia-wf/composite_post')?.body.input).toEqual([id]);
    expect(calls[0].url).toMatch(/\/task-runs$/);
    // Workflows run: 이 작업만 가져감, 두 번째 claim은 null
    const j = await ctx.http.post(api(`/internal/composites/${id}/claim`)).set(W).expect(200);
    expect(j.body.data).toMatchObject({ jobId: id, options: { side: 'auto', look: 'warm_film', placement: { x: 0.72, y: 0.9, mirror: true } } });
    expect(j.body.data.camUrl).toContain(camKey);
    expect(j.body.data.upload.outputKey).toBe(`post-video/${me.id}/composite-${id}.mp4`);
    expect((await ctx.http.post(api(`/internal/composites/${id}/claim`)).set(W).expect(200)).body.data).toBeNull();
    await ctx.http.post(api(`/internal/composites/${id}/progress`)).set(W).send({ progress: 60 }).expect(200);
    expect((await ctx.http.get(api(`/composites/${id}`)).set(bearer(me.token)).expect(200)).body.data).toMatchObject({ status: 'RUNNING', progress: 60, videoKey: null });
    await ctx.http.get(api(`/composites/${id}`)).set(bearer(other.token)).expect(404);
    await ctx.http.post(api(`/internal/composites/${id}/complete`)).set(W).send({ outputKey: 'post-video/someone/x.mp4' }).expect(400);
    await ctx.http.post(api(`/internal/composites/${id}/complete`)).set(W).send({ outputKey: j.body.data.upload.outputKey, durationMs: 8000, report: { placement: 'auto' } }).expect(200);
    const s = (await ctx.http.get(api(`/composites/${id}`)).set(bearer(me.token)).expect(200)).body.data;
    expect(s).toMatchObject({ status: 'DONE', progress: 100, report: { placement: 'auto' } });
    expect(s.url).toContain('X-Amz-Signature=get');
    const post = await ctx.http.post(api('/posts')).set(bearer(me.token)).send({ frameId: f.frameId, title: '같이 춤', videoKey: s.videoKey }).expect(201);
    // 합성 완료 알림
    const n = await ctx.http.get(api('/notifications')).set(bearer(me.token)).expect(200);
    expect(n.body.data.some((x: any) => x.type === 'COMPOSITE_DONE')).toBe(true);
    // 내려받기: 내 영상만
    const d = await ctx.http.get(api(`/posts/${post.body.data.id}/download`)).set(bearer(me.token)).expect(200);
    expect(d.body.data.url).toContain('X-Amz-Signature=get');
    await ctx.http.get(api(`/posts/${post.body.data.id}/download`)).set(bearer(other.token)).expect(403);
    global.fetch = realFetch; delete process.env.RENDER_API_KEY; delete process.env.RENDER_WORKFLOW;
  });

  it('동시 합성은 1인 2개까지, 실패는 다시 대기열로', async () => {
    const f = await readyFrame();
    const me = await guest(ctx.http, 'cb');
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) ids.push((await ctx.http.post(api('/composites')).set(bearer(me.token)).send({ frameId: f.frameId, camKey: await camUpload(me.token) }).expect(202)).body.data.id);
    await ctx.http.post(api('/composites')).set(bearer(me.token)).send({ frameId: f.frameId, camKey: await camUpload(me.token) }).expect(409);
    const j = await ctx.http.post(api(`/internal/composites/${ids[0]}/claim`)).set(W).expect(200);
    const r = await ctx.http.post(api(`/internal/composites/${ids[0]}/fail`)).set(W).send({ reason: 'ffmpeg' }).expect(200);
    expect(r.body.data.status).toBe('QUEUED');
    expect(j.body.data.jobId).toBe(ids[0]);
  });

  it('프레임 난이도·길이 필터, 처리 진행률', async () => {
    const f = await readyFrame();
    const all = (await ctx.http.get(api('/frames?maxDifficulty=1&maxDurationMs=20000')).expect(200)).body.data;
    expect(all.some((x: any) => x.id === f.frameId && x.difficulty === 1)).toBe(true);
    await ctx.prisma.frame.update({ where: { id: f.frameId }, data: { difficulty: 3 } });
    const easy = (await ctx.http.get(api('/frames?maxDifficulty=1')).expect(200)).body.data;
    expect(easy.some((x: any) => x.id === f.frameId)).toBe(false);
    // 프레임 처리 작업: claim-by-id + 진행률
    const c = f.creator;
    const src = await upload(ctx.http, c.token, 'FRAME_SOURCE', 'video/mp4');
    await ctx.http.post(api(`/uploads/${src.uploadId}/complete`)).set(bearer(c.token)).expect(200);
    const nf = await ctx.http.post(api('/frames')).set(bearer(c.token)).send({ title: 'N', sourceKey: src.key, difficulty: 2, bpm: 100 }).expect(201);
    expect(nf.body.data).toMatchObject({ difficulty: 2, bpm: 100, status: 'PROCESSING' });
    const job = await ctx.prisma.processingJob.findFirstOrThrow({ where: { frameId: nf.body.data.id } });
    const cl = await ctx.http.post(api(`/internal/jobs/${job.id}/claim`)).set(W).expect(200);
    expect(cl.body.data.jobId).toBe(job.id);
    await ctx.http.post(api(`/internal/jobs/${job.id}/progress`)).set(W).send({ progress: 35 }).expect(200);
    const studio = (await ctx.http.get(api('/frames/studio')).set(bearer(c.token)).expect(200)).body.data;
    expect(studio.find((x: any) => x.id === nf.body.data.id).job).toMatchObject({ status: 'RUNNING', progress: 35 });
  });

  it('게스트 계정을 구글 계정으로 합치면 영상·북마크가 옮겨지고 게스트는 지워진다', async () => {
    const f = await readyFrame();
    const g = await guest(ctx.http, 'gm');
    const google = await guest(ctx.http, 'gg');
    await ctx.prisma.user.update({ where: { id: google.id }, data: { provider: 'GOOGLE', providerId: `g-${Date.now()}` } });
    const postId = await makePost(ctx.http, g.token, f.frameId, 'guest post');
    await ctx.http.post(api(`/frames/${f.frameId}/save`)).set(bearer(g.token)).expect(200);
    await ctx.http.post(api(`/frames/${f.frameId}/save`)).set(bearer(google.token)).expect(200);
    await ctx.app.get(AuthService).mergeGuest(g.id, google.id);
    expect((await ctx.prisma.post.findUniqueOrThrow({ where: { id: postId } })).userId).toBe(google.id);
    expect(await ctx.prisma.frameSave.count({ where: { userId: google.id } })).toBe(1);
    expect(await ctx.prisma.user.findUnique({ where: { id: g.id } })).toBeNull();
  });
});
