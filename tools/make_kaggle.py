"""Kaggle(또는 Colab) GPU 노트북 만들기. 저장소가 비공개라 노트북이 git clone을 못 하므로,
워커 파이썬 파일을 노트북 셀(%%writefile)로 그대로 넣는다. 워커 코드를 고치면 이 스크립트를 다시 돌린다.
python3 tools/make_kaggle.py → apps/worker/kaggle/movia_gpu_matting.ipynb
"""
import json
import os

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SRC = os.path.join(ROOT, "apps", "worker", "movia_worker")
FILES = ["__init__.py", "media.py", "segment.py", "refine.py", "quality.py", "cutout.py", "gpu_segment.py", "compare_outputs.py"]


def md(text):
    return {"cell_type": "markdown", "metadata": {}, "source": text.strip("\n").splitlines(True)}


def code(text):
    return {"cell_type": "code", "metadata": {}, "execution_count": None, "outputs": [], "source": text.strip("\n").splitlines(True)}


cells = [md("""
# MOVIA 프레임 만들기: GPU 매팅 비교 (Kaggle)

**하는 일**: 춤 영상(기본은 CC BY 3.0 시험 영상)에서 사람을 오려 내 `alpha_stacked.mp4`를 만들고, 방법별 결과를 한 장으로 비교합니다.

1. 오른쪽 **Settings → Accelerator: GPU T4 x2(또는 P100)**, **Internet: On**
2. 내 영상을 쓰려면 **Add Input → Upload**로 mp4를 올리고 아래 `MY_VIDEO`에 경로를 적습니다(예: `/kaggle/input/tushar/clip.mp4`). 비워 두면 시험 영상을 받습니다.
3. **Run All**. 끝나면 오른쪽 Output의 `movia_out.zip`을 받아 `Contest/87-hack-the-audience/worker_preview/`에 풀어 주세요.

비교하는 방법(위에서부터):
- `u2h + 기존 다듬기`: 11/19 기준 방법(u2net_human_seg)
- `u2h + HQ`: CPU 기본(양방향 광류·모션 블러 가장자리·품질 점수·실패 프레임 재처리)
- `fusion + HQ`: u2net 몸 + MODNet 가장자리(반투명은 살지만 들고 있는 물건 색이 번질 수 있음)
- `BiRefNet-matting + HQ`: GPU 매팅 모델(MIT)
- `BiRefNet + ViTMatte + HQ`: 트라이맵으로 가장자리 다시 풀기(ViTMatte 학습 데이터 약관 확인 전까지 실제 서비스에는 안 씀)
"""),
         code("""
MY_VIDEO = ""          # 예: "/kaggle/input/tushar/clip.mp4"
MAX_SECONDS = 8        # 처리할 길이(초)
RUN_VITMATTE = True
"""),
         code("""
!nvidia-smi --query-gpu=name,memory.total --format=csv
!pip -q install onnxruntime kornia timm einops 2>/dev/null | tail -1
!ffmpeg -version | head -1
""")]
for f in FILES:
    body = open(os.path.join(SRC, f), encoding="utf-8").read()
    cells.append(code(f"%%writefile movia_worker/{f}\n" + body) if f != "__init__.py" else code("!mkdir -p movia_worker && touch movia_worker/__init__.py"))
cells += [code("""
import os, json, time, subprocess, urllib.request
os.environ["MOVIA_MODELS"] = "/kaggle/working/models"
src = MY_VIDEO
if not src:
    # 시험 영상: "Stanky Leg - Tutorial", El Martial, Wikimedia Commons, CC BY 3.0
    src = "/kaggle/working/test.webm"
    req = urllib.request.Request("https://upload.wikimedia.org/wikipedia/commons/9/9a/Stanky_Leg_-_Tutorial.webm",
                                 headers={"User-Agent": "movia-kaggle/0.1"})
    open(src, "wb").write(urllib.request.urlopen(req).read())
print(src, os.path.getsize(src))
"""),
          code("""
from movia_worker import cutout, segment, gpu_segment
results, timing = {}, {}
def go(label, seg, refine="hq"):
    t = time.time()
    rep = cutout.run(src, f"out_{label}", seg, MAX_SECONDS, refine=refine, fallback=None)
    timing[label] = {"sec_total": round(time.time() - t, 1), **{k: rep.get(k) for k in ("ms_per_frame_segment", "ms_per_frame_refine", "frames", "quality")}}
    results[label] = f"out_{label}/alpha_stacked.mp4"
    print(label, timing[label])

go("u2h_old", "u2h", refine="basic")
go("u2h_hq", "u2h")
go("fusion_hq", "fusion")
b = gpu_segment.BiRefNetHF("ZhengPeng7/BiRefNet-matting")
go("birefnet_hq", b)
if RUN_VITMATTE:
    go("birefnet_vitmatte_hq", gpu_segment.VitMatteRefine(gpu_segment.BiRefNetHF("ZhengPeng7/BiRefNet-matting")))
json.dump(timing, open("timing.json", "w"), indent=2, ensure_ascii=False)
"""),
          code("""
pairs = [f"{k}={v}" for k, v in results.items()]
!python -m movia_worker.compare_outputs compare_gpu.jpg {" ".join(pairs)} --frames 30,90,150
from IPython.display import Image, display
display(Image("compare_gpu.jpg"))
"""),
          code("""
!cd /kaggle/working && zip -qr movia_out.zip compare_gpu.jpg timing.json out_*/alpha_stacked.mp4 out_*/report.json out_*/quality_frames.json out_*/preview_*.png out_*/thumb.png
!ls -la /kaggle/working/movia_out.zip
!cat timing.json
""")]
nb = {"cells": cells, "metadata": {"kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
                                   "language_info": {"name": "python"}}, "nbformat": 4, "nbformat_minor": 5}
out = os.path.join(ROOT, "apps", "worker", "kaggle", "movia_gpu_matting.ipynb")
json.dump(nb, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print(out, len(cells), "cells")
