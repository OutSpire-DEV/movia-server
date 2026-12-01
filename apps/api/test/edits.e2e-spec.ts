import { api, bearer, createApp, directUser, publishedFrame } from './helpers';

/** 편집기 API 초안: 저장·버전 충돌·렌더 요청·워커 처리(임대)·남의 파일 차단 */
describe('edits & renders', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  let me: { id: string; token: string }, other: { id: string; token: string };
  const W = { 'X-Worker-Token': 'test-worker-token' };
  const edl = (uid: string) => ({ version: 1, canvas: { aspect: '9:16' }, export: { resolution: 720, fps: 30 },
    assets: { v: { kind: 'video', src: `edit-asset/${uid}/clip.mp4` }, m: { kind: 'audio', src: 'assets/music/movia_beat_100bpm.m4a' } },
    main: [{ id: 'c1', type: 'clip', asset: 'v', in: 0, out: 3 }], overlays: [], audio: [{ id: 'a1', asset: 'm', start: 0 }] });

  beforeAll(async () => {
    ctx = await createApp();
    me = await directUser(ctx.app, ctx.prisma, 'ed');
    other = await directUser(ctx.app, ctx.prisma, 'ot');
  });
  afterAll(async () => ctx.app.close());

  it('저장 → 불러오기 → 같은 version 동시 저장은 하나만 성공', async () => {
    const c = await ctx.http.post(api('/edits')).set(bearer(me.token)).send({ title: '첫 편집', edl: edl(me.id) }).expect(201);
    const id = c.body.data.id;
    const g = await ctx.http.get(api(`/edits/${id}`)).set(bearer(me.token)).expect(200);
    expect(g.body.data.edl.main).toHaveLength(1);
    const rs = await Promise.all([1, 2, 3].map(() => ctx.http.put(api(`/edits/${id}`)).set(bearer(me.token)).send({ edl: edl(me.id), version: 1 })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(2);
    await ctx.http.get(api(`/edits/${id}`)).set(bearer(other.token)).expect(403);
  });

  it('남의 업로드 경로는 400', async () => {
    const r = await ctx.http.post(api('/edits')).set(bearer(me.token)).send({ edl: edl(other.id) }).expect(400);
    expect(r.body.error.code).toBe('EDL_INVALID');
  });

  it('렌더: 요청 → 워커 claim(서명 URL) → 진행률 → 완료 → 상태에 url', async () => {
    const c = await ctx.http.post(api('/edits')).set(bearer(me.token)).send({ edl: edl(me.id) }).expect(201);
    const r = await ctx.http.post(api(`/edits/${c.body.data.id}/renders`)).set(bearer(me.token)).expect(202);
    await ctx.http.post(api('/internal/renders/claim')).expect(401);
    const j = await ctx.http.post(api('/internal/renders/claim')).set(W).expect(200);
    expect(j.body.data.renderId).toBe(r.body.data.id);
    expect(Object.keys(j.body.data.assetUrls)).toEqual([`edit-asset/${me.id}/clip.mp4`]);
    await ctx.http.post(api(`/internal/renders/${r.body.data.id}/progress`)).set(W).send({ progress: 40 }).expect(200);
    await ctx.http.post(api(`/internal/renders/${r.body.data.id}/progress`)).set(W).send({ progress: 10 }).expect(200);
    const mid = await ctx.http.get(api(`/renders/${r.body.data.id}`)).set(bearer(me.token)).expect(200);
    expect(mid.body.data.progress).toBe(40); // 줄어들지 않음
    const done = [await ctx.http.post(api(`/internal/renders/${r.body.data.id}/complete`)).set(W).send({ outputKey: j.body.data.upload.outputKey, durationMs: 3000 }),
      await ctx.http.post(api(`/internal/renders/${r.body.data.id}/complete`)).set(W).send({ outputKey: j.body.data.upload.outputKey })];
    expect(done.map((d) => d.status)).toEqual([200, 200]);
    expect(done[1].body.data.alreadyDone).toBe(true);
    const s = await ctx.http.get(api(`/renders/${r.body.data.id}`)).set(bearer(me.token)).expect(200);
    expect(s.body.data.status).toBe('DONE');
    expect(s.body.data.url).toContain('X-Amz-Signature=get');
    // 렌더 결과 키는 업로드 규칙(post-video/{userId}/...)이고, 그대로 게시물 videoKey로 쓸 수 있음
    expect(s.body.data.videoKey).toBe(`post-video/${me.id}/render-${r.body.data.id}.mp4`);
    const f = await publishedFrame(ctx.http, ctx.prisma, ctx.app);
    const post = await ctx.http.post(api('/posts')).set(bearer(me.token)).send({ frameId: f.frameId, title: '편집본', videoKey: s.body.data.videoKey }).expect(201);
    expect(post.body.data.id).toBeTruthy();
    // 남의 렌더 키로는 게시 못 함
    await ctx.http.post(api('/posts')).set(bearer(other.token)).send({ frameId: f.frameId, title: 'x', videoKey: s.body.data.videoKey }).expect(400);
    await ctx.http.get(api(`/renders/${r.body.data.id}`)).set(bearer(other.token)).expect(404);
  });

  it('워커 여러 대가 동시에 claim해도 서로 다른 작업, 실패는 3번까지 재시도', async () => {
    const c = await ctx.http.post(api('/edits')).set(bearer(other.token)).send({ edl: edl(other.id) }).expect(201);
    await ctx.http.post(api(`/edits/${c.body.data.id}/renders`)).set(bearer(other.token)).expect(202);
    await ctx.http.post(api(`/edits/${c.body.data.id}/renders`)).set(bearer(other.token)).expect(202);
    await ctx.http.post(api(`/edits/${c.body.data.id}/renders`)).set(bearer(other.token)).expect(409); // 1인 동시 2개
    const got = await Promise.all([1, 2, 3, 4].map(() => ctx.http.post(api('/internal/renders/claim')).set(W)));
    const ids = got.map((g) => g.body.data?.renderId).filter(Boolean);
    expect(new Set(ids).size).toBe(2);
    const f = await ctx.http.post(api(`/internal/renders/${ids[0]}/fail`)).set(W).send({ reason: 'ffmpeg 실패' }).expect(200);
    expect(f.body.data.status).toBe('QUEUED');
  });

  it('Render Workflows: 작업 id로 claim — 같은 작업을 두 run이 동시에 가져가도 하나만', async () => {
    const c = await ctx.http.post(api('/edits')).set(bearer(me.token)).send({ edl: edl(me.id) }).expect(201);
    const r = await ctx.http.post(api(`/edits/${c.body.data.id}/renders`)).set(bearer(me.token)).expect(202);
    const id = r.body.data.id;
    await ctx.http.post(api(`/internal/renders/${id}/claim`)).expect(401);
    const got = await Promise.all([1, 2].map(() => ctx.http.post(api(`/internal/renders/${id}/claim`)).set(W).expect(200)));
    const won = got.filter((g) => g.body.data);
    expect(won).toHaveLength(1);
    expect(won[0].body.data.renderId).toBe(id);
    expect(won[0].body.data.upload.outputKey).toBe(`post-video/${me.id}/render-${id}.mp4`);
    expect(Object.keys(won[0].body.data.assetUrls)).toEqual([`edit-asset/${me.id}/clip.mp4`]);
  });
});
