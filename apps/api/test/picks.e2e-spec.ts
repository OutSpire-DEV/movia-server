import { api, bearer, createApp, directUser, makePost, publishedFrame } from './helpers';

/** Creator's Pick: 프레임을 만든 크리에이터만 팬 영상을 골라 줄 수 있고, 팬에게 알림이 한 번만 간다 */
describe("creator's pick", () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  beforeAll(async () => { ctx = await createApp(); });
  afterAll(async () => ctx.app.close());

  it('크리에이터가 고름 → 팬 알림 1개(동시 5번) → 목록에 나옴 → 취소', async () => {
    const { creator, frameId } = await publishedFrame(ctx.http, ctx.prisma, ctx.app);
    const fan = await directUser(ctx.app, ctx.prisma, 'fan');
    const stranger = await directUser(ctx.app, ctx.prisma, 'str');
    const postId = await makePost(ctx.http, fan.token, frameId, 'my dance');

    await ctx.http.post(api(`/posts/${postId}/pick`)).set(bearer(stranger.token)).expect(403);
    await ctx.http.post(api(`/posts/${postId}/pick`)).set(bearer(fan.token)).expect(403);

    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => ctx.http.post(api(`/posts/${postId}/pick`)).set(bearer(creator.token))));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(rs[0].body.data.pickedAt).toEqual(expect.any(String));
    const notes = await ctx.prisma.notification.findMany({ where: { recipientId: fan.id, type: 'CREATOR_PICK' } });
    expect(notes).toHaveLength(1);
    expect(notes[0].postId).toBe(postId);

    const list = await ctx.http.get(api(`/frames/${frameId}/picks`)).expect(200);
    expect(list.body.data.map((p: any) => p.id)).toEqual([postId]);
    const detail = await ctx.http.get(api(`/posts/${postId}`)).expect(200);
    expect(detail.body.data.pickedAt).toEqual(expect.any(String));

    const off = await ctx.http.delete(api(`/posts/${postId}/pick`)).set(bearer(creator.token)).expect(200);
    expect(off.body.data.pickedAt).toBeNull();
    const after = await ctx.http.get(api(`/frames/${frameId}/picks`)).expect(200);
    expect(after.body.data).toHaveLength(0);
  });

  it('비공개 영상은 고를 수 없음', async () => {
    const { creator, frameId } = await publishedFrame(ctx.http, ctx.prisma, ctx.app);
    const fan = await directUser(ctx.app, ctx.prisma, 'fan2');
    const postId = await makePost(ctx.http, fan.token, frameId, 'secret');
    await ctx.http.patch(api(`/posts/${postId}`)).set(bearer(fan.token)).send({ visibility: 'PRIVATE' }).expect(200);
    await ctx.http.post(api(`/posts/${postId}/pick`)).set(bearer(creator.token)).expect(400);
  });

  it('크리에이터가 프레임 공개를 취소하면 목록에서 빠지고 다시 공개할 수 있음', async () => {
    const { creator, frameId } = await publishedFrame(ctx.http, ctx.prisma, ctx.app);
    const other = await directUser(ctx.app, ctx.prisma, 'oth');
    await ctx.http.post(api(`/frames/${frameId}/unpublish`)).set(bearer(other.token)).expect(403);
    const r = await ctx.http.post(api(`/frames/${frameId}/unpublish`)).set(bearer(creator.token)).expect(200);
    expect(r.body.data.status).toBe('READY');
    const list = await ctx.http.get(api('/frames?limit=50')).expect(200);
    expect(list.body.data.map((f: any) => f.id)).not.toContain(frameId);
    await ctx.http.post(api(`/frames/${frameId}/unpublish`)).set(bearer(creator.token)).expect(400);
    await ctx.http.post(api(`/frames/${frameId}/publish`)).set(bearer(creator.token)).expect(200);
  });
});
