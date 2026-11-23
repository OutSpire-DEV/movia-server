"""배경 제거 작업을 API에서 받아 처리하는 워커.

API 쪽 약속(백엔드 /internal 경로, 헤더 X-Worker-Token):
  POST {API_URL}/internal/jobs/claim            → 200 {jobId, frameId, sourceKey} / 204 일 없음
  POST {API_URL}/internal/jobs/{jobId}/complete  ← {alphaKey, webmKey, thumbKey, report}
  POST {API_URL}/internal/jobs/{jobId}/fail      ← {reason}

저장소는 S3 호환(Cloudflare R2 등). 환경변수:
  API_URL(예: https://api.moviaapp.xyz/api/v1, /api/v1이 없으면 자동으로 붙임), WORKER_TOKEN, S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_REGION(기본 auto)
  MOVIA_SEG_METHOD(기본 rembg-human), POLL_SECONDS(기본 5)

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


def s3_client():
    import boto3
    return boto3.client(
        "s3", endpoint_url=env("S3_ENDPOINT"), region_name=os.environ.get("S3_REGION", "auto"),
        aws_access_key_id=env("S3_ACCESS_KEY_ID"), aws_secret_access_key=env("S3_SECRET_ACCESS_KEY"))


def api_base():
    """API의 내부 경로는 /api/v1/internal/... 이다. API_URL에 /api/v1이 없으면 붙여 준다."""
    base = env("API_URL").rstrip("/")
    return base if base.endswith("/api/v1") else base + "/api/v1"


def api(path, body=None):
    import requests
    r = requests.post(api_base() + path, json=body or {},
                      headers={"X-Worker-Token": env("WORKER_TOKEN")}, timeout=30)
    if r.status_code == 204:
        return None
    r.raise_for_status()
    return r.json() if r.content else {}


def handle(job, s3, bucket, method):
    work = tempfile.mkdtemp(prefix="movia_job_")
    try:
        src = os.path.join(work, "source")
        s3.download_file(bucket, job["sourceKey"], src)
        out = os.path.join(work, "out")
        rep = cutout(src, out, method)
        base = f"frames/{job['frameId']}"
        files = {"alphaKey": ("alpha_stacked.mp4", "video/mp4"),
                 "webmKey": ("alpha.webm", "video/webm"),
                 "thumbKey": ("thumb.png", "image/png")}
        keys = {}
        for k, (name, ctype) in files.items():
            key = f"{base}/{name}"
            s3.upload_file(os.path.join(out, name), bucket, key,
                           ExtraArgs={"ContentType": ctype, "CacheControl": "public, max-age=31536000, immutable"})
            keys[k] = key
        api(f"/internal/jobs/{job['jobId']}/complete", {**keys, "report": rep})
    finally:
        shutil.rmtree(work, ignore_errors=True)


def loop():
    s3, bucket = s3_client(), env("S3_BUCKET")
    method = os.environ.get("MOVIA_SEG_METHOD", DEFAULT_METHOD)
    wait = float(os.environ.get("POLL_SECONDS", "5"))
    print(f"워커 시작: method={method}")
    while True:
        try:
            job = api("/internal/jobs/claim")
        except Exception as e:  # API가 잠깐 안 될 때
            print("claim 실패:", e)
            time.sleep(wait * 2)
            continue
        if not job:
            time.sleep(wait)
            continue
        print("작업:", job)
        try:
            handle(job, s3, bucket, method)
            print("완료:", job["jobId"])
        except Exception as e:
            traceback.print_exc()
            try:
                api(f"/internal/jobs/{job['jobId']}/fail", {"reason": str(e)[:500]})
            except Exception:
                pass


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
