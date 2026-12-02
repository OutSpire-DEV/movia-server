# Outspire · MOVIA

> **English README:** [README.md](README.md) · Technical documentation: [docs/TECHNICAL.md](docs/TECHNICAL.md)

크리에이터가 춤추는 영상에서 **크리에이터만 오려 낸 '프레임'**을 만들고, 사용자가 프레임을 고르면 **내 카메라 화면(나 + 내 배경) 위에 크리에이터가 겹쳐 보여** 같이 춤추고 녹화해 올리는 서비스. 포토이즘 프레임의 영상 버전. 점수 없음, 좋아요·댓글·저장 중심.

- 데모: https://movia-web.onrender.com (폰에서 열고 *Continue as guest*)
- 대회: Hack the Audience 2026. 인도 댄스 크리에이터 Tushar Shetty와 함께 만들었다.
- 기간: 2026-11-12 ~ 12-02 (이 저장소의 커밋 기준)

## 팀과 내 역할

2명이 만들었고, 크리에이터 파트너 1명이 함께했다.

| 사람 | 맡은 일 |
|---|---|
| 김도현 (이 저장소) | 기획, 백엔드 API(NestJS·Prisma·PostgreSQL), 영상 처리 워커(Python·ffmpeg·onnxruntime), 편집기 코어(`packages/edl`), Render 배포·CI·운영 문서 |
| 대근 | 프론트엔드: 리액트 PWA ([movia-web](https://github.com/OutSpire-DEV/movia-web) 저장소) |
| Tushar Shetty | 크리에이터 파트너: 요구 사항(챌린지 순위표 등)과 프레임 원본 |

이 저장소의 코드는 모두 내가 썼다.

## 숫자로 본 결과

| 항목 | 값 | 출처 |
|---|---|---|
| API 테스트 | 85개 통과, 줄 커버리지 91.8% (실제 Postgres에 e2e) | [docs/TECHNICAL.md](docs/TECHNICAL.md) |
| 피드 부하 시험 | 50명이 40초 동안 6,162요청, 오류 0%, p95 9.2ms (로컬 4코어) | 아래 8절 |
| 피드 50명 + 합성 진행률 확인 30명 | 4,190요청, 오류 0, p95 57.5ms | `apps/api/k6/composite-poll.js` |
| 같은 영상에 40명이 15번씩 동시에 좋아요 | 좋아요 수 정확히 +40 | 아래 7절 |
| 팬 영상 60초 합성 비용 | 약 $0.09 (추정: 2 vCPU에서 6.2초 영상에 64초 걸린 측정에서 계산) | [docs/TECHNICAL.md](docs/TECHNICAL.md) |
| 고정 카메라 추적 밀림 | 10초에 90px → 20px | 아래 "겪은 문제" 1 |

## 겪은 문제와 해결

**1. 카메라를 세워 두고 찍었는데 크리에이터가 점점 위로 올라갔다 (12/2)**
프레임과 프레임 사이의 이동을 구해 이어 붙이고 있었다. 배경에 반복 무늬가 있으면 작은 오차가 한 방향으로 쌓였고, 10초 만에 90px이 밀려 크리에이터의 머리가 잘리고 발이 떴다. 이어 붙이지 않고 기준 프레임과 현재 프레임을 직접 비교하게 바꿨다. 배경이 많이 바뀌어 추적이 안 될 때만 기준을 새로 잡는다. 같은 영상에서 밀림이 20px로 줄었고, 고정 카메라에 잡음을 넣은 150프레임 시험에서 1px 안에 머문다.

**2. 배포 후 첫 합성에서 크리에이터가 공중에 떴다 (12/2)**
팬을 찾지 못하면 프레임의 기본 배치를 쓰는데, 기본 배치의 y는 몸 가운데(0.55)였다. 그 값을 발 위치로 써 버려서 크리에이터가 떠 있었다. 팬을 못 찾은 이유도 따로 있었다. 팬의 발이 화면 98% 지점에 있었고, 전신 판정 기준이 98.5%라 잘린 사람으로 처리됐다. 가운데 좌표를 발 위치(가운데 + 키/2)로 바꾸고, 판정 기준을 맨 아래 몇 줄에 닿을 때만 잘린 것으로 보도록 99.6%로 올렸다.

**3. 배포 서버에서 요청 수 제한이 걸리지 않았다 (11/28)**
IP당 분당 120회로 막아 뒀는데, 배포 서버에 130번을 연달아 보내도 모두 200이었다. Render 앞단의 Cloudflare 때문에 `req.ip`가 사용자 주소가 아닌 프록시 주소로 들어왔고, 제한이 여러 칸으로 흩어졌다. `CF-Connecting-IP` 헤더를 먼저 보고, 형식이 이상하면 원래 방식으로 돌아가게 고쳤다.

**4. Render Workflows에 작업이 하나도 등록되지 않았다 (12/1)**
빌드는 성공했는데 작업 목록이 비어 있었다. mediapipe를 설치하면서 화면용 OpenCV가 같이 깔렸고, libGL이 없는 서버에서 import가 실패해 작업 등록 코드까지 가지 못했다. 빌드 스크립트(`apps/worker/build_workflows.sh`)에서 headless OpenCV로 다시 바꿔 해결했다.

**5. 같은 요청이 동시에 와도 숫자가 틀어지지 않게 (11/20)**
더블 탭, 네트워크 재시도, 워커 여러 대 때문에 같은 요청이 한꺼번에 온다. 좋아요는 `ON CONFLICT DO NOTHING`으로 실제로 넣은 경우만 수를 올렸고, 워커는 `FOR UPDATE SKIP LOCKED`와 임대 시간으로 같은 작업을 두 번 가져가지 않게 했다. 같은 사람이 좋아요를 50번 동시에 눌러도 1이 되는 것을 e2e 시험으로 확인했다. 전체 목록은 아래 7절에 있다.

```
apps/
  api/            백엔드 (NestJS + Prisma + PostgreSQL, Swagger)
  worker/         배경 제거 워커 (Python, ffmpeg + onnxruntime) + demo/composite.html(합성 촬영·색 맞추기)
  editor/         편집기 독립 데모(바닐라 JS). 리액트 앱은 packages/edl + src/preview.js를 가져다 씀
  render-worker/  편집 결과 서버 렌더(Node + ffmpeg) + 로컬 데모 서버
  web/            프론트엔드 (React 웹앱)                           ← 대근
packages/edl/     편집 내용(EDL) 스키마·타임라인 계산·ffmpeg 그래프 생성(미리보기와 렌더가 같이 씀)
assets/           편집기 기본 에셋(자체 제작 CC0 스티커·효과음·음악·LUT, OFL 글꼴) → assets/출처.md
tools/            에셋·LUT·Kaggle 노트북 생성 스크립트
render.yaml       Render 배포 설정(API + Postgres, 워커는 주석)
```

빠른 확인:

```bash
(cd packages/edl && npm test)                        # 편집기 코어 25개(ffmpeg 필요)
python -m unittest discover -s apps/worker/tests     # 워커 5개(numpy·opencv 필요)
node apps/render-worker/server.js                    # http://127.0.0.1:8787/apps/editor/
python -m movia_worker.cutout 춤.mp4 out/            # (apps/worker에서) 프레임 만들기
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

## 대기자 페이지 · 운영 지표 (11/26)

- `GET /`(= `/join`): 소개 + 대기자·가격 질문 페이지(영어, 외부 스크립트·추적 없음, `?src=` 유입 태그 저장). 데모 영상은 서버 합성 샘플(`apps/api/assets/landing/`, CC 시험 영상)
- `POST /api/v1/waitlist`: 이메일(소문자, 1명 1줄)·역할·Tushar 팔로우 여부·가격 답(free_only·inr_49·inr_99·inr_149·inr_299·usd_equivalent)·사용 빈도·나라·유입. 이름·전화·IP 저장 안 함
- `GET /api/v1/admin/waitlist/stats`(헤더 `X-Admin-Token` = `ADMIN_TOKEN`): 가격·역할·나라·유입별 수, 유료 의향 비율. 이메일은 내보내지 않음. 삭제 요청은 `DELETE /api/v1/admin/waitlist {email}`
- `GET /health`(DB 지연·버전·가동 시간), `GET /health/deep`(배경 제거·합성·렌더 대기열 수, 가장 오래 기다린 작업, 24시간 실패 수)
- 운영 문서: [docs/devops.md](docs/devops.md) (CI/CD, 마이그레이션 규칙, 모니터링·알림, 부하 시험 결과, 롤백, 백업, 장애 대응, 확장, 비용)

## 서버 합성 · Render Workflows (11/25)

촬영 화면에서는 브라우저가 가볍게 겹쳐 보여 주고, **게시용 영상은 서버가 합성**한다(`apps/worker/movia_worker/harmonize.py` + `scene.py`).

- 사용자 발·키를 찾아 크리에이터를 **같은 바닥선·비슷한 키로 사용자 옆 빈 쪽**에 세움(`side`: auto·left·right, `heightRatio`)
- 손떨림·패닝을 배경 특징점으로 추적해 크리에이터가 **배경과 함께 움직임**
- 사용자가 더 가까우면(발이 더 아래) **사용자가 크리에이터를 가림**
- 색·밝기 맞추기, 흐림·노이즈 맞추기, 라이트 랩, 발밑 그림자, 전체 색감(`look`: warm_film·cool_night·mono_soft·punch), **카메라 소리 유지**
- **사용자가 직접 배치**: 촬영 화면에서 끌어 놓은 위치·크기·반전(`placement {x, y, scale?, mirror?}`, 9:16 화면 0~1). 크기를 비우면 원근으로 자동(사용자 키·발 위치로 지평선 추정 → 뒤로 갈수록 작게). 직접 배치해도 카메라 따라가기·앞뒤 가림은 그대로

흐름: 업로드 `kind=CAMERA_RAW` → `POST /composites {frameId, camKey, placement?, side?, heightRatio?, look?, frameOffsetMs?}` → `GET /composites/:id`(progress 0~100) → DONE이면 `videoKey`로 `POST /posts`. 완료되면 알림 `COMPOSITE_DONE`.

처리 위치:
- **Render Workflows**(권장): API 환경변수 `RENDER_API_KEY`·`RENDER_WORKFLOW`가 있으면 작업이 생기는 즉시 `POST https://api.render.com/v1/task-runs`로 `make_frame`·`composite_post` run을 띄움(작업당 4 CPU·8GB, `apps/worker/workflows_main.py`)
- 없으면 상시 워커 `python -m movia_worker.run`이 `/internal/composites/claim`·`/internal/jobs/claim`으로 가져감

Workflows 만들기(대시보드): New → Workflow → 이 저장소 → Language Python 3 → Region은 API와 같게 →
Build `bash apps/worker/build_workflows.sh`(mediapipe가 덮어쓴 GUI용 OpenCV를 headless로 되돌림 — 안 하면 libGL 오류로 작업 등록이 비어 있음) →
Start `python apps/worker/workflows_main.py` → 환경변수 `API_URL`(API 주소), `WORKER_TOKEN`(API와 같은 값), `MOVIA_MODELS=./.movia_models` →
API 서비스에 `RENDER_WORKFLOW`(워크플로 이름) · `RENDER_API_KEY`(Account Settings → API Keys) 추가.

## 3. 화면별 API

- 저장소 키 규칙: `{종류}/{userId}/{파일}` (`post-video/…`, `edit-asset/…`, `thumbnail/…`). 편집기 EDL 자산은 `assets/…`(기본 에셋) 또는 내 `post-video/`·`edit-asset/` 키만. 서버 렌더 결과도 `post-video/{userId}/render-{id}.mp4`로 저장되고, `GET /renders/:id`의 `videoKey`를 그대로 `POST /posts`에 넣으면 게시물이 됨
- 토큰: 액세스 토큰 7일(`JWT_EXPIRES_IN`), 갱신 API 없음 → 401이면 다시 로그인

| 화면 | API |
|---|---|
| 로그인 | `POST /auth/google`, (데모) `POST /auth/guest` |
| 홈 탭 | `GET /feeds/home` (안 읽은 알림 수 + 추천 10 + 구독한 사람 최신 10), 더 보기 `GET /feeds/recommended`, `GET /feeds/following`, 알림 `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/read-all` |
| 탐색 탭 | `GET /creators`, `GET /creators/:handle`, 실시간 트렌드 `GET /feeds/trending-frames` → '챌린지 하기'는 프레임 id로 촬영 화면 |
| 가운데 촬영 버튼 | 프레임 고르기 `GET /frames`, `GET /search?type=frames&q=`, 프레임 상세 `GET /frames/:id` (alphaVideoUrl, layout, song, 로그인 시 savedByMe), 프레임 북마크 `POST/DELETE /frames/:id/save` |
| 촬영 후 올리기 | 서버 합성: 업로드(`CAMERA_RAW`) → `POST /composites` → `GET /composites/:id` → `POST /posts {videoKey}` · 브라우저 합성본 그대로: `POST /uploads/presign`(`POST_VIDEO`) → PUT → `POST /uploads/:id/complete` → `POST /posts` · 내려받기 `GET /posts/:id/download` |
| 챌린지 탭 | hot 보드 `GET /feeds/hot?period=24h|7d|30d`, hot 크리에이터 `GET /creators/hot` |
| 영상 보기 | `GET /posts/:id`, `POST /posts/:id/view`, 좋아요 `POST/DELETE /posts/:id/like`, 저장 `POST/DELETE /posts/:id/save`, 댓글 `GET/POST /posts/:id/comments`, `DELETE /comments/:id`, 신고 `POST /reports` |
| 마이페이지 | `GET /me` (팔로워·팔로잉·게시물 수, premium.comingSoon), `GET /me/posts`, `GET /me/saves`, 북마크한 프레임 `GET /me/frame-saves`, `PATCH /me`, `DELETE /me`(탈퇴) |
| 다른 사람 | 프레임·게시물의 `creator.userId`로 바로 팔로우. `GET /users/:id`, `GET /users/:id/posts`, 팔로우 `POST/DELETE /users/:id/follow`, `GET /users/:id/followers|following` |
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

`render.yaml` → Render Dashboard > New > Blueprint. API(starter) + Postgres(basic). `GOOGLE_CLIENT_ID`, `S3_*`, `PUBLIC_MEDIA_BASE_URL`은 대시보드에서 입력. 배포마다 시작 전에 `preDeployCommand`로 `prisma migrate deploy`(빌드는 `npm ci --include=dev`), 헬스체크 `/health`. 워커 서비스 블록은 주석으로 들어 있음(대회 기간에는 로컬에서 미리 처리). 도메인: Settings > Custom Domains에 `api.moviaapp.xyz`.

## 7. 동시성: 같은 요청이 한꺼번에 와도 맞게

실제 앱에서는 더블 탭, 네트워크 재시도, 워커 여러 대 때문에 같은 요청이 동시에 옵니다. 숫자와 상태가 틀어지지 않게 한 것:

| 상황 | 처리 | 확인한 테스트 |
|---|---|---|
| 좋아요·저장·팔로우를 여러 번 동시에 | 행은 `ON CONFLICT DO NOTHING`(createMany skipDuplicates), 숫자는 **실제로 넣은 경우만 같은 트랜잭션에서** `+1`. 409 없이 항상 200 | 같은 사람 50번 → 1, 20명 → 20, 좋아요·취소 80번 섞어도 숫자 = 실제 행 수 |
| 댓글 삭제 두 번 | `UPDATE … WHERE deletedAt IS NULL`로 이긴 요청만 `commentCount −1` | 10번 동시 삭제 → 1번만 감소 |
| 조회수 | DB에서 `viewCount = viewCount + 1` | 100번 동시 → 정확히 +100 |
| 숫자가 음수 | DB `CHECK (likeCount >= 0 …)` 제약으로 쓰기 자체를 막음 | — |
| 워커 여러 대가 작업 가져가기 | `SELECT … FOR UPDATE SKIP LOCKED` + **임대(leaseUntil, 기본 15분)**. 워커가 죽으면 임대가 끝난 뒤 다른 워커가 다시 가져가고, 3번 다 쓰면 FAILED | 작업 5개·워커 12대 → 서로 다른 5개, 임대 만료 → 재시도 → FAILED |
| 작업 완료를 두 번 보냄 | `RUNNING → DONE`을 이긴 요청만 프레임 READY·알림, 나머지는 `alreadyDone: true` | 동시 2번 → 알림 1개 |
| 업로드 complete 두 번 | 상태 기계 `CREATED/UPLOADING → (COMPLETING) → COMPLETED`, 저장소 합치기는 이긴 요청만 | 멀티파트 complete 5번 동시 → 저장소 호출 1번 |
| 게시물·댓글 POST 재시도 | `Idempotency-Key` 헤더(8~128자). 같은 키·같은 내용이면 처음 응답 그대로(`Idempotent-Replayed: true`), 다른 내용이면 422, 처리 중이면 409, 실패한 요청의 키는 다시 사용 가능. 24시간 보관 | 같은 키 5번 동시 → 게시물 1개 |
| 두 기기에서 같은 글 수정 | 응답의 `version`을 PATCH에 보내면, 그 사이 바뀐 경우 409 `VERSION_CONFLICT` | 같은 version 10번 동시 → 1번만 성공 |
| 목록을 넘기는 중 새 글 | 커서 페이지(마지막 id, 팔로워 목록은 시각+id 키셋) — 오프셋을 쓰지 않아 겹치거나 빠지지 않음 | 1쪽 본 뒤 새 글 4개 → 원래 23개 모두, 중복 0 |
| 너무 많은 요청 | 로그인 사용자는 **사용자 단위**, 손님은 IP 단위. 좋아요·저장·팔로우 60/분, 댓글 20/분, 게시물 10/분, 로그인 20/분 | 같은 사용자 4번째 429, 같은 IP의 다른 사용자는 통과 |
| 배포·재시작 | SIGTERM → 헬스체크 503(새 요청 안 받음) → `SHUTDOWN_DRAIN_MS`(기본 5초) 동안 진행 중 요청 마무리 → DB 연결 닫음. keep-alive 65초(프록시보다 길게) | 헬스체크 503 테스트, 실제 SIGTERM 로그 |
| DB 연결 수 | `DATABASE_URL`에 없으면 `connection_limit=DB_POOL_SIZE(기본 10)&pool_timeout=10` | 단위 테스트 |

## 8. 테스트

```bash
npm test            # 단위 + e2e + 커버리지(기준 미달이면 실패)
npm run test:unit   # DB 없이
npm run test:e2e    # Postgres 필요(TEST_DATABASE_URL, 기본 localhost:55432/movia_test)
```
- e2e는 실행마다 새 스키마(`e2e_<시각>`)를 만들어 마이그레이션하고 끝나면 지움 — 기존 데이터는 건드리지 않음
- 파일: `test/app.e2e-spec.ts`(화면 흐름), `test/concurrency.e2e-spec.ts`(동시성), `test/edge.e2e-spec.ts`(인증·입력·페이지·종료), `test/ratelimit.e2e-spec.ts`(요청 수 제한), `src/**/*.spec.ts`(단위)
- 결과(2026-11-20): **66개 통과**, 커버리지 줄 89.9% · 구문 87.6% · 함수 79.1% · 분기 69.7% (기준: 줄·구문 80%, 함수 70%, 분기 60%)

### 부하 테스트(k6)
```bash
# 서버는 요청 제한을 풀고: RATE_LIMIT_MULTIPLIER=1000 RATE_LIMIT_PER_MIN=1000000 npm start
docker run --rm -i --network host -e BASE=http://localhost:3000 grafana/k6 run - < k6/feeds.js
docker run --rm -i --network host -e BASE=http://localhost:3000 -e VUS=40 grafana/k6 run - < k6/like-burst.js
```
| 스크립트 | 내용 | 로컬 결과(4코어, 시드 데이터) |
|---|---|---|
| `k6/feeds.js` | 0→50명, 40초: hot·추천·영상 상세 | 6,162요청, 오류 0%, p95 9.2ms |
| `k6/like-burst.js` | 40명이 같은 영상에 15번씩 동시에 좋아요(600요청) | likeCount 정확히 +40, 오류 0%, p95 321ms |

## 9. 아직 안 한 것

- 영상 서버 변환(webm→mp4 720p)·썸네일 자동 생성은 워커 쪽에서 할 일
- 관리자 화면(신고 처리), 마일리지, 프리미엄 결제는 나중(프리미엄은 `GET /me`의 `premium.comingSoon`)
- 애플 로그인은 출시 때(Apple Developer 멤버십 필요)
