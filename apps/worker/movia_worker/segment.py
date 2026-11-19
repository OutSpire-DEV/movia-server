"""프레임 한 장 → 사람 마스크(0~1 float32). 방법을 바꿔 끼울 수 있게 같은 모양으로 만든다.

- mediapipe : MediaPipe Image Segmenter (selfie_multiclass_256x256, Apache-2.0). 빠름, 가장자리는 거칢
- rembg-human: rembg(MIT) + u2net_human_seg(U^2-Net, Apache-2.0). 사람 전용
- rembg-isnet: rembg + isnet-general-use(DIS, Apache-2.0)
- birefnet   : rembg + birefnet-portrait(BiRefNet, MIT). 가장자리 가장 좋지만 CPU에서 느림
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


def make(method):
    if method == "mediapipe":
        return MediaPipeSeg()
    if method == "rembg-human":
        return RembgSeg("u2net_human_seg")
    if method == "rembg-isnet":
        return RembgSeg("isnet-general-use")
    if method == "birefnet":
        return RembgSeg("birefnet-portrait")
    raise ValueError(f"모르는 방법: {method}")
