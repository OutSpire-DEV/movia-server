"""배경 제거(프레임 만들기)와 서버 합성(카메라 원본 + 프레임) 작업을 API에서 받아 처리하는 워커.
같은 함수(handle, handle_composite)를 Render Workflows 작업(workflows_main.py)도 그대로 쓴다.

합성 작업: POST /internal/composites/claim(또는 /{id}/claim) → {jobId, camUrl, frameUrl, layout, options, upload:{outputKey, url}}
          → /{id}/progress {progress} → /{id}/complete {outputKey, durationMs, report} / fail {reason}

API 약속(apps/api/src/jobs, 헤더 X-Worker-Token). 응답은 {data: ...} 봉투:
  POST {API_URL}/internal/jobs/claim  → data = null(일 없음) 또는
      {jobId, frameId, sourceKey, sourceUrl(서명 GET), upload: {alphaKey, alphaUrl(서명 PUT), thumbKey, thumbUrl}}
  POST {API_URL}/internal/jobs/{jobId}/complete ← {alphaKey, thumbKey, durationMs}
  POST {API_URL}/internal/jobs/{jobId}/fail     ← {reason}
워커는 서명 URL만 쓰므로 저장소 키(R2 비밀 키)가 필요 없다.

환경변수: API_URL(예: https://api.moviaapp.xyz/api/v1, /api/v1이 없으면 자동으로 붙임), WORKER_TOKEN,
  MOVIA_SEG_METHOD(기본 u2h), POLL_SECONDS(기본 5)

실행:
  python -m movia_worker.run                         # API를 계속 확인
  python -m movia_worker.run --local in.mp4 out_dir  # API·저장소 없이 한 번만 처리
"""
import argparse
import json
import os
import shutil
import tempfile
import time
import traceback

from .cutout import DEFAULT_METHOD, run as cutout


def env(name, default=None):
    v = os.environ.get(name, default)
    if v is None:
        raise SystemExit(f"환경변수 {name}가 필요합니다")
    return v


def api_base():
    """API의 내부 경로는 /api/v1/internal/... 이다. API_URL에 /api/v1이 없으면 붙여 준다."""
    base = env("API_URL").rstrip("/")
    return base if base.endswith("/api/v1") else base + "/api/v1"


def api(path, body=None):
    import requests
    r = requests.post(api_base() + path, json=body or {},
                      headers={"X-Worker-Token": env("WORKER_TOKEN")}, timeout=30)
    if r.status_code == 204 or not r.content:
        return None
    r.raise_for_status()
    j = r.json()
    return j.get("data") if isinstance(j, dict) and "data" in j else j


def download(url, dst):
    import requests
    with requests.get(url, stream=True, timeout=60) as r:
        r.raise_for_status()
        with open(dst, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)


def put(url, path, ctype):
    import requests
    with open(path, "rb") as f:
        r = requests.put(url, data=f, headers={"Content-Type": ctype}, timeout=300)
    r.raise_for_status()


def handle(job, method, process=None):
    """작업 하나: 원본 받기 → 배경 제거 → 서명 URL로 올리기 → complete."""
    process = process or cutout
    work = tempfile.mkdtemp(prefix="movia_job_")
    try:
        src = os.path.join(work, "source")
        download(job["sourceUrl"], src)
        out = os.path.join(work, "out")
        try:
            api(f"/internal/jobs/{job['jobId']}/progress", {"progress": 10})
        except Exception:
            pass
        rep = process(src, out, method)
        try:
            api(f"/internal/jobs/{job['jobId']}/progress", {"progress": 90})
        except Exception:
            pass
        up = job["upload"]
        put(up["alphaUrl"], os.path.join(out, "alpha_stacked.mp4"), "video/mp4")
        import cv2
        thumb = cv2.imread(os.path.join(out, "thumb.png"), cv2.IMREAD_UNCHANGED)
        if thumb is not None and thumb.shape[2] == 4:  # API는 jpg 썸네일: 투명 부분은 흰색으로
            a = thumb[..., 3:4].astype("float32") / 255
            thumb = (thumb[..., :3] * a + 255 * (1 - a)).astype("uint8")
        jpg = os.path.join(out, "thumb.jpg")
        cv2.imwrite(jpg, thumb, [cv2.IMWRITE_JPEG_QUALITY, 88])
        put(up["thumbUrl"], jpg, "image/jpeg")
        dur = int(rep.get("frames", 0) / max(rep.get("fps", 30), 1) * 1000)
        return api(f"/internal/jobs/{job['jobId']}/complete",
                   {"alphaKey": up["alphaKey"], "thumbKey": up["thumbKey"], "durationMs": dur})
    finally:
        shutil.rmtree(work, ignore_errors=True)


