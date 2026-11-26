import { api, createApp } from './helpers';

/** 대기자·가격 질문(오디언스 증거), 소개 페이지, 운영 지표 */
describe('waitlist, landing, health', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  const A = { 'X-Admin-Token': 'test-admin-token' };
  const ok = (over: Record<string, unknown> = {}) => ({ email: `Fan${Date.now()}@Example.com`, role: 'fan', followsTushar: true, priceAnswer: 'inr_99', wouldUse: 'weekly', country: 'in', source: 'ig-reel', consent: true, ...over });
  beforeAll(async () => { process.env.ADMIN_TOKEN = 'test-admin-token'; ctx = await createApp(); });
  afterAll(async () => { delete process.env.ADMIN_TOKEN; await ctx.app.close(); });

  it('검증: 이메일·동의·가격 답이 맞아야 하고 모르는 칸은 거부', async () => {
    await ctx.http.post(api('/waitlist')).send(ok({ email: 'not-an-email' })).expect(400);
    await ctx.http.post(api('/waitlist')).send(ok({ consent: false })).expect(400);
    await ctx.http.post(api('/waitlist')).send(ok({ priceAnswer: 'inr_1000' })).expect(400);
    await ctx.http.post(api('/waitlist')).send(ok({ country: 'India' })).expect(400);
    await ctx.http.post(api('/waitlist')).send(ok({ phone: '010' })).expect(400);
    await ctx.http.post(api('/waitlist')).send(ok({ source: '<script>' })).expect(400);
  });

  it('같은 이메일은 대소문자 상관없이 한 줄(다시 내면 답만 갱신), 소문자로 저장', async () => {
    const email = `Same${Date.now()}@Example.COM`;
    await ctx.http.post(api('/waitlist')).send(ok({ email, priceAnswer: 'free_only' })).expect(200);
    const r = await ctx.http.post(api('/waitlist')).send(ok({ email: email.toLowerCase(), priceAnswer: 'inr_149' })).expect(200);
    expect(r.body.data.joined).toBe(true);
    const rows = await ctx.prisma.waitlistEntry.findMany({ where: { email: email.toLowerCase() } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ priceAnswer: 'INR_149', country: 'IN', source: 'ig-reel' });
  });

  it('통계는 운영자 토큰이 있어야 하고 이메일을 내보내지 않음, 삭제 요청 처리', async () => {
    await ctx.prisma.waitlistEntry.deleteMany({});
    const emails = ['a1@x.io', 'a2@x.io', 'a3@x.io', 'a4@x.io'];
    const answers = ['free_only', 'inr_49', 'inr_99', 'inr_99'];
    for (let i = 0; i < 4; i++) await ctx.http.post(api('/waitlist')).send(ok({ email: emails[i], priceAnswer: answers[i], role: i === 3 ? 'creator' : 'fan', source: i < 2 ? 'ig' : undefined })).expect(200);
    await ctx.http.get(api('/admin/waitlist/stats')).expect(401);
    await ctx.http.get(api('/admin/waitlist/stats')).set({ 'X-Admin-Token': 'wrong-token-xxxxxx' }).expect(401);
    const s = await ctx.http.get(api('/admin/waitlist/stats')).set(A).expect(200);
    expect(s.body.data).toMatchObject({ total: 4, last7d: 4, willingToPayShare: 0.75, byPrice: { free_only: 1, inr_49: 1, inr_99: 2 }, byRole: { fan: 3, creator: 1 }, bySource: { ig: 2, unknown: 2 }, byCountry: { in: 4 } });
    expect(JSON.stringify(s.body)).not.toContain('@x.io');
    const d = await ctx.http.delete(api('/admin/waitlist')).set(A).send({ email: 'A1@x.io' }).expect(200);
    expect(d.body.data.deleted).toBe(1);
    expect(await ctx.prisma.waitlistEntry.count()).toBe(3);
  });

  it('소개 페이지와 영상(Range 지원)', async () => {
    for (const p of ['/', '/join']) {
      const r = await ctx.http.get(p).expect(200);
      expect(r.headers['content-type']).toContain('text/html');
      expect(r.headers['content-security-policy']).toContain("default-src 'none'");
      expect(r.text).toContain('/api/v1/waitlist');
      expect(r.text).not.toMatch(/googletagmanager|facebook\.net|<script src=/);
    }
    const v = await ctx.http.get('/join/demo.mp4').set('Range', 'bytes=0-99').expect(206);
    expect(v.headers['content-type']).toContain('video/mp4');
    await ctx.http.get('/join/poster.jpg').expect(200);
  });

  it('헬스: 버전·가동 시간·DB 지연, deep은 대기열 지표', async () => {
    const h = await ctx.http.get('/health').expect(200);
    expect(h.body.data ?? h.body).toMatchObject({ status: 'ok', db: 'ok' });
    const body = h.body.data ?? h.body;
    expect(typeof body.uptimeSec).toBe('number');
    const d = await ctx.http.get('/health/deep').expect(200);
    const q = (d.body.data ?? d.body).queues;
    for (const k of ['frames', 'composites', 'renders']) expect(q[k]).toEqual(expect.objectContaining({ queued: expect.any(Number), failed24h: expect.any(Number) }));
  });
});
