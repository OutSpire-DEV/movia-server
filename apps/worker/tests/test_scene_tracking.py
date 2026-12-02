"""카메라 추적: 고정 카메라에서는 잡음이 쌓여 크리에이터가 끌려가지 않고, 실제 패닝은 따라간다."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import cv2  # noqa: E402
import numpy as np  # noqa: E402
from movia_worker.scene import AH, AW, SceneAnalyzer  # noqa: E402


def analyzer():
    a = SceneAnalyzer.__new__(SceneAnalyzer)
    a.__dict__.update(seg=lambda img: np.zeros(img.shape[:2], np.float32), stride=1, last=None, keep=False,
                      masks=[], boxes=[], abs=[], ref=None, ref_pts=None, ref_abs=(1.0, 0.0, 0.0),
                      prev=None, prev_mask=None, prev_abs=(1.0, 0.0, 0.0))
    return a


def texture(seed=1):
    rng = np.random.default_rng(seed)
    t = cv2.GaussianBlur(rng.integers(0, 255, (AH + 200, AW + 200)).astype(np.uint8), (0, 0), 2)
    return cv2.cvtColor(t, cv2.COLOR_GRAY2BGR)


class Tracking(unittest.TestCase):
    def test_static_camera_does_not_drift(self):
        a, t, rng = analyzer(), texture(), np.random.default_rng(2)
        for _ in range(150):
            jitter = np.float32([[1, 0, 100 + rng.normal(0, 0.15)], [0, 1, 100 + rng.normal(0, 0.15)]])
            frame = cv2.warpAffine(t, jitter, (AW, AH), flags=cv2.WARP_INVERSE_MAP)
            noisy = np.clip(frame.astype(np.int16) + rng.integers(-6, 7, frame.shape), 0, 255).astype(np.uint8)
            a.feed(noisy)
        s, dx, dy = a.abs[-1]
        self.assertLess(abs(dx), 1.0)
        self.assertLess(abs(dy), 1.0)
        self.assertAlmostEqual(s, 1.0, delta=0.01)

    def test_pan_is_followed(self):
        a, t = analyzer(), texture(3)
        for i in range(60):
            m = np.float32([[1, 0, 100 + i * 1.5], [0, 1, 100]])  # 카메라가 오른쪽으로 → 배경은 왼쪽으로
            a.feed(cv2.warpAffine(t, m, (AW, AH), flags=cv2.WARP_INVERSE_MAP))
        s, dx, dy = a.abs[-1]
        self.assertAlmostEqual(dx, -59 * 1.5, delta=3)
        self.assertLess(abs(dy), 2)


if __name__ == "__main__":
    unittest.main()
