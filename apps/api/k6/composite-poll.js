// 촬영 뒤 기다리는 사용자 흐름: 피드 둘러보기(50명) + 서버 합성 진행률 확인(30명, 3초마다) + 운영 지표(/health/deep)
// 실행: BASE=http://localhost:3000 TOKEN=<게스트 토큰> COMPOSITE_ID=<합성 id> k6 run k6/composite-poll.js
//   TOKEN·COMPOSITE_ID는 k6/prepare-composite.sh가 만들어 줌(게스트 로그인 + 합성 작업 한 줄)
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE || 'http://localhost:3000';
const AUTH = { headers: { Authorization: `Bearer ${__ENV.TOKEN}` } };

export const options = {
  scenarios: {
    browse: { executor: 'ramping-vus', exec: 'browse', stages: [{ duration: '10s', target: 50 }, { duration: '30s', target: 50 }, { duration: '5s', target: 0 }] },
    poll: { executor: 'constant-vus', exec: 'poll', vus: 30, duration: '45s' },
    ops: { executor: 'constant-arrival-rate', exec: 'ops', rate: 1, timeUnit: '1s', duration: '45s', preAllocatedVUs: 2 },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:composite}': ['p(95)<200'],
    'http_req_duration{name:hot}': ['p(95)<300'],
    'http_req_duration{name:deep}': ['p(95)<500'],
  },
};

export function browse() {
  check(http.get(`${BASE}/api/v1/feeds/hot?limit=20`, { tags: { name: 'hot' } }), { 'hot 200': (r) => r.status === 200 });
  check(http.get(`${BASE}/api/v1/frames?maxDifficulty=2&limit=20`, { tags: { name: 'frames' } }), { 'frames 200': (r) => r.status === 200 });
  sleep(1);
}

export function poll() {
  const r = http.get(`${BASE}/api/v1/composites/${__ENV.COMPOSITE_ID}`, { ...AUTH, tags: { name: 'composite' } });
  check(r, { 'composite 200': (x) => x.status === 200, 'has progress': (x) => typeof x.json('data.progress') === 'number' });
  sleep(3);
}

export function ops() {
  check(http.get(`${BASE}/health/deep`, { tags: { name: 'deep' } }), { 'deep 200': (r) => r.status === 200 });
}
