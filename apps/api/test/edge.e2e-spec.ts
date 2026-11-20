import { JwtService } from '@nestjs/jwt';
import { ShutdownState } from '../src/common/prisma.service';
import { api, bearer, createApp, guest, makePost, publishedFrame, times } from './helpers';

describe('인증·입력 검사·페이지·종료', () => {
  let ctx: Awaited<ReturnType<typeof createApp>>;
  let frameId: string;

  beforeAll(async () => {
    ctx = await createApp();
    ({ frameId } = await publishedFrame(ctx.http, ctx.prisma));
  });
  afterAll(async () => ctx.app.close());

  describe('인증 가드', () => {
    it('토큰 없음 · 모양이 틀린 토큰 · 다른 비밀키 · 만료 토큰은 모두 401', async () => {
      await ctx.http.get(api('/me')).expect(401);
      await ctx.http.get(api('/me')).set({ Authorization: 'Bearer not.a.jwt' }).expect(401);
      await ctx.http.get(api('/me')).set({ Authorization: 'Basic abc' }).expect(401);
      const other = new JwtService({ secret: 'someone-else' });
      await ctx.http.get(api('/me')).set(bearer(await other.signAsync({ sub: 'x', role: 'FAN' }))).expect(401);
      const jwt = new JwtService({ secret: 'test-secret' }); // 서버와 같은 비밀키, 이미 지난 만료 시각
      const expired = await jwt.signAsync({ sub: 'x', role: 'FAN', exp: Math.floor(Date.now() / 1000) - 10 });
      const r = await ctx.http.get(api('/me')).set(bearer(expired)).expect(401);
      expect(r.body.error.message).toContain('만료');
    });

    it('공개 API는 잘못된 토큰이어도 손님으로 보여 줌(200)', async () => {
      await ctx.http.get(api('/feeds/hot')).set({ Authorization: 'Bearer broken' }).expect(200);
    });

    it('워커 API: 토큰이 틀리거나 길이가 달라도 401(시간 차이로 맞히기 방지)', async () => {
      await ctx.http.post(api('/internal/jobs/claim')).set({ 'X-Worker-Token': 'test-worker-tokeX' }).expect(401);
      await ctx.http.post(api('/internal/jobs/claim')).set({ 'X-Worker-Token': 'short' }).expect(401);
    });

    it('남의 영상은 고치거나 지울 수 없음(403)', async () => {
      const a = await guest(ctx.http, 'a');
      const b = await guest(ctx.http, 'b');
      const pid = await makePost(ctx.http, a.token, frameId);
      await ctx.http.patch(api(`/posts/${pid}`)).set(bearer(b.token)).send({ title: 'x' }).expect(403);
      await ctx.http.delete(api(`/posts/${pid}`)).set(bearer(b.token)).expect(403);
    });
  });

  describe('입력 검사', () => {
    let t: string;
    beforeAll(async () => ({ token: t } = await guest(ctx.http, 'v')));
    it.each([
      ['limit=0', '/feeds/hot?limit=0'],
      ['limit=51', '/feeds/hot?limit=51'],
      ['limit=문자', '/feeds/hot?limit=abc'],
    ])('목록 %s → 400', async (_n, path) => {
      await ctx.http.get(api(path)).expect(400);
    });
    it('댓글 501자, 빈 댓글, 모르는 필드 → 400', async () => {
      const pid = await makePost(ctx.http, t, frameId);
      await ctx.http.post(api(`/posts/${pid}/comments`)).set(bearer(t)).send({ body: 'x'.repeat(501) }).expect(400);
      await ctx.http.post(api(`/posts/${pid}/comments`)).set(bearer(t)).send({ body: '' }).expect(400);
      await ctx.http.post(api(`/posts/${pid}/comments`)).set(bearer(t)).send({ body: 'ok', admin: true }).expect(400);
    });
    it('업로드: 허용 안 된 형식, 크기 0, 잘못된 종류 → 400', async () => {
      await ctx.http.post(api('/uploads/presign')).set(bearer(t)).send({ kind: 'POST_VIDEO', contentType: 'text/html', size: 10 }).expect(400);
      await ctx.http.post(api('/uploads/presign')).set(bearer(t)).send({ kind: 'POST_VIDEO', contentType: 'video/mp4', size: 0 }).expect(400);
      await ctx.http.post(api('/uploads/presign')).set(bearer(t)).send({ kind: 'EXE', contentType: 'video/mp4', size: 10 }).expect(400);
    });
    it('남의 업로드 key로 게시물 만들기 → 400', async () => {
      const other = await guest(ctx.http, 'o');
      const p = await ctx.http.post(api('/uploads/presign')).set(bearer(other.token)).send({ kind: 'POST_VIDEO', contentType: 'video/mp4', size: 10 }).expect(201);
      await ctx.http.post(api(`/uploads/${p.body.data.uploadId}/complete`)).set(bearer(other.token)).expect(200);
      await ctx.http.post(api('/posts')).set(bearer(t)).send({ frameId, title: 'steal', videoKey: p.body.data.key }).expect(400);
    });
  });

  describe('커서 페이지 안정성', () => {
    it('목록을 넘기는 중에 새 영상이 올라와도 원래 영상이 겹치거나 빠지지 않음', async () => {
      const u = await guest(ctx.http, 'pager');
      const original: string[] = [];
      for (let i = 0; i < 23; i++) original.push(await makePost(ctx.http, u.token, frameId, `o${i}`));
      const seen: string[] = [];
      let cursor: string | null = null;
      let pageNo = 0;
      do {
        const q: string = `/users/${u.id}/posts?limit=7${cursor ? `&cursor=${cursor}` : ''}`;
        const r = await ctx.http.get(api(q)).expect(200);
        seen.push(...r.body.data.map((p: any) => p.id));
        cursor = r.body.meta.nextCursor;
        if (pageNo++ === 0) await times(4, (i) => makePost(ctx.http, u.token, frameId, `new${i}`)); // 1쪽을 본 뒤 새 영상 4개
      } while (cursor);
      const fromOriginal = seen.filter((id) => original.includes(id));
      expect(new Set(seen).size).toBe(seen.length); // 중복 없음
      expect(new Set(fromOriginal)).toEqual(new Set(original)); // 원래 23개 모두
    });

    it('팔로워 목록도 키셋 커서: 넘기는 사이 새 팔로워가 생겨도 겹치지 않음', async () => {
      const star = await guest(ctx.http, 'star');
      const fans = await times(12, () => guest(ctx.http, 'f'));
      for (const f of fans) await ctx.http.post(api(`/users/${star.id}/follow`)).set(bearer(f.token)).expect(200);
      const p1 = await ctx.http.get(api(`/users/${star.id}/followers?limit=5`)).expect(200);
      const late = await times(3, () => guest(ctx.http, 'late'));
      for (const f of late) await ctx.http.post(api(`/users/${star.id}/follow`)).set(bearer(f.token)).expect(200);
      const ids = [...p1.body.data.map((x: any) => x.id)];
      let cursor = p1.body.meta.nextCursor;
      while (cursor) {
        const r = await ctx.http.get(api(`/users/${star.id}/followers?limit=5&cursor=${cursor}`)).expect(200);
        ids.push(...r.body.data.map((x: any) => x.id));
        cursor = r.body.meta.nextCursor;
      }
      expect(new Set(ids).size).toBe(ids.length);
      expect(new Set(ids)).toEqual(new Set(fans.map((f) => f.id)));
      // 망가진 커서는 첫 쪽부터
      await ctx.http.get(api(`/users/${star.id}/followers?cursor=%%%`)).expect(200);
    });
  });

  it('종료 신호 뒤에는 헬스체크가 503(로드밸런서가 새 요청을 보내지 않게)', async () => {
    const s = ctx.app.get(ShutdownState);
    s.draining = true;
    await ctx.http.get('/health').expect(503);
    s.draining = false;
    await ctx.http.get('/health').expect(200);
  });
});
