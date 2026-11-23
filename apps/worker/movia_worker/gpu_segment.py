"""GPU 분할기(Kaggle·Colab 노트북, 실제 서비스의 GPU 워커용). torch·transformers는 여기서만 불러온다.

- BiRefNetHF  : ZhengPeng7/BiRefNet-matting(MIT, Hugging Face). 배경 제거가 아니라 '매팅'(반투명 알파)으로 학습된 판
- VitMatteRefine: 트라이맵(확실한 사람/배경/모르는 띠) + 원본 → 알파. hustvl/vitmatte-small-composition-1k
  (모델 카드 Apache-2.0이지만 Adobe Composition-1k 데이터로 학습 → 상업 사용 전 데이터 약관 확인 필요)
"""
import cv2
import numpy as np

MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


class BiRefNetHF:
    def __init__(self, repo="ZhengPeng7/BiRefNet-matting", size=1024, device=None, half=True):
        import torch
        from transformers import AutoModelForImageSegmentation
        self.torch = torch
        self.dev = device or ("cuda" if torch.cuda.is_available() else "cpu")
        torch.set_float32_matmul_precision("high")
        m = AutoModelForImageSegmentation.from_pretrained(repo, trust_remote_code=True)
        self.half = half and self.dev == "cuda"
        self.m = (m.half() if self.half else m).eval().to(self.dev)
        self.size, self.name = size, repo.split("/")[-1].lower()

    def close(self):
        del self.m
        if self.dev == "cuda":
            self.torch.cuda.empty_cache()

    def __call__(self, bgr):
        h, w = bgr.shape[:2]
        x = cv2.resize(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB), (self.size, self.size), interpolation=cv2.INTER_AREA)
        x = ((x.astype(np.float32) / 255.0 - MEAN) / STD).transpose(2, 0, 1)[None]
        t = self.torch.from_numpy(x).to(self.dev)
        if self.half:
            t = t.half()
        with self.torch.no_grad():
            y = self.m(t)[-1].sigmoid().float().cpu().numpy()[0, 0]
        return cv2.resize(y, (w, h), interpolation=cv2.INTER_LINEAR)


def trimap(alpha, band=10):
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * band + 1, 2 * band + 1))
    fg = cv2.erode((alpha > 0.95).astype(np.uint8), k)
    maybe = cv2.dilate((alpha > 0.05).astype(np.uint8), k)
    t = np.full(alpha.shape, 128, np.uint8)
    t[maybe == 0] = 0
    t[fg == 1] = 255
    return t


class VitMatteRefine:
    """다른 분할기 결과를 트라이맵으로 바꿔 ViTMatte로 가장자리(머리카락·옷자락)를 다시 푼다."""

    def __init__(self, base, repo="hustvl/vitmatte-small-composition-1k", band=10, device=None):
        import torch
        from transformers import VitMatteForImageMatting, VitMatteImageProcessor
        self.torch, self.base, self.band = torch, base, band
        self.dev = device or ("cuda" if torch.cuda.is_available() else "cpu")
        self.proc = VitMatteImageProcessor.from_pretrained(repo)
        self.m = VitMatteForImageMatting.from_pretrained(repo).eval().to(self.dev)
        self.name = f"{getattr(base, 'name', 'base')}+vitmatte"

    def close(self):
        self.base.close()

    def __call__(self, bgr):
        from PIL import Image
        a = self.base(bgr)
        tri = trimap(a, self.band)
        h, w = a.shape
        inp = self.proc(images=Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)), trimaps=Image.fromarray(tri),
                        return_tensors="pt").to(self.dev)
        with self.torch.no_grad():
            y = self.m(**inp).alphas[0, 0].float().cpu().numpy()[:h, :w]
        y[tri == 0], y[tri == 255] = 0.0, 1.0
        return y
