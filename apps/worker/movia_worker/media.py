"""ffmpeg/ffprobe로 영상 읽기·쓰기. 프레임은 numpy(BGR, uint8)로 주고받는다."""
import json
import subprocess

import numpy as np


def probe(path):
    """길이(초)·가로·세로·fps."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,r_frame_rate:format=duration", "-of", "json", path],
        check=True, capture_output=True, text=True).stdout
    j = json.loads(out)
    s = j["streams"][0]
    num, den = s["r_frame_rate"].split("/")
    a = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", path],
                       capture_output=True, text=True).stdout.strip()
    return {"width": int(s["width"]), "height": int(s["height"]),
            "fps": float(num) / float(den or 1), "duration": float(j["format"].get("duration", 0)), "audio": bool(a)}


def display_size(path):
    """화면에 보이는 가로·세로(회전 정보 반영). 휴대폰 세로 영상은 가로로 저장되고 90° 회전 표시가 붙는 경우가 많다."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height:stream_tags=rotate:stream_side_data=rotation", "-of", "json", path],
        check=True, capture_output=True, text=True).stdout
    s = json.loads(out)["streams"][0]
    rot = 0
    for sd in s.get("side_data_list", []) or []:
        if "rotation" in sd:
            rot = int(float(sd["rotation"]))
    rot = int(s.get("tags", {}).get("rotate", rot) or rot)
    w, h = int(s["width"]), int(s["height"])
    return (h, w) if abs(rot) % 180 == 90 else (w, h)


def normalize(src, dst, short_side=720, fps=30, max_seconds=60):
    """짧은 변을 720으로(짝수), 30fps, H.264로 맞춘다. 회전 정보는 ffmpeg가 자동 반영."""
    vf = (f"scale='if(lt(iw,ih),{short_side},-2)':'if(lt(iw,ih),-2,{short_side})':flags=lanczos,"
          f"fps={fps},format=yuv420p")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", src, "-t", str(max_seconds), "-vf", vf,
                    "-c:v", "libx264", "-crf", "16", "-preset", "medium", "-an", dst], check=True)
    return probe(dst)


def read_frames(path, width, height):
    """BGR 프레임을 하나씩 돌려준다(메모리 절약)."""
    p = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
                         stdout=subprocess.PIPE)
    size = width * height * 3
    try:
        while True:
            buf = p.stdout.read(size)
            if len(buf) < size:
                break
            yield np.frombuffer(buf, np.uint8).reshape(height, width, 3)
    finally:
        p.stdout.close()
        p.wait()


class Writer:
    """rawvideo를 받아 ffmpeg로 인코딩하는 파이프."""

    def __init__(self, dst, width, height, fps, pix_in, args):
        self.p = subprocess.Popen(
            ["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", pix_in, "-s", f"{width}x{height}",
             "-r", str(fps), "-i", "-", *args, dst], stdin=subprocess.PIPE)

    def write(self, frame):
        self.p.stdin.write(np.ascontiguousarray(frame).tobytes())

    def close(self):
        self.p.stdin.close()
        if self.p.wait() != 0:
            raise RuntimeError("ffmpeg 인코딩 실패")


def stacked_alpha_writer(dst, width, height, fps):
    """위: 색, 아래: 알파(회색). 사파리 포함 모든 브라우저가 재생하는 H.264 MP4."""
    return Writer(dst, width, height * 2, fps, "bgr24",
                  ["-c:v", "libx264", "-crf", "18", "-preset", "medium", "-pix_fmt", "yuv420p",
                   "-movflags", "+faststart"])


def webm_alpha_writer(dst, width, height, fps):
    """크롬·엣지·파이어폭스용 VP9 + 알파(yuva420p)."""
    return Writer(dst, width, height, fps, "bgra",
                  ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "30",
                   "-row-mt", "1", "-auto-alt-ref", "0"])
