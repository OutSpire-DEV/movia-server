"""크리에이터 춤 영상 → 크리에이터만 오려 낸 '프레임' 영상.

사용:
  python -m movia_worker.cutout input.mp4 out_dir/ [--method birefnet] [--max-seconds 60]
  python -m movia_worker.cutout input.mp4 out_dir/ --compare   # 방법별 비교 이미지만 만듦

결과(out_dir):
  alpha_stacked.mp4  위=색, 아래=알파. H.264라 사파리 포함 모든 브라우저에서 재생 → WebGL로 합성
  alpha.webm         VP9 + 알파. 크롬·엣지·파이어폭스는 <video> 하나로 바로 투명 재생
  thumb.png          가운데 프레임, 투명 배경 PNG
  preview_checker.png / preview_color.png  확인용(체커보드·컬러 배경 위 합성)
  report.json        프레임 수, 프레임당 처리 시간
"""
import argparse
import json
import os
import tempfile
import time

import cv2
import numpy as np

from . import media, quality
from .refine import Refiner, RefinerHQ
from .segment import make

DEFAULT_METHOD = os.environ.get("MOVIA_SEG_METHOD", "u2h")
FALLBACK_METHOD = os.environ.get("MOVIA_FALLBACK_METHOD", "u2h-tta")


