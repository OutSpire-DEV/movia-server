"""장면 빛 맞추기(grade): 파란 조명 아래 찍은 크리에이터를 따뜻한 실내에 넣으면 조명색·밝기가 장면 쪽으로 옮겨 가고,
옷 고유 색(빨간 셔츠)은 빨강으로 남는다."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import cv2  # noqa: E402
import numpy as np  # noqa: E402
from movia_worker.harmonize import H, W, grade, lab, stats  # noqa: E402


def tint(img, bgr_gain):
    return np.clip(img.astype(np.float32) * np.array(bgr_gain, np.float32), 0, 255).astype(np.uint8)


class Grade(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(0)
        # 크리에이터: 회색 바지 + 빨간 셔츠, 파란 조명(B 강하게)·밝음
        person = np.full((H, W, 3), 150, np.uint8)
        person[: H // 2] = (40, 40, 200)  # 빨간 셔츠(BGR)
        person = np.clip(person.astype(np.int16) + rng.integers(-8, 9, person.shape), 0, 255).astype(np.uint8)
        self.creator = tint(person, (1.35, 1.0, 0.8))
        self.alpha = np.ones((H, W), np.float32)
        # 장면: 따뜻한 실내(R·G 강하고 B 약함), 어두움. 팬도 같은 빛을 받음
        room = np.clip(rng.normal(110, 25, (H, W, 3)), 0, 255).astype(np.uint8)
        self.scene = tint(room, (0.7, 0.95, 1.2))

    def test_light_moves_to_scene_and_clothes_keep_color(self):
        fs = stats(self.creator, self.alpha)
        cs = stats(self.scene)
        out = np.clip(grade(self.creator, fs, cs, cs, 1.0), 0, 255).astype(np.uint8)
        before, after, scene = lab(self.creator), lab(out), lab(self.scene)
        pants = slice(H // 2 + 10, H - 10)
        # 회색 바지의 b(파랑↔노랑)가 장면 조명 쪽(노랑, +)으로 이동
        b_before = before[pants, :, 2].mean()
        b_after = after[pants, :, 2].mean()
        self.assertGreater(b_after, b_before + 5)
        self.assertLess(abs(b_after - scene[..., 2].mean()), abs(b_before - scene[..., 2].mean()))
        # 밝기도 장면 쪽으로(어두워짐)
        self.assertLess(after[..., 0].mean(), before[..., 0].mean())
        # 셔츠는 여전히 빨강(a > 25)
        self.assertGreater(after[: H // 2 - 10, :, 1].mean(), 25)

    def test_amount_zero_is_identity(self):
        fs, cs = stats(self.creator, self.alpha), stats(self.scene)
        out = grade(self.creator, fs, cs, cs, 0.0)
        self.assertTrue(np.allclose(out, self.creator.astype(np.float32)))


if __name__ == "__main__":
    unittest.main()
