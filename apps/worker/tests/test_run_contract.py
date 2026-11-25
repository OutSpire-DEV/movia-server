"""워커 ↔ API 약속 시험(모델 없이). 가짜 API 서버가 claim → 서명 URL을 주고, PUT·complete 내용을 확인한다.
python -m unittest discover -s apps/worker/tests
"""
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import numpy as np  # noqa: E402
import cv2  # noqa: E402
from movia_worker import run  # noqa: E402


class Fake(BaseHTTPRequestHandler):
    log = []

    def log_message(self, *a):
        pass

    def _send(self, code, body=b"", ctype="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/src.mp4":
            return self._send(200, b"fake-video", "video/mp4")
        self._send(404)

    def do_PUT(self):
        n = int(self.headers.get("Content-Length", 0))
        Fake.log.append(("PUT", self.path, self.headers.get("Content-Type"), len(self.rfile.read(n))))
        self._send(200)

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(n) or b"{}")
        Fake.log.append(("POST", self.path, self.headers.get("X-Worker-Token"), body))
        if self.path.endswith("/complete"):
            return self._send(200, json.dumps({"data": {"status": "DONE"}}).encode())
        self._send(404)


class Contract(unittest.TestCase):
    def setUp(self):
        self.srv = HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{self.srv.server_port}"
        os.environ.update(API_URL=base, WORKER_TOKEN="test-token")
        Fake.log.clear()
        self.base = base

    def tearDown(self):
        self.srv.shutdown()

    def test_handle_uses_presigned_urls_and_api_dto(self):
        def fake_process(src, out, method):
            self.assertEqual(open(src, "rb").read(), b"fake-video")
            os.makedirs(out)
            open(os.path.join(out, "alpha_stacked.mp4"), "wb").write(b"x" * 10)
            img = np.zeros((8, 8, 4), np.uint8)
            img[2:6, 2:6] = (0, 0, 255, 255)
            cv2.imwrite(os.path.join(out, "thumb.png"), img)
            return {"frames": 90, "fps": 30}

        job = {"jobId": "j1", "frameId": "f1", "sourceKey": "s", "sourceUrl": self.base + "/src.mp4",
               "upload": {"alphaKey": "frame-alpha/f1/j1/alpha.mp4", "alphaUrl": self.base + "/put/alpha",
                          "thumbKey": "frame-alpha/f1/j1/thumb.jpg", "thumbUrl": self.base + "/put/thumb"}}
        res = run.handle(job, "u2h", process=fake_process)
        self.assertEqual(res, {"status": "DONE"})
        puts = [x for x in Fake.log if x[0] == "PUT"]
        self.assertEqual([(p[1], p[2]) for p in puts], [("/put/alpha", "video/mp4"), ("/put/thumb", "image/jpeg")])
        posts = [x for x in Fake.log if x[0] == "POST"]
        # 진행률(10 → 90)을 먼저 알리고 마지막에 complete(크리에이터 스튜디오 진행 표시)
        self.assertEqual([p[1] for p in posts], ["/api/v1/internal/jobs/j1/progress"] * 2 + ["/api/v1/internal/jobs/j1/complete"])
        self.assertEqual([p[3] for p in posts[:2]], [{"progress": 10}, {"progress": 90}])
        post = posts[-1]
        self.assertEqual(post[2], "test-token")
        # API DTO는 whitelist + forbidNonWhitelisted → 이 세 키만 보내야 함
        self.assertEqual(post[3], {"alphaKey": job["upload"]["alphaKey"], "thumbKey": job["upload"]["thumbKey"], "durationMs": 3000})

    def test_api_base_adds_prefix(self):
        os.environ["API_URL"] = "https://api.example.test/"
        self.assertEqual(run.api_base(), "https://api.example.test/api/v1")
        os.environ["API_URL"] = "https://api.example.test/api/v1"
        self.assertEqual(run.api_base(), "https://api.example.test/api/v1")


if __name__ == "__main__":
    unittest.main()