def checker(h, w, s=24):
    y, x = np.mgrid[0:h, 0:w]
    c = (((x // s) + (y // s)) % 2).astype(np.uint8)
    img = np.where(c[..., None] == 1, 205, 245).astype(np.uint8)
    return np.repeat(img, 3, axis=2)


def color_bg(h, w):
    """확인용 알록달록 배경(가장자리 색 번짐이 잘 보이게)."""
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    b = 128 + 120 * np.sin(x / 37.0)
    g = 128 + 120 * np.sin(y / 53.0 + 1)
    r = 128 + 120 * np.sin((x + y) / 71.0 + 2)
    return np.stack([b, g, r], 2).clip(0, 255).astype(np.uint8)


def over(fg, a, bg):
    a3 = a[..., None]
    return (fg.astype(np.float32) * a3 + bg.astype(np.float32) * (1 - a3)).clip(0, 255).astype(np.uint8)


def run(src, out_dir, method=DEFAULT_METHOD, max_seconds=60, log=print, refine="hq", fallback=FALLBACK_METHOD):
    if refine == "hq":
        return run_hq(src, out_dir, method, max_seconds, log, fallback)
    os.makedirs(out_dir, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="movia_")
    norm = os.path.join(tmp, "norm.mp4")
    info = media.normalize(src, norm, max_seconds=max_seconds)
    w, h, fps = info["width"], info["height"], 30
    seg = make(method)
    ref = Refiner()
    st = media.stacked_alpha_writer(os.path.join(out_dir, "alpha_stacked.mp4"), w, h, fps)
    wb = media.webm_alpha_writer(os.path.join(out_dir, "alpha.webm"), w, h, fps)
    n_total = int(info["duration"] * fps + 0.5)
    mid = max(0, n_total // 2)
    t_seg = t_ref = 0.0
    n = 0
    for frame in media.read_frames(norm, w, h):
        t0 = time.perf_counter()
        raw = seg(frame)
        t1 = time.perf_counter()
        a, col = ref(raw, frame)
        t2 = time.perf_counter()
        t_seg += t1 - t0
        t_ref += t2 - t1
        a8 = (a * 255 + 0.5).astype(np.uint8)
        st.write(np.vstack([col, cv2.cvtColor(a8, cv2.COLOR_GRAY2BGR)]))
        wb.write(np.dstack([col, a8]))
        if n == mid:
            cv2.imwrite(os.path.join(out_dir, "thumb.png"), np.dstack([col, a8]))
            cv2.imwrite(os.path.join(out_dir, "preview_checker.png"), over(col, a, checker(h, w)))
            cv2.imwrite(os.path.join(out_dir, "preview_color.png"), over(col, a, color_bg(h, w)))
        n += 1
        if n % 30 == 0:
            log(f"{n} 프레임 ({t_seg / n * 1000:.0f}ms 분할 + {t_ref / n * 1000:.0f}ms 다듬기 / 프레임)")
    st.close()
    wb.close()
    seg.close()
    rep = {"method": method, "frames": n, "width": w, "height": h, "fps": fps,
           "ms_per_frame_segment": round(t_seg / max(n, 1) * 1000, 1),
           "ms_per_frame_refine": round(t_ref / max(n, 1) * 1000, 1)}
    json.dump(rep, open(os.path.join(out_dir, "report.json"), "w"), ensure_ascii=False, indent=2)
    return rep


def run_hq(src, out_dir, method=DEFAULT_METHOD, max_seconds=60, log=print, fallback=FALLBACK_METHOD):
    """2단계 처리. 1) 전 프레임 분할 → 실패 프레임 찾아 다시 분할(fallback) → 그래도 튀면 이웃 평균
    2) HQ 다듬기(양방향 광류 시간 평활화·모션 블러 가장자리·세부 보존) + 프레임 점수 → 인코딩."""
    os.makedirs(out_dir, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="movia_")
    norm = os.path.join(tmp, "norm.mp4")
    info = media.normalize(src, norm, max_seconds=max_seconds)
    w, h, fps = info["width"], info["height"], 30
    n_est = int(info["duration"] * fps + 2)
    masks = np.lib.format.open_memmap(os.path.join(tmp, "masks.npy"), "w+", np.uint8, (n_est, h, w))
    seg = make(method) if isinstance(method, str) else method  # GPU 노트북은 분할기 객체를 바로 넘김
    method = getattr(seg, "name", str(method))
    t0 = time.perf_counter()
    n = 0
    for frame in media.read_frames(norm, w, h):
        if n >= n_est:
            break
        masks[n] = (np.clip(seg(frame), 0, 1) * 255 + 0.5).astype(np.uint8)
        n += 1
        if n % 30 == 0:
            log(f"분할 {n}/{n_est} ({(time.perf_counter() - t0) / n * 1000:.0f}ms/프레임)")
    seg.close()
    t_seg = time.perf_counter() - t0
    masks = masks[:n]

    # 실패 프레임 재처리
    bad = quality.find_bad(masks)
    redo = {}
    if bad:
        log(f"실패 의심 {len(bad)}프레임 → {fallback}로 다시 분할: {sorted(bad)[:20]}")
        fb = (make(fallback) if isinstance(fallback, str) else fallback) if fallback and fallback != method else None
        want = set(bad)
        for i, frame in enumerate(media.read_frames(norm, w, h)):
            if i in want and fb is not None:
                masks[i] = (np.clip(fb(frame), 0, 1) * 255 + 0.5).astype(np.uint8)
            if i >= max(want):
                break
        still = quality.find_bad(masks)
        for i in sorted(set(still) & want):
            lo, hi = max(i - 1, 0), min(i + 1, n - 1)
            masks[i] = ((masks[lo].astype(np.uint16) + masks[hi]) // 2).astype(np.uint8)
            redo[i] = "neighbor_avg"
        for i in want - set(redo):
            redo[i] = "fallback"

    # 다듬기 + 점수 + 인코딩
    ref = RefinerHQ()
    scorer = quality.FrameScorer()
    st = media.stacked_alpha_writer(os.path.join(out_dir, "alpha_stacked.mp4"), w, h, fps)
    wb = media.webm_alpha_writer(os.path.join(out_dir, "alpha.webm"), w, h, fps)
    mid = n // 2
    t1 = time.perf_counter()
    for i, frame in enumerate(media.read_frames(norm, w, h)):
        if i >= n:
            break
        a, col = ref(masks[i].astype(np.float32) / 255.0, frame)
        scorer(i, a, frame, ref.last_flow)
        a8 = (a * 255 + 0.5).astype(np.uint8)
        st.write(np.vstack([col, cv2.cvtColor(a8, cv2.COLOR_GRAY2BGR)]))
        wb.write(np.dstack([col, a8]))
        if i == mid:
            cv2.imwrite(os.path.join(out_dir, "thumb.png"), np.dstack([col, a8]))
            cv2.imwrite(os.path.join(out_dir, "preview_checker.png"), over(col, a, checker(h, w)))
            cv2.imwrite(os.path.join(out_dir, "preview_color.png"), over(col, a, color_bg(h, w)))
    st.close()
    wb.close()
    t_ref = time.perf_counter() - t1
    rep = {"method": method, "refine": "hq", "fallback": getattr(fallback, "name", fallback), "frames": n, "width": w, "height": h,
           "fps": fps, "ms_per_frame_segment": round(t_seg / max(n, 1) * 1000, 1),
           "ms_per_frame_refine": round(t_ref / max(n, 1) * 1000, 1),
           "bad_frames": {str(k): v for k, v in sorted(bad.items())},
           "redo": {str(k): v for k, v in sorted(redo.items())},
           "quality": scorer.summary()}
    json.dump(rep, open(os.path.join(out_dir, "report.json"), "w"), ensure_ascii=False, indent=2)
    json.dump(scorer.rows, open(os.path.join(out_dir, "quality_frames.json"), "w"))
    return rep


def compare(src, out_dir, methods, picks=(0.25, 0.5, 0.8), max_seconds=15):
    """몇 프레임을 골라 방법별 (거친 마스크 / 다듬은 결과)를 컬러 배경 위에 나란히 놓은 이미지."""
    os.makedirs(out_dir, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="movia_cmp_")
    norm = os.path.join(tmp, "norm.mp4")
    info = media.normalize(src, norm, max_seconds=max_seconds)
    w, h = info["width"], info["height"]
    frames = list(media.read_frames(norm, w, h))
    idx = sorted({min(len(frames) - 1, int(len(frames) * p)) for p in picks})
    rows, timing = [], {}
    bg = color_bg(h, w)
    for mth in methods:
        seg = make(mth)
        ref = Refiner(temporal=0)  # 띄엄띄엄 고른 프레임이라 시간 평활화는 끔
        tiles = []
        t = 0.0
        for i in idx:
            f = frames[i]
            t0 = time.perf_counter()
            raw = seg(f)
            t += time.perf_counter() - t0
            a, col = ref(raw, f)
            tiles += [over(f, np.clip(raw, 0, 1), bg), over(col, a, bg)]
        timing[mth] = round(t / len(idx) * 1000)
        seg.close()
        row = np.hstack(tiles)
        cv2.putText(row, f"{mth}  {timing[mth]}ms/frame  (raw | refined)", (10, 36), cv2.FONT_HERSHEY_SIMPLEX,
                    1.1, (0, 0, 0), 5, cv2.LINE_AA)
        cv2.putText(row, f"{mth}  {timing[mth]}ms/frame  (raw | refined)", (10, 36), cv2.FONT_HERSHEY_SIMPLEX,
                    1.1, (255, 255, 255), 2, cv2.LINE_AA)
        rows.append(row)
    grid = np.vstack(rows)
    scale = 2400 / grid.shape[1] if grid.shape[1] > 2400 else 1
    grid = cv2.resize(grid, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    cv2.imwrite(os.path.join(out_dir, "compare.jpg"), grid, [cv2.IMWRITE_JPEG_QUALITY, 88])
    json.dump(timing, open(os.path.join(out_dir, "compare_timing.json"), "w"))
    return timing, idx, frames


def main():
    ap = argparse.ArgumentParser(description="크리에이터 배경 제거 → 투명 프레임 영상")
    ap.add_argument("src")
    ap.add_argument("out_dir")
    ap.add_argument("--method", default=DEFAULT_METHOD,
                    choices=["mediapipe", "rembg-human", "rembg-isnet", "birefnet", "u2h", "modnet", "fusion",
                             "fusion-tta", "u2h-tta", "birefnet-lite"])
    ap.add_argument("--refine", default="hq", choices=["hq", "basic"])
    ap.add_argument("--fallback", default=FALLBACK_METHOD)
    ap.add_argument("--max-seconds", type=float, default=60)
    ap.add_argument("--compare", action="store_true", help="방법별 비교 이미지만 만들기")
    ap.add_argument("--methods", default="mediapipe,rembg-human,rembg-isnet,birefnet")
    a = ap.parse_args()
    if a.compare:
        print(compare(a.src, a.out_dir, a.methods.split(","))[0])
    else:
        print(json.dumps(run(a.src, a.out_dir, a.method, a.max_seconds, refine=a.refine, fallback=a.fallback),
                         ensure_ascii=False))


if __name__ == "__main__":
    main()
