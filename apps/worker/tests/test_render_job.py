"""편집 렌더 작업 시험: 서명 URL로 자산을 받아 render.js(Node + ffmpeg)로 mp4를 만들고 PUT·complete까지.
node와 ffmpeg가 없으면 건너뜀.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from movia_worker import render_edit  # noqa: E402


class Src(BaseHTTPRequestHandler):
    data = b""

    def log_message(self, *a):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Content-Length", str(len(Src.data)))
        self.end_headers()
        self.wfile.write(Src.data)


def have_tools():
    try:
        render_edit.node_bin()
    except RuntimeError:
        return False
    return bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


@unittest.skipUnless(have_tools(), "node·ffmpeg 필요")
class RenderJob(unittest.TestCase):
    def test_claim_to_complete(self):
        tmp = tempfile.mkdtemp()
        clip = os.path.join(tmp, "clip.mp4")
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=360x640:rate=30:duration=1.5",
                        "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5", "-shortest",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", clip], check=True)
        with open(clip, "rb") as f:
            Src.data = f.read()
        srv = HTTPServer(("127.0.0.1", 0), Src)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{srv.server_port}/clip.mp4"

        calls, puts = [], []
        render_edit.api = lambda path, body=None: calls.append((path, body)) or {"ok": True}
        render_edit.put = lambda u, path, ctype: puts.append((u, os.path.getsize(path), ctype))
        render_edit.progress_reporter = lambda path, every=5: (lambda p: calls.append((path, {"progress": int(p)})))

        edl = {"version": 1, "canvas": {"aspect": "9:16"}, "export": {"resolution": 540, "fps": 30},
               "assets": {"v": {"kind": "video", "src": "post-video/u1/clip.mp4"},
                          "beat": {"kind": "audio", "src": "assets/music/movia_beat_100bpm.m4a"}},
               "main": [{"id": "c1", "type": "clip", "asset": "v", "in": 0, "out": 1.0}],
               "audio": [{"id": "a1", "asset": "beat", "start": 0, "in": 0, "out": 1.0, "volume": 0.3}]}
        job = {"renderId": "r1", "edl": edl, "assetUrls": {"post-video/u1/clip.mp4": url},
               "upload": {"outputKey": "post-video/u1/render-r1.mp4", "url": "http://put.example/r1"}}
        try:
            render_edit.handle_render(job)
        finally:
            srv.shutdown()
            srv.server_close()
            shutil.rmtree(tmp, ignore_errors=True)

        self.assertEqual(len(puts), 1)
        self.assertGreater(puts[0][1], 1000)
        self.assertEqual(puts[0][2], "video/mp4")
        done = [b for p, b in calls if p == "/internal/renders/r1/complete"]
        self.assertEqual(done[0]["outputKey"], "post-video/u1/render-r1.mp4")
        self.assertGreater(done[0]["durationMs"], 500)
        self.assertTrue(any(p == "/internal/renders/r1/progress" for p, _ in calls))

    def test_rejects_path_escape(self):
        root = tempfile.mkdtemp()
        try:
            with self.assertRaises(ValueError):
                render_edit.fetch_assets({"../../etc/passwd": "http://x"}, root)
        finally:
            shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
