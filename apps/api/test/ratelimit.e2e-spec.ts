// 이 파일만 제한을 실제 값의 1/20로: 좋아요 60/분 → 3/분
process.env.RATE_LIMIT_MULTIPLIER = '0.05';
import { api, bearer, createApp, directUser, makePost, publishedFrame } from './helpers';

describe('사용자 단위 요청 수 제한', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  afterAll(async () => ctx.app.close());

  it('한 사용자가 좋아요를 너무 많이 누르면 429, 같은 IP의 다른 사용자는 영향 없음', async () => {
    ctx = await createApp();
    const { frameId } = await publishedFrame(ctx.http, ctx.prisma, ctx.app);
    const owner = await directUser(ctx.app, ctx.prisma, 'rl_owner');
    const pid = await makePost(ctx.http, owner.token, frameId);
    const a = await directUser(ctx.app, ctx.prisma, 'rl_a');
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await ctx.http.post(api(`/posts/${pid}/like`)).set(bearer(a.token))).status);
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes.slice(3)).toEqual([429, 429]);
    // 로그인 API(분당 20 → 1)도 IP 단위로 막힘
    await ctx.http.post(api('/auth/guest')).send({ nickname: 'g1' }).expect(200);
    await ctx.http.post(api('/auth/guest')).send({ nickname: 'g2' }).expect(429);
    const r = await ctx.http.post(api(`/posts/${pid}/like`)).set(bearer(a.token)).expect(429);
    expect(r.body.error.code).toBe('TOO_MANY_REQUESTS');
    const b = await directUser(ctx.app, ctx.prisma, 'rl_b');
    await ctx.http.post(api(`/posts/${pid}/like`)).set(bearer(b.token)).expect(200);
  });
});
