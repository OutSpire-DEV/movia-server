"""편집 프로젝트 서버 렌더(EDL → mp4). Render Workflows 작업 render_edit와 상시 워커(run.py)가 같이 쓴다.

API 약속(apps/api/src/edits, 헤더 X-Worker-Token):
  POST /internal/renders/claim 또는 /internal/renders/{id}/claim
       → {renderId, edl, assetUrls: {저장소 키: 서명 GET URL}, upload: {outputKey, url(서명 PUT)}}
  POST /internal/renders/{id}/progress {progress} · /complete {outputKey, durationMs} · /fail {reason}

렌더 자체는 미리보기와 같은 EDL 코어(packages/edl)를 쓰는 apps/render-worker/render.js(Node + ffmpeg)가 한다.
Node는 PATH에 없으면 pip 패키지 nodejs-wheel-binaries에 들어 있는 것을 쓴다(Render Workflows Python 런타임).
"""
import json
import os
import re
import shutil
import subprocess
import tempfile

from .run import api, download, progress_reporter, put

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
RENDER_JS = os.path.join(REPO, "apps", "render-worker", "render.js")


def node_bin():
    found = shutil.which("node")
    if found:
        return found
    try:
        import nodejs_wheel
        p = os.path.join(os.path.dirname(nodejs_wheel.__file__), "bin", "node")
        if os.path.exists(p):
            return p
    except ImportError:
        pass
    raise RuntimeError("node 실행 파일 없음(pip install nodejs-wheel-binaries)")


def fetch_assets(asset_urls, root):
    """저장소 키 구조 그대로 root 아래에 내려받는다(render.js는 root 아래 허용 폴더의 파일만 읽음)."""
    for key, url in (asset_urls or {}).items():
        dst = os.path.normpath(os.path.join(root, key))
        if not dst.startswith(root + os.sep):
            raise ValueError(f"잘못된 자산 키: {key}")
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        download(url, dst)
    # 기본 에셋(assets/…: 음악·효과음·스티커)은 저장소에 들어 있으므로 링크만 건다
    os.symlink(os.path.join(REPO, "assets"), os.path.join(root, "assets"))


def render_local(edl, root, out, on_progress=lambda p: None):
    """render.js 실행. 진행률(0~100)을 on_progress로 넘기고 마지막 줄 JSON(길이·크기)을 돌려준다."""
    edl_path = os.path.join(root, "edit.json")
    with open(edl_path, "w") as f:
        json.dump(edl, f)
    with tempfile.TemporaryFile(mode="w+") as err:
        p = subprocess.Popen([node_bin(), RENDER_JS, edl_path, out, "--root", root],
                             stdout=subprocess.PIPE, stderr=err, text=True)
        tail = ""
        for chunk in iter(lambda: p.stdout.read(64), ""):
            tail = (tail + chunk)[-4000:]
            pct = re.findall(r"(\d+)%", tail[-200:])
            if pct:
                on_progress(int(pct[-1]))
        p.stdout.close()
        if p.wait() != 0:
            err.seek(0)
            raise RuntimeError(f"렌더 실패: {err.read()[-800:]}")
    return json.loads(tail.strip().splitlines()[-1])


def handle_render(job):
    rid = job["renderId"]
    work = tempfile.mkdtemp(prefix="movia_render_")
    try:
        prog = progress_reporter(f"/internal/renders/{rid}/progress")
        prog(2)
        fetch_assets(job.get("assetUrls"), work)
        out = os.path.join(work, "out.mp4")
        info = render_local(job["edl"], work, out, lambda p: prog(5 + p * 0.9))
        up = job["upload"]
        put(up["url"], out, "video/mp4")
        return api(f"/internal/renders/{rid}/complete",
                   {"outputKey": up["outputKey"], "durationMs": int(float(info.get("duration", 0)) * 1000)})
    finally:
        shutil.rmtree(work, ignore_errors=True)
