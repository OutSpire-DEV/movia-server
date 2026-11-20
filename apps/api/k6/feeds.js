// 피드 읽기 부하: 손님 사용자가 hot 보드 → 추천 → 영상 상세를 보는 흐름
// 실행: BASE=http://localhost:3000 k6 run k6/feeds.js   (또는 docker run --rm -i --network host -e BASE=... grafana/k6 run - < k6/feeds.js)
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE || 'http://localhost:3000';
export const options = {
  stages: [
    { duration: '10s', target: 20 },
    { duration: '20s', target: 50 },
    { duration: '10s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'], // 오류 1% 미만
    http_req_duration: ['p(95)<300'], // 95%가 300ms 안
  },
};

export default function () {
  const hot = http.get(`${BASE}/api/v1/feeds/hot?limit=20`, { tags: { name: 'hot' } });
  check(hot, { 'hot 200': (r) => r.status === 200 });
  const rec = http.get(`${BASE}/api/v1/feeds/recommended?limit=20`, { tags: { name: 'recommended' } });
  check(rec, { 'recommended 200': (r) => r.status === 200 });
  const items = hot.status === 200 ? hot.json('data') : [];
  if (items && items.length) {
    const p = items[Math.floor(Math.random() * items.length)];
    check(http.get(`${BASE}/api/v1/posts/${p.id}`, { tags: { name: 'post' } }), { 'post 200': (r) => r.status === 200 });
  }
  sleep(0.5);
}
