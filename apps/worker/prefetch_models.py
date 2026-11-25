"""빌드 때 모델을 미리 받아 둔다(run마다 받지 않게). MOVIA_MODELS 폴더에 저장."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from movia_worker import segment  # noqa: E402

for name in ("u2h",):
    segment.make(name)
try:
    segment.MediaPipeSeg().close()
except Exception as e:  # GL 라이브러리가 없는 환경이면 u2h로 대신함(scene.py)
    print("mediapipe 준비 실패(대신 u2h 사용):", e)
print("models ok:", os.environ.get("MOVIA_MODELS"))
