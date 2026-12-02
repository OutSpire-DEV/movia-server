# MOVIA — Technical Documentation

**MOVIA** lets fans dance *next to* their favorite creator. A creator uploads a dance video once; we cut the creator out of it and turn it into a reusable **frame**. A fan picks a frame, records themselves on their phone, and the server composites the creator into the fan's own room — same floor line, matching light, following the camera — ready to post. It works like a photo-booth frame, but for video.

Built for creator partner **Tushar Shetty** (Hack the Audience 2026).

| | |
|---|---|
| Web app (PWA) | https://movia-web.onrender.com |
| API | https://movia-api-90jb.onrender.com — health: [`/health`](https://movia-api-90jb.onrender.com/health), queues: [`/health/deep`](https://movia-api-90jb.onrender.com/health/deep) |
| API reference | Swagger UI at `/api/docs` · OpenAPI file [`apps/api/openapi.json`](../apps/api/openapi.json) |
| Repositories | [`OutSpire-DEV/movia-server`](https://github.com/OutSpire-DEV/movia-server) (API, video workers, editor core) · [`OutSpire-DEV/movia-web`](https://github.com/OutSpire-DEV/movia-web) (React PWA) |
| Ops runbook | [`docs/devops.md`](devops.md) |

Contents: [1. Technologies](#1-technologies-used) · [2. Architecture](#2-core-system-architecture) · [3. Key flows](#3-key-flows) · [4. Scalability](#4-scalability) · [5. Operations](#5-operations-devops) · [6. Security & content](#6-security-privacy-and-content) · [7. Built during the hackathon](#7-built-during-the-hackathon) · [8. Limits & next steps](#8-known-limits-and-next-steps)

---

## 1. Technologies used

| Layer | Technology | Why |
|---|---|---|
| Frontend | React 19, TypeScript, Vite 8, Tailwind CSS v4, PWA (custom service worker) | Installable from the browser — no app store needed, which matters for a fast launch in India |
| In-browser media | `getUserMedia`, `MediaRecorder`, Canvas + WebGL, Web Audio, IndexedDB | Live preview of the creator over the camera, recording, and offline drafts that survive a reload |
| API | Node 24, NestJS 11, Prisma 6, class-validator, Helmet, Swagger/OpenAPI | Typed modules, request validation, generated API docs and client types |
| Database | PostgreSQL 16 (Render Postgres) | Transactions, `CHECK` constraints, and `FOR UPDATE SKIP LOCKED` job queues — no separate queue service needed |
| Object storage | Cloudflare R2 (S3 API), presigned PUT/GET, multipart uploads | Video bytes go straight from the browser to storage and never pass through the API; no egress fees |
| Video processing | Python 3, ffmpeg, onnxruntime (U²-Net human segmentation + MODNet matting), OpenCV, MediaPipe | CPU-only person cut-out and compositing, so we don't depend on GPUs |
| Job runtime | **Render Workflows** — tasks `make_frame` and `composite_post` (4 CPU / 8 GB per run), `render_edit` (2 CPU / 4 GB) | Each video job gets its own short-lived machine, started on demand and billed per second |
| Editor core | `packages/edl` (shared JS): edit-decision-list schema, timeline/keyframes, ffmpeg filter-graph builder | The browser preview and the server render read the same EDL, so they produce the same result |
| CI/CD | GitHub Actions (3 jobs on the server, lint/type/unit/e2e/PWA on the web) → Render auto-deploy | Every push to `main` is tested, then deployed with a migration step and a health-check gate |
| Testing | Jest (unit + e2e against real Postgres), Python `unittest`, Vitest, Playwright, k6 | Includes race-condition tests and load tests |

---

## 2. Core system architecture

### 2.1 Runtime / deployment view

Everything runs on Render, in the Singapore region (the closest region to India).

```mermaid
flowchart LR
  user(("Fan / Creator<br/>phone browser"))

  subgraph render["Render (Singapore)"]
    web["movia-web<br/>Static Site · PWA"]
    api["movia-api<br/>Web Service · NestJS"]
    db[("movia-db<br/>PostgreSQL 16")]
    wf["Render Workflows<br/>make_frame · composite_post · render_edit<br/>one run per job"]
  end

  r2[("Cloudflare R2<br/>videos · frames · avatars")]
  gh["GitHub Actions CI"]

  user -->|"loads app"| web
  user -->|"REST /api/v1 + JWT"| api
  user -->|"presigned PUT / GET<br/>(video bytes)"| r2
  api -->|"Prisma"| db
  api -->|"presign URLs"| r2
  api -->|"POST /v1/task-runs<br/>(one run per job)"| wf
  wf -->|"claim · progress · complete<br/>X-Worker-Token"| api
  wf -->|"signed GET source /<br/>PUT result"| r2
  gh -->|"tests pass → auto-deploy"| render
```

Design rules:

- **Video bytes never go through the API.** The API only issues presigned URLs and records state, so a single small instance can serve many uploads at once.
- **The API is stateless** (JWT, no server sessions). We can add instances without code changes.
- **Heavy work runs on Render Workflows.** When a frame, composite or editor-render job is created, the API starts a Workflows run for exactly that job (`POST /v1/task-runs` with an idempotency key). Each run claims its job through `/internal/.../claim` with a lease, so a crashed run is retried automatically. Without Workflows credentials, the same code runs as a long-lived worker (`python -m movia_worker.run`) — this is the fallback path.

### 2.2 Code map — server (generated with GitDiagram)

Generated by [GitDiagram](https://gitdiagram.com/outspire-dev/movia-server) from the repository on 2026-12-01. The interactive version (click any box to open its source file) is at **https://gitdiagram.com/outspire-dev/movia-server**.

```mermaid
flowchart TD

subgraph group_api["API and accounts"]
  node_api_app["API application<br/>[app.module.ts]"]
  node_auth["Authentication<br/>[auth.module.ts]"]
  node_uploads["Upload sessions<br/>[uploads.module.ts]"]
  node_storage["Object storage access<br/>[storage.service.ts]"]
  node_database[("PostgreSQL")]
end

subgraph group_frames["Frames and compositing"]
  node_frames_api["Frame lifecycle<br/>[frames.module.ts]"]
  node_jobs["Frame jobs<br/>[jobs.module.ts]"]
  node_composites["Composite requests"]
  node_songs["Frame music<br/>[songs.module.ts]"]
end

subgraph group_creation["Editing and rendering"]
  node_editor["Editing interface<br/>[app.js]"]
  node_preview["Browser preview<br/>[preview.js]"]
  node_edl_time["Timeline calculations<br/>[time.js]"]
  node_edl_keyframes["Keyframes and animation<br/>[kf.js]"]
  node_edl_ffmpeg["Render graph<br/>[ffmpeg.js]"]
  node_render["Server rendering<br/>[render.js]"]
  node_render_server["Render service<br/>[server.js]"]
end

subgraph group_social["Discovery and community"]
  node_creators["Creator profiles<br/>[creators.module.ts]"]
  node_posts["Posts and reactions<br/>[posts.module.ts]"]
  node_feeds["Feeds and trends<br/>[feeds.module.ts]"]
  node_users["Profiles and follows<br/>[users.module.ts]"]
  node_search["Search<br/>[search.module.ts]"]
  node_notifications["Notifications"]
end

subgraph group_media["Media processing"]
  node_cutout["Background cutout<br/>[cutout.py]"]
  node_worker_runtime["Worker runtime<br/>[run.py]"]
  node_harmonize["Video compositing<br/>[harmonize.py]"]
end

node_user(("User"))
node_creator(("Creator"))
node_object_store[("R2 or S3")]
node_camera["Camera footage"]

node_api_app -->|"registers"| node_auth
node_api_app -->|"registers"| node_uploads
node_api_app -->|"registers"| node_frames_api
node_api_app -->|"registers"| node_composites
node_api_app -->|"registers"| node_posts
node_api_app -->|"registers"| node_feeds
node_api_app -->|"registers"| node_creators
node_api_app -->|"registers"| node_users
node_api_app -->|"registers"| node_search
node_api_app -->|"registers"| node_songs
node_user -->|"signs in"| node_auth
node_creator -->|"submits source"| node_frames_api
node_frames_api -->|"queues work"| node_jobs
node_jobs -->|"claims work"| node_worker_runtime
node_worker_runtime -->|"runs cutout"| node_cutout
node_cutout -->|"uploads outputs"| node_storage
node_frames_api -->|"uses profile"| node_creators
node_user -->|"browses frames"| node_frames_api
node_user -->|"uploads camera"| node_uploads
node_uploads -->|"signs upload"| node_storage
node_storage -->|"reads and writes"| node_object_store
node_user -->|"requests composite"| node_composites
node_composites -->|"dispatches work"| node_worker_runtime
node_worker_runtime -->|"runs composite"| node_harmonize
node_composites -->|"uses camera upload"| node_uploads
node_user -->|"publishes video"| node_posts
node_posts -->|"checks uploaded media"| node_uploads
node_posts -->|"notifies users"| node_notifications
node_user -->|"views feed"| node_feeds
node_user -->|"searches frames"| node_search
node_user -->|"follows profiles"| node_users
node_users -->|"notifies follow"| node_notifications
node_creator -->|"manages music"| node_songs
node_user -->|"edits video"| node_editor
node_editor -->|"uses timeline"| node_edl_time
node_editor -->|"sets animation"| node_edl_keyframes
node_editor -->|"updates preview"| node_preview
node_preview -->|"calculates timing"| node_edl_time
node_preview -->|"evaluates motion"| node_edl_keyframes
node_render_server -->|"invokes render"| node_render
node_render -->|"builds render graph"| node_edl_ffmpeg
node_edl_ffmpeg -->|"uses timing"| node_edl_time
node_edl_ffmpeg -->|"uses keyframes"| node_edl_keyframes
node_posts -.->|"persists posts"| node_database
node_frames_api -.->|"persists frames"| node_database

classDef toneNeutral fill:#f8fafc,stroke:#334155,stroke-width:1.5px,color:#0f172a
classDef toneBlue fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
classDef toneAmber fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#78350f
classDef toneMint fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
classDef toneRose fill:#ffe4e6,stroke:#e11d48,stroke-width:1.5px,color:#881337
classDef toneIndigo fill:#e0e7ff,stroke:#4f46e5,stroke-width:1.5px,color:#312e81
classDef toneTeal fill:#ccfbf1,stroke:#0f766e,stroke-width:1.5px,color:#134e4a
class node_api_app,node_auth,node_uploads,node_storage,node_database,node_user toneBlue
class node_frames_api,node_jobs,node_composites,node_songs,node_object_store toneAmber
class node_editor,node_preview,node_edl_time,node_edl_keyframes,node_edl_ffmpeg,node_render,node_render_server toneMint
class node_creators,node_posts,node_feeds,node_users,node_search,node_notifications toneRose
class node_cutout,node_worker_runtime,node_harmonize,node_creator,node_camera toneIndigo
```

### 2.3 Code map — web app (generated with GitDiagram)

Interactive version: **https://gitdiagram.com/outspire-dev/movia-web**.

```mermaid
flowchart TD

subgraph group_app["App and account"]
  node_app_entry["App entry<br/>[App.tsx]"]
  node_login["Sign-in<br/>[Login.tsx]"]
  node_account["My page<br/>[MyPage.tsx]"]
  node_settings["Account settings<br/>[Settings.tsx]"]
end

subgraph group_community["Community and discovery"]
  node_server_app["Server app<br/>[ServerApp.tsx]"]
  node_browse["Browse<br/>[Browse.tsx]"]
  node_details["Challenge details<br/>[Details.tsx]"]
  node_studio["Creator studio<br/>[Studio.tsx]"]
  node_edits["Edit frames<br/>[Edits.tsx]"]
  node_library["Video library<br/>[LibraryPage.tsx]"]
  node_personal_videos["Personal videos<br/>[PersonalVideos.tsx]"]
end

subgraph group_capture["Video capture"]
  node_capture_flow["Capture flow<br/>[useCaptureFlow.ts]"]
  node_capture_ui["Capture screens"]
  node_camera["Camera and recording<br/>[useCameraStream.ts]"]
  node_reference_media["Reference media"]
  node_video_export["Video export<br/>[exportVideo.ts]"]
  node_draft_store[("Local drafts<br/>[drafts.ts]")]
end

subgraph group_platform["Data and platform"]
  node_api_client["API client<br/>[endpoints.ts]"]
  node_http["HTTP transport<br/>[http.ts]"]
  node_catalog_state["Catalog state"]
  node_catalog_queries["Catalog queries"]
  node_session[("Session storage<br/>[session.ts]")]
  node_pwa["PWA support<br/>[PwaProvider.tsx]"]
end

node_viewer(("Viewer"))
node_backend{{"Movia API"}}

node_viewer -->|"opens"| node_app_entry
node_app_entry -->|"reads session"| node_session
node_app_entry -->|"shows signed out"| node_login
node_app_entry -->|"shows signed in"| node_server_app
node_login -->|"sets session"| node_session
node_app_entry -->|"provides"| node_pwa
node_account -->|"renders"| node_personal_videos
node_account -->|"renders"| node_settings
node_server_app -.-> node_browse
node_server_app -.-> node_details
node_server_app -.-> node_studio
node_server_app -.-> node_edits
node_viewer -.->|"browses"| node_browse
node_details -.->|"starts capture"| node_capture_flow
node_library -.->|"shows videos"| node_viewer
node_personal_videos -->|"loads submissions"| node_catalog_queries
node_personal_videos -->|"loads drafts"| node_draft_store
node_capture_flow -->|"uses camera"| node_camera
node_capture_flow -->|"loads reference"| node_reference_media
node_capture_flow -.->|"exports video"| node_video_export
node_capture_flow -.->|"saves draft"| node_draft_store
node_capture_flow -.->|"provides capture state"| node_capture_ui
node_capture_flow -->|"invalidates submissions"| node_catalog_queries
node_catalog_queries -->|"reads resources"| node_catalog_state
node_catalog_state -->|"creates resources"| node_api_client
node_api_client -->|"uses transport"| node_http
node_http -.->|"sends requests"| node_backend
node_login -.->|"authenticates"| node_backend

classDef toneNeutral fill:#f8fafc,stroke:#334155,stroke-width:1.5px,color:#0f172a
classDef toneBlue fill:#dbeafe,stroke:#2563eb,stroke-width:1.5px,color:#172554
classDef toneAmber fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#78350f
classDef toneMint fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
classDef toneRose fill:#ffe4e6,stroke:#e11d48,stroke-width:1.5px,color:#881337
classDef toneIndigo fill:#e0e7ff,stroke:#4f46e5,stroke-width:1.5px,color:#312e81
classDef toneTeal fill:#ccfbf1,stroke:#0f766e,stroke-width:1.5px,color:#134e4a
class node_app_entry,node_login,node_account,node_settings,node_viewer toneBlue
class node_server_app,node_browse,node_details,node_studio,node_edits,node_library,node_personal_videos toneAmber
class node_capture_flow,node_capture_ui,node_camera,node_reference_media,node_video_export,node_draft_store,node_backend toneMint
class node_api_client,node_http,node_catalog_state,node_catalog_queries,node_session,node_pwa toneRose
```

### 2.4 Repository layout

```
movia-server/
  apps/api/            NestJS API: auth, frames, posts, feeds, uploads, composites, edits, waitlist, health
  apps/worker/         Python video workers: cut-out (cutout.py), compositing (harmonize.py, scene.py),
                       Render Workflows entry (workflows_main.py), fallback worker loop (run.py)
  apps/render-worker/  Node + ffmpeg renderer for editor projects
  apps/editor/         Stand-alone editor demo (vanilla JS)
  packages/edl/        Shared edit-decision-list core used by the browser preview and the server render
  render.yaml          Render Blueprint (API + Postgres)
movia-web/
  src/pages/server/    Signed-in screens (home, explore, details, studio, edits)
  src/features/capture Camera, recording, live overlay, drafts, submission
  src/services/        Typed API client, uploads, camera submission with resumable checkpoints
```

### 2.5 Data model (main tables)

`User` · `Creator` · `Frame` (stacked-alpha video + layout + song) · `Post` · `Like` / `Save` / `Comment` / `Follow` · `FrameSave` · `Notification` · `Report` · `UploadSession` · `ProcessingJob` (frame cut-out) · `CompositeJob` · `Edit` / `RenderJob` · `IdempotencyKey` · `WaitlistEntry`. Full schema: [`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma).

---

## 3. Key flows

### 3.1 Creator → frame

1. The creator uploads a source dance video (`FRAME_SOURCE`) straight to R2 with a presigned URL.
2. `POST /frames` creates the frame in the `PROCESSING` state plus a queued `ProcessingJob`, and the API starts a `make_frame` Workflows run.
3. The worker cuts the person out frame by frame. U²-Net human segmentation finds the body shape, MODNet matting refines the edges (hair, loose clothing), and temporal smoothing reduces flicker. The output is a **stacked-alpha MP4** — color on top, mask on the bottom — which any browser can play without special codecs.
4. The worker uploads the result, then calls `complete`. The frame becomes `READY`, the creator is notified, and they publish it.

### 3.2 Fan → composite → post (the core experience)

```mermaid
sequenceDiagram
  autonumber
  participant P as Phone (PWA)
  participant A as movia-api
  participant S as R2
  participant W as Workflows run (composite_post)

  P->>A: GET /frames/:id  (stacked-alpha URL, layout)
  Note over P: Live preview: the alpha is unpacked in the browser<br/>and the creator appears in a frame box over the camera<br/>(drag to move, corner handle to resize; portrait or landscape)
  P->>P: Record with MediaRecorder → IndexedDB draft
  P->>A: POST /uploads/presign {CAMERA_RAW}
  P->>S: PUT original video (multipart if > 100 MB)
  P->>A: POST /uploads/:id/complete
  P->>A: POST /composites {frameId, camKey, placement: frame box}
  A-->>W: start run (idempotent per job)
  W->>A: claim job (lease 15 min)
  W->>S: GET camera video + frame
  Note over W: find user's feet & height · track camera motion<br/>place creator in the frame box / on the same floor line · occlusion<br/>relight to the scene (light colour, brightness, saturation)<br/>blur / noise match · shadow · keep camera audio
  W->>S: PUT composite.mp4
  W->>A: complete → status DONE
  P->>A: GET /composites/:id (poll progress 0–100)
  P->>A: POST /posts {videoKey} + Idempotency-Key
```

Why we composite on the server: a phone preview shows a quick overlay, but the posted video needs things a browser cannot do reliably in real time on low-end Android phones — camera-motion tracking, depth ordering (the fan can stand in front of the creator), and color/light matching. Users get a fast preview, and the final video is high quality.

What makes the result look like one scene:

| Step | How |
|---|---|
| **Frame box** | On the capture screen the creator sits in a 9:16 box the fan can drag and resize. The box is sent with the composite request; the worker converts it to the creator's real feet position and body height (measured over the whole clip), so the result matches the preview. Without a box, the worker finds the fan's feet and height and places the creator beside them on the same floor line. |
| **Portrait or landscape** | Phones and tablets follow how they are held: the camera, preview and output switch between 720×1280 and 1280×720 (rotation metadata respected). Landscape keeps the free space beside the fan instead of cropping it away. |
| **Light matching** | The creator is relit to the fan's scene while keeping clothing colours: brightness and contrast follow the fan's own body (lit by the same light); the light colour is read from the most neutral quarter of pixels (walls, floors) and the creator's light colour is moved to it; saturation follows the scene (0.8–1.2×). The creator side is re-measured every frame, so stage lighting in the source clip is handled too. |
| **Camera motion** | Each frame is compared directly with a reference frame (not chained frame to frame), so small tracking errors cannot accumulate; the reference is renewed only when the background changes too much. A static camera stays put; real pans and hand shake are followed. |
| **Depth & finish** | The fan occludes the creator when closer to the camera; blur, grain, light wrap and a contact shadow match the camera footage. |

### 3.3 Social layer

Feeds (recommended, following, and a **challenge leaderboard** ranked by hot score = `(likes×2 + comments×3 + views×0.1) / (hours+2)^1.5`), trending frames, likes, saves, comments, follows, notifications, reports, search.

- **Creators manage their frames**: publish, and unpublish (`POST /frames/:id/unpublish`) to take a frame out of Explore without deleting fans' posts.
- **Creator's Pick**: the creator who made a frame can pick fan videos made with it (`POST /posts/:id/pick`). The fan is notified (`CREATOR_PICK`), and picks are listed on the frame (`GET /frames/:id/picks`). This answers the audience research finding that fans want the creator to respond to them.
- **Share loop**: free composites carry a small "MOVIA" watermark in the corner, so videos re-shared to Reels or Shorts point back to MOVIA. Watermark-free HD is planned as a premium benefit. All lists use keyset cursors, so items are never skipped or repeated while new posts arrive.

---

## 4. Scalability

| Concern | How it scales |
|---|---|
| API traffic | Stateless NestJS behind Render's load balancer; add instances or enable autoscaling. Load test (k6, 2 vCPU): 50 users browsing feeds + 30 users polling composites → **4,190 requests, 0 errors, p95 57.5 ms** |
| Uploads | Direct-to-R2 presigned and multipart uploads (8 MB parts, retried per part). The API only handles small JSON requests |
| Video processing | One Render Workflows run per job, so capacity grows with the queue rather than with a fixed worker pool. Jobs are isolated: one heavy video cannot slow down another |
| Database | Keyset pagination with indexes on `(status, publishedAt)` and `(userId, createdAt)`; connection pool size set per instance (`DB_POOL_SIZE`); counters updated atomically in SQL |
| Concurrency correctness | `ON CONFLICT DO NOTHING` for likes/saves/follows, `FOR UPDATE SKIP LOCKED` + leases for jobs, `Idempotency-Key` for posts/comments, optimistic `version` for edits. Tested: 40 users × 15 likes on one post → likeCount exactly +40 |
| Per-user limits | At most 2 composites or renders in progress per user; rate limits per user (per IP for guests) |

Growth plan (from [`devops.md` §8](devops.md#8-scaling-plan)):

| Stage | Users | API | DB | Video |
|---|---|---|---|---|
| Beta | ~1k | 1 × Starter | basic-256mb | Workflows 4c-8g, one run per job |
| Launch | ~10k | 2+ instances, CPU autoscale | larger instance + connection pooling | Workflows fan-out; GPU matting for creator frames |
| Growth | 100k+ | autoscale + CDN for media | read replica for feeds | cache composites by (frame, settings) |

**Unit cost of video processing** (Render Workflows is billed per second; `4c-8g` = $1.00/hour):

| Job | Who pays the cost | Compute (estimate) | Cost |
|---|---|---|---|
| Fan composite, 60 s clip | per fan video | ~5 min on 4c-8g (measured 64 s for a 6.2 s clip on 2 vCPU, so ~half that on 4 vCPU) | **≈ $0.09** |
| Creator frame, 60 s clip | once per creator video, reused by every fan | ~45 min on 4c-8g (measured ~1.4 s per frame on 4 cores) | ≈ $0.75 one-time |
| Editor render, 30 s project | per export | ~1 min on 2c-4g | ≈ $0.01 |

Free-tier limits are enforced on the server (at most 2 composites or renders in progress per user), so heavy users cannot run up costs. Premium pricing is being validated with the waitlist survey (₹49 / ₹99 / ₹149 / ₹299 per month options). For example, a ₹99 (~$1.15) member making 5 composites a month costs about $0.45 in processing.

---

## 5. Operations (DevOps)

How we keep the service running, mapped to the hackathon's five DevOps areas. Full runbook: [`docs/devops.md`](devops.md).

| Area | What we do |
|---|---|
| **Scaling** | Render managed platform (instances can be added or autoscaled), Workflows starts one run per job on demand, stateless API, direct-to-storage uploads |
| **CI/CD** | GitHub Actions on every push and PR. Server: typecheck, unit + e2e tests against real Postgres with a coverage gate (lines ≥ 80%; currently 85 tests, 91.8% line coverage), editor-core tests with real ffmpeg, worker tests that run a full composite on sample videos. Web: lint, format, typecheck, Vitest, Playwright (desktop + mobile, fake camera), PWA checks. Render deploys `main` automatically: build → `prisma migrate deploy` (`preDeployCommand`) → traffic switches only after `/health` returns 200 |
| **Monitoring** | `/health` (DB latency, version, uptime) used by Render's health check; `/health/deep` (per-queue counts, oldest waiting job, 24 h failures, whether Workflows is on, memory); Render metrics/logs; Workflows run history; a GitHub Actions check of production every 15 minutes (health, queues, public API, web app) that emails the owner on failure. Alerts: health fails twice in a row, a composite has waited more than 10 minutes, or more than 5 failures in 24 h |
| **Resilience** | Rate limits (likes 60/min, comments 20/min, posts 10/min, login 20/min); job leases with 3 retries; idempotent posts/comments and Workflows triggers; graceful shutdown (health returns 503 while finishing in-flight requests); DB `CHECK` constraints; k6 load tests; **rollback** = Render "Rollback" to the last good deploy, which is safe because every migration only adds things (never renames or drops) |
| **Maintenance** | Weekly Dependabot PRs for npm, pip and GitHub Actions (web repo: Renovate; CI must pass before merge); Render Postgres backups + point-in-time recovery, plus a manual `pg_dump` before risky migrations; monthly restore drill; secrets only in Render environment variables; token rotation; incident checklist and short post-mortem notes in the repo |

---

## 6. Security, privacy and content

- **Auth:** Google Sign-In (ID token verified on the server) or guest accounts; a guest can later be linked to a Google account without losing data. Tokens are JWTs with a 7-day expiry.
- **Input:** global validation pipe that rejects unknown fields; Helmet security headers; CORS limited to the web app's origins; file type and size limits are enforced for each upload kind when a URL is presigned, and the server confirms the object really exists in storage before an upload is marked complete.
- **Storage access:** short-lived presigned URLs (15 min); storage keys are scoped per user (`{kind}/{userId}/{file}`), and the server checks ownership before using a key.
- **Workers** authenticate with a separate `X-Worker-Token` and only receive signed URLs for one job — they never get storage credentials.
- **Privacy:** new recordings are private by default; uploading requires explicit consent for each video; account deletion (`DELETE /me`); the waitlist stores only email + answers (no name, phone or IP), and email addresses are never exported from the stats endpoint.
- **Content rights:** our own editor assets are CC0/OFL ([`assets/출처.md`](../assets/출처.md)); landing sample videos are CC BY / CC BY-SA, with attribution shown. Moderation: users can report posts (`POST /reports`).

---

## 7. Built during the hackathon

The whole product was built during Hack the Audience (Nov 5 – Dec 5, 2026). The first commits are on **2026-11-12** (`movia-server`) and **2026-11-20** (`movia-web`), and the full history is in git.

| Dates | Work |
|---|---|
| Nov 12–20 | API: auth, frames, posts, feeds, social graph, uploads, Swagger; concurrency hardening and tests |
| Nov 19–23 | Creator cut-out worker (segmentation + matting + refinement), WebGL compositing demo, editor core (EDL) and render worker, first React prototype and CI |
| Nov 23–26 | Server compositing ("as if they were in the same room"), Render Workflows integration, drag-to-place with perspective sizing, waitlist + pricing survey, DevOps docs and load tests |
| Nov 27–30 | Web app connected end-to-end to the API (mock data removed), resumable camera submission, Cloudflare-aware rate limits, Render deploy |
| Dec 1 | Render Workflows live in production (first frame processed end-to-end: upload → R2 → `make_frame` run → READY); editor renders moved onto Workflows (`render_edit`); technical documentation and English README |
| Dec 2 | First production composites reviewed frame by frame and fixed: placement fallback, full-body detection, drift-free camera tracking; scene light matching; landscape output; frame box on the capture screen (drag/resize) sent to the server; Creator's Pick, challenge leaderboard, premium pricing card; frame unpublish |

---

## 8. Known limits and next steps

- Camera videos recorded as WebM (Android Chrome) are posted as-is in SOLO mode; OVERLAY posts are always re-encoded to MP4 by the composite job. Next step: transcode SOLO posts to MP4 as well, for the widest playback support.
- Cut-out runs on CPU (about 1–2 s per frame for the high-quality path). Creator frames are processed once and reused, so this cost does not grow with the number of fans. A GPU path (BiRefNet / ViTMatte) is already written for when we scale.
- No admin moderation screen yet (reports are stored). Payments and premium are planned (`premium.comingSoon` in `GET /me`).
- Retention policy for raw camera uploads needs to be finalized before a public launch.
- If the fan's feet are hidden behind a foreground object (tall grass, a table), the floor line can be misread; the frame box placement avoids this, and automatic placement could fall back to it.
- Creator source videos work best on a plain background: props that look like part of the body (same colours, touching the dancer) can be cut out with the dancer.
