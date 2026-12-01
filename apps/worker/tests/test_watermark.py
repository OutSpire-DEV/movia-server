"""무료 합성 영상의 워터마크: 오른쪽 아래만 바뀌고 나머지 화면은 그대로."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import numpy as np  # noqa: E402
from movia_worker.harmonize import draw_watermark  # noqa: E402


class Watermark(unittest.TestCase):
    def test_bottom_right_only(self):
        img = np.full((1280, 720, 3), 90, np.uint8)
        out = draw_watermark(img, "MOVIA")
        self.assertEqual(out.shape, img.shape)
        self.assertEqual(out.dtype, np.uint8)
        diff = np.abs(out.astype(int) - img.astype(int)).sum(axis=2) > 0
        ys, xs = np.where(diff)
        self.assertGreater(len(ys), 500)
        self.assertGreater(ys.min(), 1280 * 0.85)
        self.assertGreater(xs.min(), 720 * 0.5)
        self.assertTrue((out[:1000] == img[:1000]).all())


if __name__ == "__main__":
    unittest.main()