LUT_DIR = os.environ.get("MOVIA_LUTS", os.path.join(os.path.dirname(__file__), "..", "..", "..", "assets", "luts"))


def progress_reporter(path, every=5):
    """진행률을 every% 단위로만 보냄(요청 수 줄이기). 보내기 실패는 무시."""
    last = [-every]

    def send(p):
        if p - last[0] >= every:
            last[0] = p
            try:
                api(path, {"progress": int(p)})
            except Exception:
                pass
    return send


def handle_composite(job):
    """합성 하나: 카메라 원본·프레임 받기 → 자연스러운 합성(harmonize, 장면 분석) → 서명 URL로 올리기 → complete."""
    from .harmonize import run as harmonize
    work = tempfile.mkdtemp(prefix="movia_comp_")
    jid = job["jobId"]
    try:
        cam, frame, out = (os.path.join(work, n) for n in ("cam", "frame.mp4", "out.mp4"))
        download(job["camUrl"], cam)
        download(job["frameUrl"], frame)
        o = job.get("options") or {}
        look = o.get("look")
        lut = os.path.join(LUT_DIR, f"{look}.cube") if look else None
        if lut and not os.path.exists(lut):
            lut = None
        prog = progress_reporter(f"/internal/composites/{jid}/progress")
        prog(5)
        rep = harmonize(cam, frame, out, lut=lut, scene=o.get("scene", True), layout=job.get("layout"),
                        height_ratio=float(o.get("heightRatio", 1.05)), side=o.get("side", "auto"),
                        frame_offset_ms=int(o.get("frameOffsetMs", 0)), placement=o.get("placement"), progress=prog,
                        watermark=os.environ.get("MOVIA_WATERMARK", "MOVIA") or None)
        prog(97)
        up = job["upload"]
        put(up["url"], out, "video/mp4")
        dur = int(rep.get("frames", 0) / 30 * 1000)
        return api(f"/internal/composites/{jid}/complete", {"outputKey": up["outputKey"], "durationMs": dur, "report": rep})
    finally:
        shutil.rmtree(work, ignore_errors=True)


PATHS = {"frame": "/internal/jobs", "composite": "/internal/composites", "render": "/internal/renders"}


def run_one(kind, job, method):
    """작업 하나 처리(kind: frame·composite·render). 실패하면 API에 fail(3번까지 다시 대기열)을 알리고 예외는 삼킴."""
    jid = job.get("jobId") or job.get("renderId")
    path = PATHS[kind]
    try:
        if kind == "frame":
            r = handle(job, method)
        elif kind == "composite":
            r = handle_composite(job)
        else:
            from .render_edit import handle_render
            r = handle_render(job)
        print("완료:", kind, jid)
        return {"ok": True, "result": r}
    except Exception as e:
        traceback.print_exc()
        try:
            api(f"{path}/{jid}/fail", {"reason": str(e)[:500]})
        except Exception:
            pass
        return {"ok": False, "error": str(e)[:500]}


def loop():
    method = os.environ.get("MOVIA_SEG_METHOD", DEFAULT_METHOD)
    wait = float(os.environ.get("POLL_SECONDS", "5"))
    print(f"워커 시작: method={method}")
    while True:
        try:
            job, kind = api("/internal/composites/claim"), "composite"  # 사용자가 기다리는 합성 먼저
            if not job:
                job, kind = api("/internal/renders/claim"), "render"  # 편집 렌더는 짧음
            if not job:
                job, kind = api("/internal/jobs/claim"), "frame"
        except Exception as e:  # API가 잠깐 안 될 때
            print("claim 실패:", e)
            time.sleep(wait * 2)
            continue
        if not job:
            time.sleep(wait)
            continue
        print("작업:", kind, job.get("jobId") or job.get("renderId"))
        run_one(kind, job, method)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--local", nargs=2, metavar=("INPUT", "OUT_DIR"))
    ap.add_argument("--method", default=os.environ.get("MOVIA_SEG_METHOD", DEFAULT_METHOD))
    a = ap.parse_args()
    if a.local:
        print(json.dumps(cutout(a.local[0], a.local[1], a.method), ensure_ascii=False))
    else:
        loop()


if __name__ == "__main__":
    main()
