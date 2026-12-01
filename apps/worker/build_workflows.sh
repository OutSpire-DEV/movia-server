#!/usr/bin/env bash
# Render Workflows 빌드(Build Command: bash apps/worker/build_workflows.sh)
set -euo pipefail
pip install -r apps/worker/requirements.txt -r apps/worker/requirements-workflows.txt
# mediapipe가 GUI용 opencv-contrib-python을 끌고 와 headless를 덮어씀 → Render 네이티브 런타임엔 libGL이 없어
# import cv2가 실패하고 작업 등록(Definitions)이 비게 됨. 둘 다 지우고 headless만 다시 설치.
pip uninstall -y opencv-contrib-python opencv-contrib-python-headless
pip install --no-deps "$(grep -E '^opencv-contrib-python-headless' apps/worker/requirements.txt)"
python -c "import cv2; print('cv2', cv2.__version__)"
# ffmpeg 정적 빌드를 빌드 때 받아 둠(run마다 받지 않게)
python -c "import static_ffmpeg; static_ffmpeg.add_paths()"
MOVIA_MODELS=./.movia_models python apps/worker/prefetch_models.py
