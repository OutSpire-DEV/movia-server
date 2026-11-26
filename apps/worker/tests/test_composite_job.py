"""서버 합성 작업 한 번: 받기 → 장면 분석 합성 → 올리기 → complete 보고(API·저장소는 가짜)."""
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from movia_worker import run  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
SAMPLES = os.path.join(HERE, "..", "demo", "samples")


class CompositeJobTest(unittest.TestCase):
    def test_handle_composite(self):
        calls, uploaded = [], {}
        tmp = tempfile.mkdtemp()
        orig = (run.api, run.download, run.put)
        run.api = lambda path, body=None: calls.append((path, body)) or {"ok": True}
        run.download = lambda url, dst: shutil.copy(url, dst)
        run.put = lambda url, path, ctype: uploaded.__setitem__(url, (os.path.getsize(path), ctype))
        try:
            job = {"jobId": "c1", "camUrl": os.path.join(SAMPLES, "cam.mp4"), "frameUrl": os.path.join(SAMPLES, "alpha_stacked.mp4"),
                   "layout": None, "options": {"side": "auto", "look": "warm_film"},
                   "upload": {"outputKey": "post-video/u/composite-c1.mp4", "url": "PUT-URL"}}
            r = run.run_one("composite", job, "u2h")
            self.assertTrue(r["ok"], r)
            self.assertIn("PUT-URL", uploaded)
            self.assertGreater(uploaded["PUT-URL"][0], 10_000)
            done = [b for p, b in calls if p.endswith("/complete")]
            self.assertEqual(done[0]["outputKey"], "post-video/u/composite-c1.mp4")
            self.assertIn(done[0]["report"]["placement"], ("auto", "layout"))
            progress = [b["progress"] for p, b in calls if p.endswith("/progress")]
            self.assertTrue(progress and progress == sorted(progress))
        finally:
            run.api, run.download, run.put = orig
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
