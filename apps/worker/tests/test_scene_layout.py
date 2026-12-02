"""팬을 못 찾았을 때 쓰는 기본 배치: Frame.layout은 몸 '가운데' 좌표라, 발이 화면 중간에 떠 있으면 안 된다.
그리고 고정 카메라의 아주 작은 추적 오차는 쌓이지 않아야 한다."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from movia_worker.scene import SceneAnalyzer  # noqa: E402


def analyzer(n, motion=(1.0, 0.0, 0.0)):
    a = SceneAnalyzer.__new__(SceneAnalyzer)  # 분할 모델 없이 결과만 시험
    a.boxes = [None] * n
    a.abs = [motion] * n
    a.masks, a.keep = [], False
    return a


class LayoutFallback(unittest.TestCase):
    def test_center_layout_puts_feet_on_floor(self):
        plan = analyzer(30).finish(0.4, layout={"x": 0.7, "y": 0.55, "scale": 0.9})
        self.assertEqual(plan["mode"], "layout")
        feet, height = plan["y"][0], plan["h"][0]
        self.assertGreater(feet, 1280 * 0.9)        # 발은 화면 아래쪽(바닥)
        self.assertGreaterEqual(feet - height, 0)   # 머리가 화면 위로 잘리지 않음
        self.assertAlmostEqual(plan["x"][0], 720 * 0.7, delta=1)

    def test_default_layout_without_frame_layout(self):
        plan = analyzer(10).finish(0.4)
        self.assertGreater(plan["y"][0], 1280 * 0.9)
        self.assertGreaterEqual(plan["y"][0] - plan["h"][0], 0)


class AutoPlacement(unittest.TestCase):
    def test_creator_stays_inside_the_picture_when_room_is_tight(self):
        a = analyzer(60)
        # 팬이 화면 가운데보다 약간 오른쪽, 키 큰 전신(분석 해상도 360×640)
        a.boxes = [{"feet": 620.0, "head": 120.0, "cx": 200.0, "x0": 150.0, "x1": 250.0, "area": 0.1}] * 60
        plan = a.finish(0.45)
        self.assertEqual(plan["mode"], "auto")
        cw = plan["h"][0] * 0.45
        self.assertGreaterEqual(plan["x"][0] - cw / 2, -1)
        self.assertLessEqual(plan["x"][0] + cw / 2, 720 + 1)


if __name__ == "__main__":
    unittest.main()
