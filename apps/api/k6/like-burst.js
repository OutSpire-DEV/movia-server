// 좋아요 몰림: 사용자 VUS명이 같은 영상에 각자 좋아요를 마구(동시에) 누름.
// 끝나고 likeCount가 정확히 사용자 수인지 확인(잃어버린 증가·중복 증가가 없어야 함).
// 서버는 요청 제한을 풀고 실행: RATE_LIMIT_MULTIPLIER=1000 RATE_LIMIT_PER_MIN=1000000
import http from 'k6/http';
import { check, fail } from 'k6';

const BASE = __ENV.BASE || 'http://localhost:3000';
const VUS = Number(__ENV.VUS || 40);
export const options = {
  scenarios: { burst: { executor: 'per-vu-iterations', vus: VUS, iterations: 15, maxDuration: '60s' } },
  thresholds: { http_req_failed: ['rate<0.01'], 'checks{check:likeCount exact}': ['rate==1'] },
};
const json = { headers: { 'Content-Type': 'application/json' } };

export function setup() {
  const hot = http.get(`${BASE}/api/v1/feeds/hot?limit=1`).json('data');
  if (!hot || !hot.length) fail('영상이 없습니다. npm run seed 먼저');
  const postId = hot[0].id;
  const users = [];
  for (let i = 0; i < VUS; i++) {
    const r = http.post(`${BASE}/api/v1/auth/guest`, JSON.stringify({ nickname: `k6_${i}` }), json);
    users.push(r.json('data.accessToken'));
  }
  const before = http.get(`${BASE}/api/v1/posts/${postId}`).json('data.likeCount');
  return { postId, users, before };
}

export default function (d) {
  const token = d.users[(__VU - 1) % d.users.length];
  const r = http.post(`${BASE}/api/v1/posts/${d.postId}/like`, null, { headers: { Authorization: `Bearer ${token}` } });
  check(r, { 'like 200': (x) => x.status === 200 });
}

export function teardown(d) {
  const after = http.get(`${BASE}/api/v1/posts/${d.postId}`).json('data.likeCount');
  // 시드 데이터의 기존 좋아요(before) + 새 사용자 수. 각자 15번 눌렀지만 1번만 세야 함
  check(after, { 'likeCount exact': (v) => v === d.before + VUS });
  console.log(`likeCount before=${d.before} after=${after} users=${VUS} requests=${VUS * 15}`);
}
