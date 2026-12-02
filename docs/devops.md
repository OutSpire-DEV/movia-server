# MOVIA DevOps: deploy, monitor, roll back, maintain

Numbers marked **[measured]** come from runs in this repo. **[estimate]** and **[to verify]** are not measured yet.

## 1. Pipeline (CI → CD)

```
git push (main)
  └─ GitHub Actions  .github/workflows/ci.yml
       api:     typecheck · unit + e2e tests (real Postgres) · coverage
       edl:     editor core tests (ffmpeg)
       worker:  quality, API-contract and full composite-job tests (ffmpeg + mediapipe)
  └─ Render (autoDeploy: true, render.yaml Blueprint)
       build:      npm ci --include=dev && prisma generate && nest build
       preDeploy:  prisma migrate deploy      ← runs once per deploy, before traffic moves
       start:      node dist/main.js           ← healthCheckPath /health must return 200
```

- Render only switches traffic to a new instance after `/health` returns 200 (DB checked). A failed build, migration or health check leaves the previous version serving.
- The Render Workflows service (`apps/worker/workflows_main.py`) deploys from the same repo; tasks appear under the service's Definitions page.

### Migration rule (so rollbacks stay safe)
- Migrations must be **backward compatible with the previous app version**: add tables/columns/enum values, never rename or drop in the same deploy.
- Removing something takes two deploys: (1) stop using it in code, (2) drop it in a later migration.
- Every migration in `apps/api/prisma/migrations` so far is additive (tables, columns, enum values, indexes).

## 2. Monitoring

| Signal | Where | What to watch |
|---|---|---|
| `GET /health` | Render health check + external uptime monitor | 200 `{status, db, dbMs, version, uptimeSec}`; 503 while draining or when the DB is unreachable |
| `GET /health/deep` | dashboard / on-call check | per queue (`frames`, `composites`, `renders`): queued, running, failed, `oldestQueuedSec`, `failed24h`; memory; whether Workflows is enabled |
| Render metrics | service → Metrics | CPU, memory, HTTP response time and status codes |
| Render logs | service → Logs | request log lines, worker/workflow task logs |
| Render notifications | Workspace settings → Notifications (email/Slack) | deploy failed, service unhealthy |
| Workflows runs | workflow service → Runs | failed or long task runs (`make_frame`, `composite_post`) |

External uptime check (free option): an uptime service pinging `https://api.moviaapp.xyz/health` every 5 minutes with an email/Slack alert. It catches DNS or certificate problems that Render's own check cannot see.

### Scheduled production check (GitHub Actions)

`.github/workflows/uptime.yml` runs every 15 minutes (and on demand). Read-only: it never logs in or writes data. Each request has a 60 s timeout and 2 retries (Render cold starts).

| Check | Passes when |
|---|---|
| API `GET /health` | 200, `status` and `db` are `ok` (prints `version`, `dbMs`) |
| API `GET /health/deep` | `workflows` is `true`; every queue has `oldestQueuedSec` ≤ 900 and `failed24h` ≤ 5 |
| `GET /api/v1/frames?limit=5` | 200 and `data` is an array (empty is fine) |
| Web `https://movia-web.onrender.com` | 200 and the HTML contains `<title>MOVIA` |

- Results: a markdown table in the run's summary (Actions → uptime → run).
- Alerts: any failed check fails the job, and GitHub emails the repo owner (Settings → Notifications → Actions, "failed workflows"). Teammates can watch the repo to get the same emails.
- Manual run: Actions → uptime → "Run workflow", or `gh workflow run uptime.yml`.
- GitHub may delay scheduled runs by a few minutes and pauses them after 60 days without repo activity.

Alert thresholds we use:
- `/health` fails 2 checks in a row → page the owner.
- `composites.oldestQueuedSec > 600` → processing is stuck (Workflows key or worker down).
- `failed24h > 5` on any queue → read the task logs.

## 3. Resilience built into the code

- Job leases: workers and workflow runs take a job with `FOR UPDATE SKIP LOCKED` and a 15-minute lease. A crashed run's job returns to the queue; after 3 attempts it is marked FAILED.
- Idempotency: `Idempotency-Key` on posts and comments; workflow runs are triggered with an idempotency key per job; `/internal/.../claim` for a single job returns `null` if another run already took it.
- Rate limits per user (or per IP when logged out), stricter on login and the waitlist form.
- Graceful shutdown: `/health` turns 503 while draining; keep-alive timeout 65 s so the load balancer doesn't reuse closed sockets.
- DB guards: `CHECK` constraints keep counters non-negative and block self-follow.

## 4. Load tests

Run locally against `node dist/main.js` (2 vCPU Codespace, Postgres in Docker, seed data). k6 v0.54.0.

