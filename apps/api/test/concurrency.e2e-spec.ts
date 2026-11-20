import { api, bearer, createApp, guest, makeFakeStorage, makePost, publishedFrame, times, upload } from './helpers';

/**
 * 동시성: 실제 앱에서 같은 요청이 한꺼번에 몰릴 때(더블 탭, 네트워크 재시도, 워커 여러 대) 숫자와 상태가 맞는지.
 * 요청을 Promise.all로 동시에 보내고 DB의 실제 행 수와 저장된 숫자를 비교한다.
 */
describe('동시성', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  let frameId: string;
  let owner: { token: string; id: string };
  let postId: string;
  const storage = makeFakeStorage();

  beforeAll(async () => {
    ctx = await createApp(storage);
    ({ frameId } = await publishedFrame(ctx.http, ctx.prisma));
    owner = await guest(ctx.http, 'owner');
    postId = await makePost(ctx.http, owner.token, frameId);
  });
  afterAll(async () => ctx.app.close());

  const post = () => ctx.prisma.post.findUniqueOrThrow({ where: { id: postId } });

  it('같은 사람이 좋아요를 50번 동시에 → 행 1개, likeCount 1, 알림 1개', async () => {
    const u = await guest(ctx.http, 'tapper');
    const rs = await times(50, () => ctx.http.post(api(`/posts/${postId}/like`)).set(bearer(u.token)));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(await ctx.prisma.like.count({ where: { postId, userId: u.id } })).toBe(1);
    expect((await post()).likeCount).toBe(1);
    expect(await ctx.prisma.notification.count({ where: { recipientId: owner.id, actorId: u.id, type: 'LIKE' } })).toBe(1);
  });

  it('20명이 동시에 좋아요 → likeCount가 정확히 21(앞 테스트 1 + 20)', async () => {
    const users = await times(20, () => guest(ctx.http, 'fan'));
    await times(20, (i) => ctx.http.post(api(`/posts/${postId}/like`)).set(bearer(users[i].token)).expect(200));
    const p = await post();
    expect(p.likeCount).toBe(21);
    expect(await ctx.prisma.like.count({ where: { postId } })).toBe(21);
  });

  it('좋아요·취소를 섞어 마구 눌러도 저장된 숫자 = 실제 행 수', async () => {
    const users = await times(8, () => guest(ctx.http, 'mix'));
    await times(80, (i) => {
      const u = users[i % users.length];
      const req = i % 3 === 0 ? ctx.http.delete(api(`/posts/${postId}/like`)) : ctx.http.post(api(`/posts/${postId}/like`));
      return req.set(bearer(u.token));
    });
    const p = await post();
    expect(p.likeCount).toBe(await ctx.prisma.like.count({ where: { postId } }));
    expect(p.likeCount).toBeGreaterThanOrEqual(0);
  });

  it('저장 30번 동시에 → saveCount 1, 취소 30번 동시에 → 0 (음수 없음)', async () => {
    const u = await guest(ctx.http, 'saver');
    await times(30, () => ctx.http.post(api(`/posts/${postId}/save`)).set(bearer(u.token)).expect(200));
    expect((await post()).saveCount).toBe(1);
    await times(30, () => ctx.http.delete(api(`/posts/${postId}/save`)).set(bearer(u.token)).expect(200));
    expect((await post()).saveCount).toBe(0);
  });

  it('팔로우 20번 동시에 → 1줄, 409 없이 모두 200, 알림 1개', async () => {
    const a = await guest(ctx.http, 'fa');
    const rs = await times(20, () => ctx.http.post(api(`/users/${owner.id}/follow`)).set(bearer(a.token)));
    expect(rs.map((r) => r.status).filter((s) => s !== 200)).toEqual([]);
    expect(await ctx.prisma.follow.count({ where: { followerId: a.id, followeeId: owner.id } })).toBe(1);
    expect(await ctx.prisma.notification.count({ where: { recipientId: owner.id, actorId: a.id, type: 'FOLLOW' } })).toBe(1);
  });

  it('댓글 20개 동시에 → commentCount 20, 같은 댓글을 동시에 10번 지우면 한 번만 줄어듦', async () => {
    const before = (await post()).commentCount;
    const u = await guest(ctx.http, 'cm');
    const rs = await times(20, (i) => ctx.http.post(api(`/posts/${postId}/comments`)).set(bearer(u.token)).send({ body: `c${i}` }).expect(201));
    expect((await post()).commentCount).toBe(before + 20);
    const cid = rs[0].body.data.id;
    await times(10, () => ctx.http.delete(api(`/comments/${cid}`)).set(bearer(u.token)));
    expect((await post()).commentCount).toBe(before + 19);
  });

  it('조회수 100번 동시에 → 정확히 +100 (잃어버리는 증가 없음)', async () => {
    const before = (await post()).viewCount;
    await times(100, () => ctx.http.post(api(`/posts/${postId}/view`)).expect(200));
    expect((await post()).viewCount).toBe(before + 100);
  });

  describe('워커 작업 가져오기', () => {
    const W = { 'X-Worker-Token': 'test-worker-token' };
    let creatorToken: string;

    beforeAll(async () => {
      // 다른 테스트 파일이 남긴 작업이 섞이지 않게 비움
      await ctx.prisma.processingJob.updateMany({ where: { status: { in: ['QUEUED', 'RUNNING'] } }, data: { status: 'DONE' } });
      const c = await guest(ctx.http, 'wc');
      await ctx.http.post(api('/creators/apply')).set(bearer(c.token)).send({ handle: `wc_${Date.now()}`, displayName: 'W' }).expect(201);
      creatorToken = c.token;
    });

    async function queueJobs(n: number) {
      return times(n, async () => {
        const u = await upload(ctx.http, creatorToken, 'FRAME_SOURCE');
        await ctx.http.post(api(`/uploads/${u.uploadId}/complete`)).set(bearer(creatorToken)).expect(200);
        const f = await ctx.http.post(api('/frames')).set(bearer(creatorToken)).send({ title: 'J', sourceKey: u.key }).expect(201);
        return f.body.data.id as string;
      });
    }

    it('작업 5개를 워커 12대가 동시에 가져가면 → 5개를 서로 다른 워커가 하나씩, 나머지 7대는 null', async () => {
      await queueJobs(5);
      const rs = await times(12, () => ctx.http.post(api('/internal/jobs/claim')).set(W).expect(200));
      const got = rs.map((r) => r.body.data).filter(Boolean);
      expect(got).toHaveLength(5);
      expect(new Set(got.map((g: any) => g.jobId)).size).toBe(5);
      // 같은 작업을 동시에 두 번 완료 → 하나만 상태를 바꾸고 둘 다 200(멱등), 알림 1개
      const j = got[0];
      const done = await times(2, () =>
        ctx.http.post(api(`/internal/jobs/${j.jobId}/complete`)).set(W).send({ alphaKey: j.upload.alphaKey, thumbKey: j.upload.thumbKey }),
      );
      expect(done.map((d) => d.status)).toEqual([200, 200]);
      expect(done.filter((d) => d.body.data.alreadyDone).length).toBe(1);
      expect(await ctx.prisma.notification.count({ where: { type: 'FRAME_READY', frameId: j.frameId } })).toBe(1);
      // 완료된 작업을 실패로 바꾸려 하면 409
      await ctx.http.post(api(`/internal/jobs/${j.jobId}/fail`)).set(W).send({ reason: 'late' }).expect(409);
      // 남은 RUNNING 작업 정리
      await ctx.prisma.processingJob.updateMany({ where: { status: 'RUNNING' }, data: { status: 'DONE' } });
    });

    it('임대 시간이 지난 RUNNING 작업은 다른 워커가 다시 가져가고, 3번 다 쓰면 FAILED', async () => {
      const [fid] = await queueJobs(1);
      const first = await ctx.http.post(api('/internal/jobs/claim')).set(W).expect(200);
      expect(first.body.data.frameId).toBe(fid);
      // 아직 임대 중이면 아무도 못 가져감
      expect((await ctx.http.post(api('/internal/jobs/claim')).set(W).expect(200)).body.data).toBeNull();
      // 워커가 죽었다고 가정: 임대 만료
      const expire = () => ctx.prisma.processingJob.update({ where: { id: first.body.data.jobId }, data: { leaseUntil: new Date(Date.now() - 1000) } });
      await expire();
      const again = await ctx.http.post(api('/internal/jobs/claim')).set(W).expect(200);
      expect(again.body.data.jobId).toBe(first.body.data.jobId);
      await expire();
      await ctx.http.post(api('/internal/jobs/claim')).set(W).expect(200); // 3번째 시도
      await expire();
      expect((await ctx.http.post(api('/internal/jobs/claim')).set(W).expect(200)).body.data).toBeNull();
      const job = await ctx.prisma.processingJob.findUniqueOrThrow({ where: { id: first.body.data.jobId } });
      expect(job.status).toBe('FAILED');
      expect(job.attempts).toBe(3);
      expect((await ctx.prisma.frame.findUniqueOrThrow({ where: { id: fid } })).status).toBe('FAILED');
    });

    it('실패 보고: 3번 안이면 다시 QUEUED, 3번째면 FAILED', async () => {
      const [fid] = await queueJobs(1);
      for (const want of ['QUEUED', 'QUEUED', 'FAILED']) {
        const c = await ctx.http.post(api('/internal/jobs/claim')).set(W).expect(200);
        const r = await ctx.http.post(api(`/internal/jobs/${c.body.data.jobId}/fail`)).set(W).send({ reason: 'oom' }).expect(200);
        expect(r.body.data.status).toBe(want);
      }
      expect((await ctx.prisma.frame.findUniqueOrThrow({ where: { id: fid } })).status).toBe('FAILED');
    });
  });

  describe('업로드 상태 기계', () => {
    it('단일 PUT complete를 동시에 5번 → 모두 200, 실제로 바뀐 건 1번', async () => {
      const u = await guest(ctx.http, 'up');
      const s = await upload(ctx.http, u.token);
      const rs = await times(5, () => ctx.http.post(api(`/uploads/${s.uploadId}/complete`)).set(bearer(u.token)));
      expect(rs.every((r) => r.status === 200)).toBe(true);
      expect(rs.filter((r) => !r.body.data.alreadyCompleted)).toHaveLength(1);
      // 끝난 업로드는 취소 불가(409)
      await ctx.http.delete(api(`/uploads/multipart/${s.uploadId}`)).set(bearer(u.token)).expect(409);
    });

    it('멀티파트 complete를 동시에 5번 → 저장소 합치기는 딱 1번', async () => {
      const u = await guest(ctx.http, 'mp');
      const size = 20 * 1024 * 1024;
      const m = await ctx.http.post(api('/uploads/multipart')).set(bearer(u.token)).send({ kind: 'POST_VIDEO', contentType: 'video/mp4', size }).expect(201);
      const parts = Array.from({ length: m.body.data.partCount }, (_, i) => ({ partNumber: i + 1, etag: `"e${i}"` }));
      const before = storage.calls.completeMultipart;
      const rs = await times(5, () => ctx.http.post(api(`/uploads/multipart/${m.body.data.uploadId}/complete`)).set(bearer(u.token)).send({ parts }));
      expect(storage.calls.completeMultipart - before).toBe(1);
      expect(rs.filter((r) => r.status === 200 && !r.body.data.alreadyCompleted)).toHaveLength(1);
      expect(rs.every((r) => r.status === 200 || r.status === 409)).toBe(true);
      const after = await ctx.http.post(api(`/uploads/multipart/${m.body.data.uploadId}/complete`)).set(bearer(u.token)).send({ parts }).expect(200);
      expect(after.body.data.alreadyCompleted).toBe(true);
    });

    it('취소 두 번 → 둘 다 200(멱등), 취소된 업로드는 완료 불가(409), 조각 번호 중복은 400', async () => {
      const u = await guest(ctx.http, 'ab');
      const m = await ctx.http.post(api('/uploads/multipart')).set(bearer(u.token)).send({ kind: 'POST_VIDEO', contentType: 'video/mp4', size: 12 * 1024 * 1024 }).expect(201);
      const id = m.body.data.uploadId;
      await ctx.http.post(api(`/uploads/multipart/${id}/complete`)).set(bearer(u.token)).send({ parts: [{ partNumber: 1, etag: 'a' }, { partNumber: 1, etag: 'b' }] }).expect(400);
      await ctx.http.delete(api(`/uploads/multipart/${id}`)).set(bearer(u.token)).expect(200);
      const again = await ctx.http.delete(api(`/uploads/multipart/${id}`)).set(bearer(u.token)).expect(200);
      expect(again.body.data.alreadyAborted).toBe(true);
      await ctx.http.post(api(`/uploads/multipart/${id}/complete`)).set(bearer(u.token)).send({ parts: [{ partNumber: 1, etag: 'a' }, { partNumber: 2, etag: 'b' }] }).expect(409);
    });
  });

  describe('Idempotency-Key', () => {
    it('같은 키로 게시물을 동시에 5번 → 1개만 생성, 성공 응답은 모두 같은 id', async () => {
      const u = await guest(ctx.http, 'idem');
      const up = await upload(ctx.http, u.token);
      await ctx.http.post(api(`/uploads/${up.uploadId}/complete`)).set(bearer(u.token)).expect(200);
      const body = { frameId, title: 'retry', videoKey: up.key };
      const rs = await times(5, () => ctx.http.post(api('/posts')).set({ ...bearer(u.token), 'Idempotency-Key': 'post-key-0001' }).send(body));
      const ok = rs.filter((r) => r.status === 201);
      expect(ok.length).toBeGreaterThanOrEqual(1);
      expect(rs.every((r) => r.status === 201 || r.status === 409)).toBe(true);
      expect(new Set(ok.map((r) => r.body.data.id)).size).toBe(1);
      expect(await ctx.prisma.post.count({ where: { userId: u.id } })).toBe(1);
      // 끝난 뒤 다시 보내면 저장된 응답 + Idempotent-Replayed 헤더
      const re = await ctx.http.post(api('/posts')).set({ ...bearer(u.token), 'Idempotency-Key': 'post-key-0001' }).send(body).expect(201);
      expect(re.headers['idempotent-replayed']).toBe('true');
      expect(re.body.data.id).toBe(ok[0].body.data.id);
      // 같은 키, 다른 내용 → 422
      const bad = await ctx.http.post(api('/posts')).set({ ...bearer(u.token), 'Idempotency-Key': 'post-key-0001' }).send({ ...body, title: 'other' }).expect(422);
      expect(bad.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });

    it('키가 너무 짧으면 400, 실패한 요청의 키는 다시 쓸 수 있음', async () => {
      const u = await guest(ctx.http, 'idem2');
      await ctx.http.post(api(`/posts/${postId}/comments`)).set({ ...bearer(u.token), 'Idempotency-Key': 'x' }).send({ body: 'hi' }).expect(400);
      await ctx.http.post(api('/posts/nope/comments')).set({ ...bearer(u.token), 'Idempotency-Key': 'cmt-key-0001' }).send({ body: 'hi' }).expect(404);
      const ok = await ctx.http.post(api(`/posts/nope/comments`)).set({ ...bearer(u.token), 'Idempotency-Key': 'cmt-key-0001' }).send({ body: 'hi' });
      expect(ok.status).toBe(404); // 저장된 '실패'가 아니라 다시 실행된 결과
      expect(await ctx.prisma.idempotencyKey.count({ where: { userId: u.id } })).toBe(0);
    });
  });

  describe('낙관적 동시성(version)', () => {
    it('두 기기가 같은 version으로 고치면 먼저 온 쪽만 성공, 나중 쪽은 409', async () => {
      const cur = await ctx.http.get(api(`/posts/${postId}`)).set(bearer(owner.token)).expect(200);
      const v = cur.body.data.version;
      const a = await ctx.http.patch(api(`/posts/${postId}`)).set(bearer(owner.token)).send({ version: v, title: '폰에서' }).expect(200);
      expect(a.body.data.version).toBe(v + 1);
      const b = await ctx.http.patch(api(`/posts/${postId}`)).set(bearer(owner.token)).send({ version: v, title: '노트북에서' }).expect(409);
      expect(b.body.error.code).toBe('VERSION_CONFLICT');
      // version 없이 보내면 확인 없이 덮어씀(이전 동작 유지)
      await ctx.http.patch(api(`/posts/${postId}`)).set(bearer(owner.token)).send({ title: '마지막' }).expect(200);
    });

    it('동시에 같은 version으로 10번 고치면 정확히 1번만 성공', async () => {
      const v = (await ctx.prisma.post.findUniqueOrThrow({ where: { id: postId } })).version;
      const rs = await times(10, (i) => ctx.http.patch(api(`/posts/${postId}`)).set(bearer(owner.token)).send({ version: v, caption: `c${i}` }));
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 409)).toHaveLength(9);
    });
  });
});
