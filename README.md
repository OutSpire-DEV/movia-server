# MOVIA — dance *with* your favorite creator

**MOVIA** turns a creator's dance video into a reusable **frame**: the creator, cut out of the background. A fan picks a frame and records themselves on their phone. The server then composites the creator into the fan's own room — standing on the same floor, matching the light, and following the camera as it moves — and the fan posts the result. It works like a photo-booth frame, but for dance video.

Built for **Hack the Audience 2026**, for creator partner **Tushar Shetty**.

<p align="center">
  <img src="docs/media/hero.gif" width="640" alt="The same creator composited into four fans' videos: a sunlit studio, a city rooftop, a hazy old hall and a roadside on a cloudy day. Each time the creator stands on the fan's floor and takes on the scene's light.">
  <br><sub>One creator frame, four fans' own videos — the server places the creator on the fan's floor and relights them to each scene. Real production output. Stand-in dancers: Mixkit stock footage (free license).</sub>
</p>

| | |
|---|---|
| **Live app (PWA)** | https://movia-web.onrender.com — open on a phone, tap *Continue as guest* |
| **API** | https://movia-api-90jb.onrender.com · Swagger: [`/api/docs`](https://movia-api-90jb.onrender.com/api/docs) · health: [`/health`](https://movia-api-90jb.onrender.com/health), [`/health/deep`](https://movia-api-90jb.onrender.com/health/deep) |
| **Frontend repo** | https://github.com/OutSpire-DEV/movia-web |
| **Technical documentation** | [docs/TECHNICAL.md](docs/TECHNICAL.md) — stack, architecture diagrams (GitDiagram), scalability, operations |
| **Ops runbook** | [docs/devops.md](docs/devops.md) — CI/CD, monitoring, rollback, backups, incident response |
| 한국어 README | [README.ko.md](README.ko.md) |

## Try it in 60 seconds

1. On a phone, open **https://movia-web.onrender.com** and tap **Continue as guest** (no install, no sign-up).
2. Open **Challenges** to see the leaderboard, then any video marked **★ Creator's Pick** — these are real composites made by the production server.
3. Tap **Record**, pick **Office Groove**, allow the camera, and drag or resize the creator's frame box. Record a few seconds and submit: the server places the creator in your scene and relights them (about 3–5 minutes for a 20-second clip). Holding the phone sideways records in landscape.

Swagger for the API: https://movia-api-90jb.onrender.com/api/docs · live status: https://movia-api-90jb.onrender.com/health/deep

## What's in this repository

```
apps/api/            NestJS + Prisma + PostgreSQL REST API (auth, frames, posts, feeds, uploads, composites, edits, waitlist)
apps/worker/         Python video workers: creator cut-out, server compositing, editor render
                     workflows_main.py = Render Workflows entry (tasks: make_frame, composite_post, render_edit)
apps/render-worker/  Node + ffmpeg renderer for editor projects (used by the render_edit task)
packages/edl/        Shared edit-decision-list core (browser preview and server render use the same code)
apps/editor/         Stand-alone editor demo (vanilla JS)
assets/              Our own CC0 stickers, sound effects, music, LUTs and OFL fonts (see assets/출처.md)
render.yaml          Render Blueprint (API + Postgres)
```

## Run it locally

### Requirements
- Node.js 24, npm
- Docker (for PostgreSQL), or any PostgreSQL 16
- Python 3.11–3.13 and ffmpeg — only if you want to run the video workers
- An S3-compatible bucket (Cloudflare R2, AWS S3 or MinIO) — only for uploading videos. The API, feeds and social features work without one.

### 1. Database
```bash
docker run -d --name movia-pg -e POSTGRES_PASSWORD=movia -e POSTGRES_DB=movia -p 55432:5432 postgres:16-alpine
```

### 2. API
```bash
cd apps/api
cp .env.example .env      # DATABASE_URL and JWT_SECRET are enough to start; add S3_* for uploads
npm install
npx prisma migrate dev    # create tables
npm run seed              # demo data: 3 creators, 3 frames, 6 posts
npm run start:dev         # http://localhost:3000
```
Then open http://localhost:3000/api/docs (Swagger), or call `POST /api/v1/auth/guest {"nickname":"me"}` to get a token.

