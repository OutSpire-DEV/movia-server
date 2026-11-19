# Outspire · MOVIA

크리에이터가 춤추는 영상에서 **크리에이터만 오려 낸 '프레임'**을 만들고, 사용자가 프레임을 고르면 **내 카메라 화면(나 + 내 배경) 위에 크리에이터가 겹쳐 보여** 같이 춤추고 녹화해 올리는 서비스. 포토이즘 프레임의 영상 버전. 점수 없음, 좋아요·댓글·저장 중심.

```
apps/
  api/      백엔드 (NestJS + Prisma + PostgreSQL, Swagger)   ← 이 브랜치
  web/      프론트엔드 (React 웹앱)                           ← 대근
  worker/   배경 제거 워커 (Python)                           ← 별도 브랜치
render.yaml Render 배포 설정(API + Postgres)
```

## 1. 로컬에서 실행

```bash
# 1) Postgres (도커)
docker run -d --name movia-pg -e POSTGRES_PASSWORD=movia -e POSTGRES_DB=movia -p 55432:5432 postgres:16-alpine

# 2) API
cd apps/api
cp .env.example .env          # DATABASE_URL, JWT_SECRET 정도만 채워도 실행됨
npm install
npx prisma migrate dev        # 표 만들기
npm run seed                  # 데모 데이터(크리에이터 3, 프레임 3, 영상 6)
npm run start:dev             # http://localhost:3000
```

- **Swagger UI**: http://localhost:3000/api/docs  (오른쪽 위 Authorize에 토큰 넣고 바로 호출해 보기)
- OpenAPI JSON: http://localhost:3000/api/docs-json · 파일로는 `apps/api/openapi.json` (`npm run openapi`로 다시 만듦)
- 헬스체크: http://localhost:3000/health
- 테스트: `npm test` (e2e 17개. 테스트용 DB `movia_test`가 있어야 함: `docker exec movia-pg psql -U postgres -c "CREATE DATABASE movia_test"`)

## 2. 프론트에서 부르는 법

- 주소: `http://localhost:3000/api/v1/...` (배포 후 `https://api.moviaapp.xyz/api/v1/...`)
- 로그인 후 모든 요청에 `Authorization: Bearer <accessToken>`
- 성공: `{ "data": ..., "meta": { "nextCursor": "..." } }` → 다음 쪽은 `?cursor=<nextCursor>`
- 실패: `{ "error": { "code": "UNAUTHORIZED", "message": "로그인이 필요합니다" } }`
- CORS: `.env`의 `CORS_ORIGINS`에 프론트 주소(예: `http://localhost:5173`)를 넣어야 함
- 타입 자동 생성: `npx openapi-typescript apps/api/openapi.json -o src/api/schema.ts`

```ts
// 구글 로그인: Google Identity Services 버튼의 credential(ID 토큰)을 그대로 보냄
const r = await fetch(`${API}/auth/google`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ idToken: credential }),
});
const { data } = await r.json(); // data.accessToken 저장
// 데모: POST /auth/guest { nickname } 로 바로 토큰
```

## 3. 화면별 API

| 화면 | API |
|---|---|
| 로그인 | `POST /auth/google`, (데모) `POST /auth/guest` |
| 홈 탭 | `GET /feeds/home` (안 읽은 알림 수 + 추천 10 + 구독한 사람 최신 10), 더 보기 `GET /feeds/recommended`, `GET /feeds/following`, 알림 `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/read-all` |
| 탐색 탭 | `GET /creators`, `GET /creators/:handle`, 실시간 트렌드 `GET /feeds/trending-frames` → '챌린지 하기'는 프레임 id로 촬영 화면 |
| 가운데 촬영 버튼 | 프레임 고르기 `GET /frames`, `GET /search?type=frames&q=`, 프레임 상세 `GET /frames/:id` (alphaVideoUrl, layout, song) |
| 촬영 후 올리기 | `POST /uploads/presign` → PUT → `POST /uploads/:id/complete` → `POST /posts` |
| 챌린지 탭 | hot 보드 `GET /feeds/hot?period=24h|7d|30d`, hot 크리에이터 `GET /creators/hot` |
| 영상 보기 | `GET /posts/:id`, `POST /posts/:id/view`, 좋아요 `POST/DELETE /posts/:id/like`, 저장 `POST/DELETE /posts/:id/save`, 댓글 `GET/POST /posts/:id/comments`, `DELETE /comments/:id`, 신고 `POST /reports` |
| 마이페이지 | `GET /me` (팔로워·팔로잉·게시물 수, premium.comingSoon), `GET /me/posts`, `GET /me/saves`, `PATCH /me`, `DELETE /me`(탈퇴) |
| 다른 사람 | `GET /users/:id`, `GET /users/:id/posts`, 팔로우 `POST/DELETE /users/:id/follow`, `GET /users/:id/followers|following` |
| 크리에이터 | 신청 `POST /creators/apply`, 원본 올리기(업로드 kind=FRAME_SOURCE) → `POST /frames` → 배경 제거 → READY → `POST /frames/:id/publish`, 관리 `GET /frames/studio`, 음원 `GET/POST /songs` |

