import { api, bearer, createApp, directUser } from './helpers';

/** 앱 안 설문 + 공개 사용 통계: 사용자당 1줄, 데모 계정은 통계에서 빠짐, 개인 정보 없음 */
describe('feedback + public stats', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  beforeAll(async () => { ctx = await createApp(); });
  afterAll(async () => { delete process.env.STATS_EXCLUDE_USER_IDS; await ctx.app.close(); });

  it('로그인 필요, 값 검사, 다시 내면 갱신', async () => {
    await ctx.http.post(api('/feedback')).send({ wouldUse: 'weekly', priceAnswer: 'inr_99' }).expect(401);
    const a = await directUser(ctx.app, ctx.prisma, 'fb1');
    await ctx.http.post(api('/feedback')).set(bearer(a.token)).send({ wouldUse: 'daily', priceAnswer: 'inr_99' }).expect(400);
    await ctx.http.post(api('/feedback')).set(bearer(a.token)).send({ wouldUse: 'weekly', priceAnswer: 'inr_99' }).expect(200);
    await ctx.http.post(api('/feedback')).set(bearer(a.token)).send({ wouldUse: 'monthly', priceAnswer: 'free_only' }).expect(200);
    const rows = await ctx.prisma.feedback.findMany({ where: { userId: a.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ wouldUse: 'MONTHLY', priceAnswer: 'FREE_ONLY' });
  });

  it('공개 통계: 집계만, 데모 계정 제외', async () => {
    const b = await directUser(ctx.app, ctx.prisma, 'fb2');
    const demo = await directUser(ctx.app, ctx.prisma, 'demo');
    await ctx.http.post(api('/feedback')).set(bearer(b.token)).send({ wouldUse: 'weekly', priceAnswer: 'inr_49' }).expect(200);
    await ctx.http.post(api('/feedback')).set(bearer(demo.token)).send({ wouldUse: 'weekly', priceAnswer: 'inr_299' }).expect(200);

    const all = (await ctx.http.get(api('/stats/public')).expect(200)).body.data;
    process.env.STATS_EXCLUDE_USER_IDS = ` ${demo.id} ,`;
    const r = (await ctx.http.get(api('/stats/public')).expect(200)).body.data;
    expect(r.excludesDemoAccounts).toBe(1);
    expect(r.users).toBe(all.users - 1);
    expect(r.survey.answers).toBe(all.survey.answers - 1);
    expect(r.survey.price.inr_299 ?? 0).toBe((all.survey.price.inr_299 ?? 0) - 1);
    expect(r.survey.willingToPayShare).toEqual(expect.any(Number));
    expect(r.composites).toEqual(expect.objectContaining({ finished: expect.any(Number), succeeded: expect.any(Number) }));
    expect(JSON.stringify(r)).not.toMatch(/@|token|email/i);
  });
});
