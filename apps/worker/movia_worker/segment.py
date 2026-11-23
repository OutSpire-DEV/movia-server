"""프레임 한 장 → 사람 마스크(0~1 float32). 방법을 바꿔 끼울 수 있게 같은 모양으로 만든다.

- mediapipe : MediaPipe Image Segmenter (selfie_multiclass_256x256, Apache-2.0). 빠름, 가장자리는 거칢
- rembg-human: rembg(MIT) + u2net_human_seg(U^2-Net, Apache-2.0). 사람 전용
- rembg-isnet: rembg + isnet-general-use(DIS, Apache-2.0)
- birefnet   : rembg + birefnet-portrait(BiRefNet, MIT). 가장자리 가장 좋지만 CPU에서 느림

11/22 추가(rembg 없이 onnxruntime만으로 돌림 → 설치가 가볍고 결과가 같음):
- u2h        : u2net_human_seg ONNX 직접 실행(rembg-human과 같은 모델, Apache-2.0)
- modnet     : MODNet 사람 매팅(Apache-2.0, ONNX 25MB). 머리카락·옷자락 반투명이 살아 있음.
               초상(상반신) 학습이라 전신 춤에서 발·바닥을 놓치는 일이 있어 단독으로는 안 씀
- fusion     : u2h로 몸 전체 모양, modnet으로 가장자리 디테일(트라이맵 띠 안에서만 섞음).
               11/23 비교: 반투명은 살지만 들고 있는 천 색이 머리·팔 가장자리에 번짐 → 선택 기능으로 둠
- u2h + HQ 다듬기가 11/23 기준 CPU 기본(가장자리 번짐 없음). 실패 프레임은 u2h-tta로 다시
- birefnet-lite: BiRefNet_lite ONNX(MIT, 1024px). CPU 약 수 초/프레임 → 비교용, 실제는 GPU
모델 파일 위치: 환경변수 MOVIA_MODELS(기본 ~/.movia_models), rembg는 U2NET_HOME.
"""
import os

import cv2
import numpy as np

MODELS = os.environ.get("MOVIA_MODELS", os.path.expanduser("~/.movia_models"))
MP_URL = ("https://storage.googleapis.com/mediapipe-models/image_segmenter/"
          "selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite")


class MediaPipeSeg:
    name = "mediapipe"

    def __init__(self):
        import mediapipe as mp
        from mediapipe.tasks import python as mpt
        from mediapipe.tasks.python import vision

        path = os.path.join(MODELS, "selfie_multiclass_256x256.tflite")
        if not os.path.exists(path):
            import urllib.request
            os.makedirs(MODELS, exist_ok=True)
            urllib.request.urlretrieve(MP_URL, path)
        opts = vision.ImageSegmenterOptions(
            base_options=mpt.BaseOptions(model_asset_path=path),
            running_mode=vision.RunningMode.VIDEO, output_confidence_masks=True)
        self.mp = mp
        self.seg = vision.ImageSegmenter.create_from_options(opts)
        self.t = 0

    def close(self):
        try:
            self.seg.close()
        except Exception:
            pass

    def __call__(self, bgr):
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        img = self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=rgb)
        self.t += 33
        res = self.seg.segment_for_video(img, self.t)
        # 0번이 배경 → 사람 = 1 - 배경 확률
        bg = res.confidence_masks[0].numpy_view().astype(np.float32)
        m = 1.0 - bg
        return cv2.resize(m, (bgr.shape[1], bgr.shape[0]), interpolation=cv2.INTER_LINEAR)


class RembgSeg:
    def __init__(self, model):
        from rembg import new_session
        self.name = model
        self.session = new_session(model)

    def close(self):
        pass

    def __call__(self, bgr):
        from PIL import Image
        from rembg import remove
        pil = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
        m = remove(pil, session=self.session, only_mask=True, post_process_mask=False)
        return np.asarray(m, np.float32) / 255.0


ONNX_URLS = {
    "u2net_human_seg.onnx": "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2net_human_seg.onnx",
    "modnet.onnx": "https://huggingface.co/Xenova/modnet/resolve/main/onnx/model.onnx",
    "birefnet_lite.onnx": "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/main/onnx/model.onnx",
}
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)


def _session(fname):
    import onnxruntime as ort
    path = os.path.join(MODELS, fname)
    if not os.path.exists(path):
        import urllib.request
        os.makedirs(MODELS, exist_ok=True)
        urllib.request.urlretrieve(ONNX_URLS[fname], path + ".part")
        os.replace(path + ".part", path)
    so = ort.SessionOptions()
    so.intra_op_num_threads = int(os.environ.get("MOVIA_THREADS", "0")) or os.cpu_count() or 1
    so.log_severity_level = 3
    return ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])


class U2Human:
    """u2net_human_seg를 rembg 없이 실행. 전처리·후처리는 rembg와 같게(320px, 최대값 나눔, ImageNet 정규화, 최소·최대 정규화)."""
    name = "u2h"

    def __init__(self):
        self.s = _session("u2net_human_seg.onnx")
        self.inp = self.s.get_inputs()[0].name

    def close(self):
        pass

    def __call__(self, bgr, flip=False):
        h, w = bgr.shape[:2]
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        if flip:
            rgb = rgb[:, ::-1]
        x = cv2.resize(rgb, (320, 320), interpolation=cv2.INTER_LANCZOS4).astype(np.float32)
        x = (x / max(float(x.max()), 1e-6) - MEAN) / STD
        y = self.s.run(None, {self.inp: x.transpose(2, 0, 1)[None]})[0][0, 0]
        y = (y - y.min()) / max(float(y.max() - y.min()), 1e-6)
        m = cv2.resize(y, (w, h), interpolation=cv2.INTER_LINEAR)
        return m[:, ::-1].copy() if flip else m


