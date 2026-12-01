"""Render Workflows 진입점(https://render.com/docs/workflows).

작업 세 개:
- make_frame(job_id):     크리에이터 춤 원본 → 배경 제거 → 프레임(alpha_stacked.mp4)   [plan 4c-8g, 최대 3시간]
- composite_post(job_id): 팬 카메라 원본 + 프레임 → 자연스러운 합성 영상(게시용)      [plan 4c-8g, 최대 1시간]
- render_edit(job_id):    편집 프로젝트(EDL) → mp4(Node render.js + ffmpeg)           [plan 2c-4g, 최대 1시간]

API가 작업을 만들면 POST https://api.render.com/v1/task-runs {task: "<workflow>/<작업>", input: [job_id]}로 run을 띄우고,
run은 /internal/.../{job_id}/claim으로 그 작업만 가져가 처리한 뒤 complete/fail을 알린다.
실패는 API가 3번까지 다시 대기열에 넣고 새 run을 띄우므로 Render 쪽 재시도는 0번(같은 작업을 두 번 하지 않게).

시작: python apps/worker/workflows_main.py   (환경변수 API_URL, WORKER_TOKEN, MOVIA_MODELS)
로컬: render workflows dev -- python apps/worker/workflows_main.py
"""
import os
import shutil
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from render import Retry, TaskContext, Workflows  # noqa: E402

if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
    # 네이티브 런타임에 ffmpeg가 없으면 정적 빌드(ffmpeg·ffprobe)를 받아 PATH에 붙임
    import static_ffmpeg
    static_ffmpeg.add_paths()

from movia_worker.cutout import DEFAULT_METHOD  # noqa: E402
from movia_worker.run import api, run_one  # noqa: E402

app = Workflows(default_retry=Retry(max_retries=0, wait_duration_ms=1000))
METHOD = os.environ.get("MOVIA_SEG_METHOD", DEFAULT_METHOD)


@app.task(plan="4c-8g", timeout_seconds=3 * 3600)
def make_frame(ctx: TaskContext, job_id: str) -> dict:
    job = api(f"/internal/jobs/{job_id}/claim")
    if not job:  # 다른 run이 이미 가져갔거나 끝남
        return {"skipped": True, "jobId": job_id}
    return {"jobId": job_id, **run_one("frame", job, METHOD)}


@app.task(plan="4c-8g", timeout_seconds=3600)
def composite_post(ctx: TaskContext, job_id: str) -> dict:
    job = api(f"/internal/composites/{job_id}/claim")
    if not job:
        return {"skipped": True, "jobId": job_id}
    r = run_one("composite", job, METHOD)
    # 결과 보고는 API에 남겼으므로 run 반환값은 작게(4MB 제한)
    return {"jobId": job_id, "ok": r["ok"], **({"error": r["error"]} if not r["ok"] else {})}


@app.task(plan="2c-4g", timeout_seconds=3600)
def render_edit(ctx: TaskContext, job_id: str) -> dict:
    job = api(f"/internal/renders/{job_id}/claim")
    if not job:
        return {"skipped": True, "jobId": job_id}
    r = run_one("render", job, METHOD)
    return {"jobId": job_id, "ok": r["ok"], **({"error": r["error"]} if not r["ok"] else {})}


if __name__ == "__main__":
    app.start()