hot 점수 = (좋아요×2 + 댓글×3 + 조회×0.1) / (지난 시간 + 2)^1.5 — 새 영상이 반응을 빨리 얻으면 올라가고, 시간이 지나면 내려감.

## 4. 영상 업로드 흐름

```
[브라우저]                                  [API]                         [R2/S3]
  POST /uploads/presign {kind, contentType, size}
                          ───────────────▶ 업로드 기록 + 사전 서명 URL
  PUT url (Content-Type 그대로) ───────────────────────────────────────▶ 파일 저장
  POST /uploads/:id/complete ────────────▶ 파일 있는지 확인 → COMPLETED
  POST /posts {frameId, title, videoKey} ─▶ 게시물

  ※ PUT이 실패했거나 100MB 초과(USE_MULTIPART 오류)면 멀티파트:
  POST /uploads/multipart {kind, contentType, size} ─▶ uploadId, partSize(8MB), partCount
  POST /uploads/multipart/:id/part-urls {partNumbers:[1,2,3]} ─▶ 조각별 URL
  조각마다 PUT (동시에 3~4개, 응답 헤더 ETag 저장, 실패한 조각만 재시도) ─────▶
  POST /uploads/multipart/:id/complete {parts:[{partNumber, etag}]} ─▶ 합치기
  취소: DELETE /uploads/multipart/:id
```

- R2 버킷 CORS에 프론트 주소의 `PUT`을 허용하고 `ETag` 헤더를 노출해야 멀티파트가 됨
- 끝나지 않은 멀티파트는 버킷 수명 규칙(예: 1일)으로 자동 삭제 권장

## 5. 배경 제거 워커와의 약속

크리에이터가 `POST /frames {sourceKey}` → 프레임 PROCESSING + 작업(QUEUED) 생성. 워커는 `X-Worker-Token` 헤더로:

1. `POST /api/v1/internal/jobs/claim` → `{ jobId, frameId, sourceKey, sourceUrl, upload: { alphaKey, alphaUrl, thumbKey, thumbUrl } }` (없으면 `data: null`)
2. sourceUrl로 원본 받기 → 배경 제거 → **위 절반 색 · 아래 절반 마스크(stacked alpha) mp4**와 썸네일을 alphaUrl·thumbUrl로 PUT
3. `POST /api/v1/internal/jobs/:id/complete { alphaKey, thumbKey, durationMs }` → 프레임 READY + 크리에이터에게 알림
4. 실패: `POST /api/v1/internal/jobs/:id/fail { reason }` (3번까지 다시 대기열)

## 6. 배포 (Render)

`render.yaml` → Render Dashboard > New > Blueprint. API(starter) + Postgres(basic). `GOOGLE_CLIENT_ID`, `S3_*`, `PUBLIC_MEDIA_BASE_URL`은 대시보드에서 입력. 시작할 때 `prisma migrate deploy`, 헬스체크 `/health`. 도메인: Settings > Custom Domains에 `api.moviaapp.xyz`.

## 7. 아직 안 한 것

- 영상 서버 변환(webm→mp4 720p)·썸네일 자동 생성은 워커 쪽에서 할 일
- 관리자 화면(신고 처리), 마일리지, 프리미엄 결제는 나중(프리미엄은 `GET /me`의 `premium.comingSoon`)
- 애플 로그인은 출시 때(Apple Developer 멤버십 필요)
