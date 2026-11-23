"""품질 판정·다듬기 단위 시험(모델 없이 합성 마스크로)."""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from movia_worker import quality, refine  # noqa: E402


def person(h=120, w=80, x=30):
    m = np.zeros((h, w), np.uint8)
    m[20:110, x:x + 20] = 255
    return m


class Quality(unittest.TestCase):
    def test_find_bad_spike_and_empty(self):
        masks = np.stack([person() for _ in range(10)])
        masks[4] = person(x=55)          # 혼자 튀는 프레임
        masks[7] = 0                     # 사람이 사라진 프레임
        bad = quality.find_bad(masks)
        self.assertEqual(bad.get(4), "spike")
        self.assertEqual(bad.get(7), "empty")
        self.assertNotIn(2, bad)

    def test_detail_map_ignores_crisp_edges(self):
        raw = np.zeros((60, 60), np.float32)
        raw[10:50, 10:30] = 1.0
        raw[10:50, 30] = 0.5             # 1px 안티앨리어싱 경계
        raw[10:50, 40:55] = 0.4          # 넓은 반투명(머리카락 같은)
        d = refine.detail_map(raw)
        self.assertLess(d[30, 30], 0.3)
        self.assertGreater(d[30, 47], 0.5)

    def test_refiner_hq_runs_and_scores(self):
        r = refine.RefinerHQ()
        s = quality.FrameScorer()
        rng = np.random.default_rng(0)
        for i in range(3):
            bgr = rng.integers(0, 255, (120, 80, 3), dtype=np.uint8)
            a, col = r(person().astype(np.float32) / 255, bgr)
            self.assertEqual(a.shape, (120, 80))
            self.assertTrue(0 <= a.min() and a.max() <= 1)
            s(i, a, bgr, r.last_flow)
        self.assertEqual(len(s.rows), 3)


if __name__ == "__main__":
    unittest.main()