class U2HumanTTA(U2Human):
    """좌우 반전해 한 번 더 돌린 평균(실패 프레임 재처리용, 2배 느림)."""
    name = "u2h-tta"

    def __call__(self, bgr, flip=False):
        return 0.5 * (super().__call__(bgr) + super().__call__(bgr, flip=True))


class Modnet:
    """MODNet(사람 매팅). 짧은 변 512 기준, 32의 배수, [-1,1] 정규화. 출력이 곧 알파(0~1)."""
    name = "modnet"

    def __init__(self, ref=512):
        self.s = _session("modnet.onnx")
        self.inp = self.s.get_inputs()[0].name
        self.ref = ref

    def close(self):
        pass

    def __call__(self, bgr):
        h, w = bgr.shape[:2]
        k = self.ref / min(h, w)
        nh, nw = max(32, int(h * k) // 32 * 32), max(32, int(w * k) // 32 * 32)
        x = cv2.resize(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB), (nw, nh), interpolation=cv2.INTER_AREA)
        x = (x.astype(np.float32) / 127.5 - 1.0).transpose(2, 0, 1)[None]
        y = self.s.run(None, {self.inp: x})[0][0, 0]
        return cv2.resize(y, (w, h), interpolation=cv2.INTER_LINEAR)


class BiRefNetLite:
    """BiRefNet_lite ONNX(MIT). 입력 1024x1024 고정, 출력 로짓 → 시그모이드."""
    name = "birefnet-lite"

    def __init__(self):
        self.s = _session("birefnet_lite.onnx")
        self.inp = self.s.get_inputs()[0].name

    def close(self):
        pass

    def __call__(self, bgr):
        h, w = bgr.shape[:2]
        x = cv2.resize(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB), (1024, 1024), interpolation=cv2.INTER_AREA)
        x = ((x.astype(np.float32) / 255.0 - MEAN) / STD).transpose(2, 0, 1)[None]
        y = self.s.run(None, {self.inp: x})[0][0, 0]
        if y.min() < 0 or y.max() > 1:
            y = 1 / (1 + np.exp(-y))
        return cv2.resize(y, (w, h), interpolation=cv2.INTER_LINEAR)


class Fusion:
    """몸 모양은 u2h(전신·발이 안정적), 가장자리 반투명은 MODNet(머리카락·손가락·옷자락).

    1) u2h 마스크(좌우 뒤집어 한 번 더 돌린 평균 = TTA, tta=True일 때)로 '확실한 사람/배경'을 정함
    2) 그 경계 띠(트라이맵 미확정 영역) 안에서만 MODNet 알파를 받아들임
       단, MODNet이 띠 밖 먼 곳(바닥·벽)을 사람이라 해도 무시 → 초상 모델의 전신 약점 차단
    """
    name = "fusion"

    def __init__(self, tta=False, band=6):
        self.body, self.detail, self.tta, self.band = U2Human(), Modnet(), tta, band

    def close(self):
        pass

    def __call__(self, bgr):
        b = self.body(bgr)
        if self.tta:
            b = 0.5 * (b + self.body(bgr, flip=True))
        d = self.detail(bgr)
        return fuse(b, d, self.band)


def fuse(body, detail, band=6):
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * band + 1, 2 * band + 1))
    hard = (body > 0.5).astype(np.uint8)
    sure_fg = cv2.erode(hard, k)
    near = cv2.dilate(hard, k)
    unknown = (near > 0) & (sure_fg == 0)
    out = body.copy()
    # 띠 안: MODNet 쪽을 더 믿되(가는 머리카락), 두 모델이 크게 어긋나면 평균
    mix = np.where(np.abs(detail - body) > 0.6, 0.5 * (detail + body), 0.75 * detail + 0.25 * body)
    # u2h가 배경이라 한 곳을 MODNet이 '꽉 찬 사람'이라 하면 대개 영상 위 글자·소품이다(11/23 시험 영상의 자막).
    # 머리카락은 반투명이라 이 상한에 거의 걸리지 않는다
    mix = np.minimum(mix, body + 0.45)
    out[unknown] = mix[unknown]
    out[sure_fg > 0] = np.maximum(out[sure_fg > 0], 0.98)
    return np.clip(out, 0, 1).astype(np.float32)


def make(method):
    if method == "mediapipe":
        return MediaPipeSeg()
    if method == "rembg-human":
        return RembgSeg("u2net_human_seg")
    if method == "rembg-isnet":
        return RembgSeg("isnet-general-use")
    if method == "birefnet":
        return RembgSeg("birefnet-portrait")
    if method == "u2h":
        return U2Human()
    if method == "modnet":
        return Modnet()
    if method == "fusion":
        return Fusion()
    if method == "fusion-tta":
        return Fusion(tta=True)
    if method == "u2h-tta":
        return U2HumanTTA()
    if method == "birefnet-lite":
        return BiRefNetLite()
    raise ValueError(f"모르는 방법: {method}")