For local uploads without a cloud account, you can run MinIO:
```bash
docker run -d --name movia-minio -p 9000:9000 -e MINIO_ROOT_USER=movia -e MINIO_ROOT_PASSWORD=movia-secret minio/minio server /data
# .env: S3_ENDPOINT=http://localhost:9000 S3_FORCE_PATH_STYLE=true S3_ACCESS_KEY_ID=movia S3_SECRET_ACCESS_KEY=movia-secret
#       (create the bucket "movia-media" in the MinIO console first)
```

### 3. Web app
```bash
git clone https://github.com/OutSpire-DEV/movia-web && cd movia-web
cp .env.example .env.local   # set VITE_API_BASE_URL=http://localhost:3000/api/v1
pnpm install && pnpm dev     # http://localhost:5173 (already allowed by the API's CORS_ORIGINS)
```

### 4. Video worker (optional)
```bash
pip install -r apps/worker/requirements.txt
cd apps/worker
API_URL=http://localhost:3000 WORKER_TOKEN=<same as the API .env> python -m movia_worker.run
```
The worker polls the API for queued jobs (creator cut-out, composites, editor renders). To try only the cut-out on a file, without the API or storage:
```bash
python -m movia_worker.run --local dance.mp4 out/
```
In production these jobs run on **Render Workflows** instead (see below).

### Configuration (`apps/api/.env`)

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `JWT_SECRET` | yes | Signs access tokens (7-day expiry) |
| `CORS_ORIGINS` | for the web app | Comma-separated frontend origins |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `PUBLIC_MEDIA_BASE_URL` | for uploads | Object storage (R2/S3/MinIO) |
| `GOOGLE_CLIENT_ID` | for Google sign-in | Same web client ID as the frontend |
| `WORKER_TOKEN` | for workers | Shared secret for `/internal/*` worker endpoints |
| `RENDER_API_KEY`, `RENDER_WORKFLOW` | production | Start a Render Workflows run for each video job |
| `ADMIN_TOKEN` | optional | Waitlist statistics (`X-Admin-Token`) |
| `ALLOW_GUEST`, `AUTO_APPROVE_CREATORS` | optional | Demo switches (default `true`) |

## Tests

```bash
cd apps/api && npm test                              # unit + e2e against real Postgres, with coverage gate
cd packages/edl && npm test                          # editor core (needs ffmpeg)
python -m unittest discover -s apps/worker/tests     # workers (needs ffmpeg; render test also needs node)
```
The e2e tests need a test database: `docker exec movia-pg psql -U postgres -c "CREATE DATABASE movia_test"`. Each run creates and drops its own schema. GitHub Actions runs all three suites on every push ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

## Deploy (Render)

1. **API + database**: Render Dashboard → New → Blueprint → this repository ([render.yaml](render.yaml)). Fill in `S3_*`, `PUBLIC_MEDIA_BASE_URL` and `GOOGLE_CLIENT_ID`. Every deploy runs `prisma migrate deploy` before traffic moves, and traffic switches only after `/health` returns 200.
2. **Video processing — Render Workflows**: New → Workflow → this repository, Python 3, same region as the API.
   - Build: `bash apps/worker/build_workflows.sh`
   - Start: `python apps/worker/workflows_main.py`
   - Environment: `API_URL` (the API URL), `WORKER_TOKEN` (same value as the API), `MOVIA_MODELS=./.movia_models`
3. On the API service, set `RENDER_WORKFLOW` (the workflow slug) and `RENDER_API_KEY` (Account Settings → API Keys). `/health/deep` then reports `"workflows": true`.
4. **Bucket CORS**: allow `GET`/`PUT`/`HEAD` from the web origin and expose the `ETag` header (needed for multipart uploads).
5. **Web app**: deploy `movia-web` as a Render Static Site with `VITE_API_BASE_URL` and `VITE_GOOGLE_CLIENT_ID`.

## API conventions (short)

- Base path `/api/v1`, `Authorization: Bearer <accessToken>`.
- Success `{ "data": ..., "meta": { "nextCursor": ... } }`, error `{ "error": { "code", "message" } }`.
- Video bytes go directly to storage with presigned URLs: `POST /uploads/presign` → `PUT` → `POST /uploads/:id/complete` (multipart above 100 MB).
- Fan flow: upload camera video (`CAMERA_RAW`) → `POST /composites` → poll `GET /composites/:id` → `POST /posts {videoKey}`.

The full reference is in Swagger and [apps/api/openapi.json](apps/api/openapi.json). The Korean README has screen-by-screen API notes.

## License

[MIT](LICENSE). Bundled assets keep their own licenses (CC0 / OFL / CC BY), listed in [assets/출처.md](assets/출처.md).
