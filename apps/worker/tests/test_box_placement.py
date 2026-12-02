"""촬영 화면의 프레임 박스 → 서버 배치(발 위치·키): 미리보기에서 본 자리에 크리에이터가 서야 한다."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from movia_worker import harmonize  # noqa: E402


class BoxPlacement(unittest.TestCase):
    def setUp(self):
        self.fw, self.fh = 720, 1280
        # 크리에이터는 프레임 아래 95%에 발, 몸 높이는 프레임의 80%, 가로 가운데
        self.cref = {"feet": 0.95 * self.fh, "body": 0.8 * self.fh, "cx": self.fw / 2}

    def test_portrait(self):
        harmonize.W, harmonize.H = 720, 1280
        p = harmonize.box_to_feet({"x": 0.5, "y": 1.0, "scale": 0.9, "box": True}, self.cref, self.fw, self.fh)
        self.assertAlmostEqual(p["x"], 0.5, places=3)
        self.assertAlmostEqual(p["y"], (1.0 - 0.9) + 0.9 * 0.95, places=3)  # 박스 위 + 박스 높이 × 발 위치
        self.assertAlmostEqual(p["scale"], 0.9 * 0.8, places=3)

    def test_landscape_keeps_box_height_relative_to_canvas(self):
        harmonize.W, harmonize.H = 1280, 720
        try:
            p = harmonize.box_to_feet({"x": 0.25, "y": 0.95, "scale": 0.8, "box": True}, self.cref, self.fw, self.fh)
        finally:
            harmonize.W, harmonize.H = 720, 1280
        self.assertAlmostEqual(p["x"], 0.25, places=3)
        self.assertAlmostEqual(p["scale"], 0.8 * 0.8, places=3)
        self.assertAlmostEqual(p["y"], 0.95 - 0.8 + 0.8 * 0.95, places=3)

    def test_mirror_flips_position_inside_box(self):
        harmonize.W, harmonize.H = 720, 1280
        cref = {**self.cref, "cx": self.fw * 0.3}  # 크리에이터가 박스 왼쪽에 치우침
        a = harmonize.box_to_feet({"x": 0.5, "y": 1, "scale": 0.9}, cref, self.fw, self.fh)
        b = harmonize.box_to_feet({"x": 0.5, "y": 1, "scale": 0.9, "mirror": True}, cref, self.fw, self.fh)
        self.assertLess(a["x"], 0.5)
        self.assertGreater(b["x"], 0.5)
        self.assertTrue(b["mirror"])


if __name__ == "__main__":
    unittest.main()
