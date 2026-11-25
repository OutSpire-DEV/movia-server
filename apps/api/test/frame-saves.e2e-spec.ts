import { api, bearer, createApp, guest, publishedFrame } from './helpers';

/** 프론트 요청(11/25): 프레임 북마크, 프레임 creator.userId로 바로 팔로우 */
describe('frame saves & creator.userId', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  beforeAll(async () => { ctx = await createApp(); });
  afterAll(async () => ctx.app.close());

  it('북마크: 여러 번 눌러도 1개, 목록·상세에 savedByMe, 취소', async () => {
    const f = await publishedFrame(ctx.http, ctx.prisma, ctx.app);
    const me = await guest(ctx.http, 'fs');
    await ctx.http.post(api(`/frames/${f.frameId}/save`)).expect(401);
    const r = await Promise.all([1, 2, 3].map(() => ctx.http.post(api(`/frames/${f.frameId}/save`)).set(bearer(me.token))));
    expect(r.map((x) => x.status)).toEqual([200, 200, 200]);
    expect(await ctx.prisma.frameSave.count({ where: { frameId: f.frameId } })).toBe(1);
    const list = await ctx.http.get(api('/me/frame-saves')).set(bearer(me.token)).expect(200);
    expect(list.body.data.map((x: any) => x.id)).toEqual([f.frameId]);
    expect(list.body.data[0].savedByMe).toBe(true);
    const d = await ctx.http.get(api(`/frames/${f.frameId}`)).set(bearer(me.token)).expect(200);
    expect(d.body.data.savedByMe).toBe(true);
    const pub = await ctx.http.get(api(`/frames/${f.frameId}`)).expect(200);
    expect(pub.body.data.savedByMe).toBeUndefined();
    await ctx.http.delete(api(`/frames/${f.frameId}/save`)).set(bearer(me.token)).expect(200);
    expect((await ctx.http.get(api('/me/frame-saves')).set(bearer(me.token)).expect(200)).body.data).toEqual([]);
    await ctx.http.post(api('/frames/nope/save')).set(bearer(me.token)).expect(404);
  });

  it('프레임 creator에 userId가 있어 바로 팔로우할 수 있다', async () => {
    const f = await publishedFrame(ctx.http, ctx.prisma, ctx.app);
    const me = await guest(ctx.http, 'fw');
    const d = await ctx.http.get(api(`/frames/${f.frameId}`)).expect(200);
    const uid = d.body.data.creator.userId;
    expect(typeof uid).toBe('string');
    await ctx.http.post(api(`/users/${uid}/follow`)).set(bearer(me.token)).expect((x) => expect([200, 201]).toContain(x.status));
    const list = await ctx.http.get(api('/frames')).expect(200);
    expect(list.body.data.every((x: any) => typeof x.creator.userId === 'string')).toBe(true);
  });
});
