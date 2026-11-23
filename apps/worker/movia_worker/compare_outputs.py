"""여러 결과(alpha_stacked.mp4)를 같은 프레임에서 나란히 비교하는 이미지.
줄 = 방법, 칸 = 프레임(전신 · 머리/손 확대 · 발 확대). 컬러 배경 위에 합성해 가장자리 번짐이 잘 보이게 한다.
python -m movia_worker.compare_outputs out.jpg "old=out_base/alpha_stacked.mp4" "new=out_hq/alpha_stacked.mp4" --frames 30,75,120
"""
import argparse

import cv2
import numpy as np

from . import media
from .cutout import color_bg, over


def frames_at(path, picks):
    info = media.probe(path)
    w, h2 = info["width"], info["height"]
    got = {}
    for i, f in enumerate(media.read_frames(path, w, h2)):
        if i in picks:
            h = h2 // 2
            got[i] = (f[:h].copy(), f[h:, :, 0].astype(np.float32) / 255)
        if i >= max(picks):
            break
    return got


def crops(col, a, bg):
    comp = over(col, a, bg)
    ys, xs = np.where(a > 0.5)
    h, w = a.shape
    if not len(ys):
        return [comp, comp[: h // 4], comp[-h // 4:]]
    y0, y1, x0, x1 = ys.min(), ys.max(), xs.min(), xs.max()
    bh = y1 - y0
    top = comp[max(0, y0 - 20): y0 + int(bh * 0.33), max(0, x0 - 40): min(w, x1 + 40)]
    bot = comp[y0 + int(bh * 0.78): min(h, y1 + 30), max(0, x0 - 40): min(w, x1 + 40)]
    return [comp, top, bot]


def fit(img, hh):
    return cv2.resize(img, (max(1, int(img.shape[1] * hh / img.shape[0])), hh), interpolation=cv2.INTER_AREA)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("pairs", nargs="+")
    ap.add_argument("--frames", default="30,75,120")
    ap.add_argument("--height", type=int, default=420)
    a = ap.parse_args()
    picks = [int(x) for x in a.frames.split(",")]
    rows = []
    for pair in a.pairs:
        label, path = pair.split("=", 1)
        got = frames_at(path, set(picks))
        tiles = []
        for i in picks:
            col, al = got[i]
            bg = color_bg(*al.shape)
            for c in crops(col, al, bg):
                tiles.append(fit(c, a.height))
                tiles.append(np.full((a.height, 6, 3), 255, np.uint8))
        row = np.hstack(tiles)
        cv2.putText(row, label, (12, 40), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 6, cv2.LINE_AA)
        cv2.putText(row, label, (12, 40), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (255, 255, 255), 2, cv2.LINE_AA)
        rows.append(row)
    wmax = max(r.shape[1] for r in rows)
    rows = [np.pad(r, ((0, 6), (0, wmax - r.shape[1]), (0, 0)), constant_values=255) for r in rows]
    grid = np.vstack(rows)
    k = min(1.0, 3000 / grid.shape[1])
    cv2.imwrite(a.out, cv2.resize(grid, None, fx=k, fy=k, interpolation=cv2.INTER_AREA), [cv2.IMWRITE_JPEG_QUALITY, 88])
    print(a.out, grid.shape)


if __name__ == "__main__":
    main()