| Script | Load | Result |
|---|---|---|
| `k6/composite-poll.js` | 50 users browsing feeds + 30 users polling `/composites/:id` every 3 s + `/health/deep` 1/s, 45 s | **[measured]** 4,190 requests, 0 errors, p95 57.5 ms overall; composite status p95 81 ms; hot feed p95 59 ms; health/deep p95 51 ms |
| `k6/feeds.js` | ramp to 50 users | **[measured, 11/20]** p95 9.2 ms, 0% errors |
| `k6/like-burst.js` | 40 users × 15 likes on one post | **[measured, 11/20]** likeCount exactly +40 (no double counting) |

How to rerun: `BASE=... k6 run k6/feeds.js`; for the polling test first run `k6/prepare-composite.sh` to get `TOKEN` and `COMPOSITE_ID`.

## 5. Rollback

App code:
1. Render dashboard → `movia-api` → **Events** (or Deploys).
2. Pick the last good deploy → **Rollback**. Render rebuilds that commit and switches traffic after `/health` passes.
3. Because migrations are additive, the older code runs on the newer schema. No DB step needed.
4. Fix forward on `main`; autoDeploy picks it up.

Workflows: redeploy the previous commit of the workflow service the same way. Jobs that failed during the bad version are retried by the API (up to 3 attempts) or can be re-queued by setting `status = 'QUEUED'`.

Feature switch without a deploy: remove `RENDER_API_KEY` / `RENDER_WORKFLOW` from `movia-api` to stop triggering Workflows; jobs stay queued for a regular worker.

## 6. Backup and restore (Render Postgres)

- Paid Render Postgres instances keep automatic backups with point-in-time recovery for a retention window that depends on the plan **[to verify for basic-256mb]**.
- Restore: database → **Recovery** → choose a time → Render creates a new database → point `DATABASE_URL` of `movia-api` to it → redeploy.
- Before risky migrations: take a manual export (`pg_dump` with the external connection string) and keep it outside Render.
- Media files live in Cloudflare R2, separate from the database backups.

## 7. Incident checklist

1. Is `/health` failing? Check Render Events for a failed deploy → roll back.
2. Is the DB slow (`dbMs` high)? Check Render Postgres metrics; long queries in logs.
3. Are videos stuck? `/health/deep` → `composites.oldestQueuedSec`. Check the Workflows Runs page, `RENDER_API_KEY` validity, and the workflow service logs.
4. Uploads failing? R2 credentials, bucket CORS (must expose `ETag`), presign TTL.
5. Write a short note in the repo (date, cause, fix, follow-up).

## 8. Scaling plan

| Stage | Users | API | DB | Video processing |
|---|---|---|---|---|
| Hackathon / beta | up to ~1k | 1 × Starter | basic-256mb | Workflows `4c-8g`, one run per job |
| Launch | ~10k | 2+ instances (Standard), autoscale on CPU | larger instance + connection pooling | Workflows fan-out; GPU matting for creator frames (Kaggle/Modal tests first) |
| Growth | 100k+ | autoscale, CDN for media | read replica for feeds | precompute frames once per creator; cache composites by (frame, settings) |

The API is stateless (JWT, no sessions), so adding instances needs no code change. Feed queries use keyset cursors and indexes on `(status, publishedAt)` and `(userId, createdAt)`.

## 9. Cost

| Item | Plan | Monthly |
|---|---|---|
| API (`movia-api`) | Render Starter | ~$7 |
| Database (`movia-db`) | Render Postgres basic-256mb | ~$6 |
| Workflows | `4c-8g` at $1.00/hour, billed per second | depends on minutes used |
| Media | Cloudflare R2 (no egress fees) | small at beta scale **[to verify]** |

Per-video processing **[estimate]**: our server composite took 64 s for a 6.2 s clip on 2 vCPU **[measured]**. On 4 vCPU we expect roughly half of that, so a 60 s clip ≈ 5 minutes ≈ $0.08 on `4c-8g`. To be re-measured on Render.

## 10. Maintenance

- Weekly: Dependabot (`.github/dependabot.yml`) opens update PRs for npm (`apps/api`), pip (`apps/worker`) and GitHub Actions; minor + patch updates are grouped into one PR per ecosystem, at most 5 open PRs each. CI must stay green before merge (the web repo uses Renovate).
- Monthly: restore drill (recover the DB to a new instance and run `/health/deep` against it), review `failed24h` trends, rotate `WORKER_TOKEN`/`ADMIN_TOKEN` if shared.
- Secrets live only in Render environment variables; nothing secret is committed (`.env.example` holds placeholders).
- Waitlist privacy: only email + answers are stored. Deletion requests are handled with `DELETE /api/v1/admin/waitlist {email}` (admin token).
