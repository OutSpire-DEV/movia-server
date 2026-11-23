"""촬영 뒤 서버 합성(선택): 팬 카메라 원본 + 크리에이터 프레임(alpha_stacked.mp4) → 보정된 합성 영상.

브라우저 셰이더(demo/harmony.js)와 같은 보정을 더 정교하게 한다.
- 색: 클립 전체에서 5프레임마다 LAB 평균·표준편차를 재고 시간축으로 부드럽게(브라우저는 지수 평균) → 깜빡임 없음
- 화질: 라플라시안 분산 비율로 프레임 블러, 평평한 곳 고주파 표준편차로 그레인 크기
- 빛: 라이트 랩(배경을 가우시안으로 흐려 가장자리에만), 접지 그림자(발밑 타원), 조명 방향 기울기
- LUT: ffmpeg lut3d로 마지막에 화면 전체 적용(브라우저와 같은 .cube)

사용:
  python -m movia_worker.harmonize cam.mp4 alpha_stacked.mp4 out.mp4 [--mode frameToCam] [--lut assets/luts/warm_film.cube]
      [--x 0.48 --h 0.88] [--compare compare.jpg]
"""
import argparse
import json
import subprocess

import cv2
import numpy as np

from . import media

W, H = 720, 1280


def read_cover(path, w=W, h=H):
    """영상을 w×h에 꽉 차게(가운데 자르기) 읽는다."""
    vf = f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h},fps=30"
    p = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-i", path, "-vf", vf, "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
                         stdout=subprocess.PIPE)
    size = w * h * 3
    try:
        while True:
            b = p.stdout.read(size)
            if len(b) < size:
                break
            yield np.frombuffer(b, np.uint8).reshape(h, w, 3)
    finally:
        p.stdout.close()
        p.wait()


def lab(bgr):
    return cv2.cvtColor(bgr.astype(np.float32) / 255.0, cv2.COLOR_BGR2LAB)


def unlab(L):
    return np.clip(cv2.cvtColor(L.astype(np.float32), cv2.COLOR_LAB2BGR) * 255, 0, 255)


def stats(bgr, weight=None):
    L = lab(bgr).reshape(-1, 3)
    wgt = np.ones(len(L), np.float32) if weight is None else weight.reshape(-1).astype(np.float32)
    s = max(float(wgt.sum()), 1e-6)
    m = (L * wgt[:, None]).sum(0) / s
    sd = np.sqrt(np.maximum(((L - m) ** 2 * wgt[:, None]).sum(0) / s, 1e-6))
    g = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    lap = cv2.Laplacian(g, cv2.CV_32F)
    inner = np.ones_like(g, bool) if weight is None else cv2.erode((weight > 0.95).astype(np.uint8), np.ones((5, 5))) > 0
    sharp = float(np.abs(lap[inner]).mean()) if inner.any() else 0.0
    gx, gy = cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1)
    flat = inner & (gx * gx + gy * gy < 64)
    noise = float(np.std(lap[flat]) / 4.5) if flat.sum() > 50 else 0.0
    yl = g.mean(0)
    dir_x = float(np.clip((yl[W // 2:].mean() - yl[:W // 2].mean()) / max(yl.mean(), 1) * 4, -1, 1)) if weight is None else 0.0
    return {"mean": m, "std": sd, "sharp": sharp, "noise": noise, "dir_x": dir_x}


def transfer(bgr, src, dst, amt, chroma_shift=0.2):
    """밝기(L)는 평균·대비를 맞추고, 색(a·b)은 평균 이동 20%·채도 비율 0.9~1.1만(옷 색이 안 바뀌게). 브라우저 셰이더와 같은 식."""
    if amt <= 0:
        return bgr.astype(np.float32)
    r = dst["std"] / np.maximum(src["std"], 1e-3)
    r = np.array([np.clip(r[0], 0.6, 1.6), np.clip(r[1], 0.9, 1.1), np.clip(r[2], 0.9, 1.1)], np.float32)
    target = np.array([dst["mean"][0], src["mean"][1] + (dst["mean"][1] - src["mean"][1]) * chroma_shift,
                       src["mean"][2] + (dst["mean"][2] - src["mean"][2]) * chroma_shift], np.float32)
    L = (lab(bgr) - src["mean"]) * r + target
    return bgr.astype(np.float32) * (1 - amt) + unlab(L) * amt


def smooth_series(vals, n, sigma=3.0):
    """5프레임마다 잰 값 {프레임: 값} → 모든 프레임 값 (n, k). 측정 간격 기준 가우시안 평활 + 선형 보간."""
    idx = np.array(sorted(vals))
    arr = np.array([np.atleast_1d(vals[i]) for i in idx], np.float32)
    if len(arr) > 2:
        r = int(3 * sigma)
        k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
        k /= k.sum()
        pad = np.pad(arr, ((r, r), (0, 0)), mode="edge")
        arr = np.stack([np.convolve(pad[:, j], k, "valid") for j in range(arr.shape[1])], 1)
    return np.stack([np.interp(np.arange(n), idx, arr[:, j]) for j in range(arr.shape[1])], 1)


def place(fg, a, x, h_frac):
    """프레임을 캔버스에 놓을 위치·크기로 변환. 발은 아래 2% 위."""
    bh = int(H * h_frac)
    bw = int(bh * fg.shape[1] / fg.shape[0])
    fgs = cv2.resize(fg, (bw, bh), interpolation=cv2.INTER_AREA)
    as_ = cv2.resize(a, (bw, bh), interpolation=cv2.INTER_AREA)
    canvas_c = np.zeros((H, W, 3), np.float32)
    canvas_a = np.zeros((H, W), np.float32)
    x0, y0 = int(x * W), int(H * 0.98) - bh
    xs, ys = max(x0, 0), max(y0, 0)
    xe, ye = min(x0 + bw, W), min(y0 + bh, H)
    canvas_c[ys:ye, xs:xe] = fgs[ys - y0:ye - y0, xs - x0:xe - x0]
    canvas_a[ys:ye, xs:xe] = as_[ys - y0:ye - y0, xs - x0:xe - x0]
    return canvas_c, canvas_a


def composite(bg, fg, a, o, cs, fs):
    """한 프레임 보정 합성. cs/fs = 이 프레임 시점의 카메라/프레임 통계."""
    mode, amt = o["mode"], o["color"]
    mid = {"mean": 0.5 * (cs["mean"] + fs["mean"]), "std": 0.5 * (cs["std"] + fs["std"])}
    bgf = bg.astype(np.float32)
    if mode == "camToFrame":
        bgf = transfer(bg, cs, fs, amt)
    elif mode == "middle":
        bgf = transfer(bg, cs, mid, amt)
    # 화질 맞추기(블러)
    ratio = cs["sharp"] / max(fs["sharp"], 1e-3)
    sigma = o["match_blur"] * float(np.clip((1 - ratio) * 2.2, 0, 2.5))
    if sigma > 0.15:
        fg = cv2.GaussianBlur(fg, (0, 0), sigma)
        a = cv2.GaussianBlur(a, (0, 0), sigma)
    fg8 = np.clip(fg, 0, 255).astype(np.uint8)
    if mode == "frameToCam":
        fgf = transfer(fg8, fs, cs, amt)
    elif mode == "middle":
        fgf = transfer(fg8, fs, mid, amt)
    else:
        fgf = fg.astype(np.float32)
    # 조명 방향(가로만, 대략)
    if o["light"] > 0 and a.max() > 0:
        xs = np.where(a.max(0) > 0.5)[0]
        if len(xs):
            cx, half = xs.mean(), max((xs.max() - xs.min()) / 2, 1)
            ramp = np.clip((np.arange(W) - cx) / half, -1, 1)[None, :, None]
            fgf *= 1 + o["light"] * 0.2 * ramp * cs["dir_x"]
    # 접지 그림자
    if o["shadow"] > 0:
        ys, xs = np.where(a > 0.5)
        if len(ys):
            fy = ys.max()
            fx = xs[ys >= fy - 4].mean()
            span = max(xs.max() - xs.min(), 40) * 0.6
            yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
            d = ((xx - fx) / span) ** 2 + ((yy - fy) / (H * 0.022)) ** 2
            sh = np.exp(-d * 1.6) * o["shadow"] * 0.7
            bgf *= (1 - sh)[..., None]
    # 라이트 랩
    if o["wrap"] > 0:
        r = o["wrap_radius"]
        bg_blur = cv2.GaussianBlur(bgf, (0, 0), r / 2)
        edge = a * (1 - cv2.GaussianBlur(a, (0, 0), r / 2))
        edge = np.clip(edge * 1.8, 0, 1)[..., None] * o["wrap"]
        fgf = fgf * (1 - edge) + np.maximum(fgf, bg_blur) * edge
    # 그레인
    g = o["match_grain"] * float(np.clip(cs["noise"] - fs["noise"], 0, 8))
    if g > 0.05:
        fgf += np.random.default_rng().normal(0, g, fgf.shape[:2])[..., None]
    a3 = a[..., None]
    return np.clip(fgf * a3 + bgf * (1 - a3), 0, 255).astype(np.uint8)


DEFAULTS = {"mode": "frameToCam", "color": 0.8, "wrap": 0.35, "wrap_radius": 14, "match_blur": 1.0,
            "match_grain": 1.0, "shadow": 0.45, "light": 0.25}


def run(cam_path, stacked_path, out_path, x=0.48, h_frac=0.88, lut=None, compare=None, opts=None, max_seconds=60):
    o = {**DEFAULTS, **(opts or {})}
    info = media.probe(stacked_path)
    fw, fh = info["width"], info["height"] // 2
    # 1) 통계(5프레임마다)
    cam_s, frm_s = {}, {}
    for i, (bg, st) in enumerate(zip(read_cover(cam_path), media.read_frames(stacked_path, fw, fh * 2))):
        if i >= max_seconds * 30:
            break
        if i % 5:
            continue
        a = st[fh:, :, 0].astype(np.float32) / 255
        cam_s[i] = stats(bg)
        frm_s[i] = stats(np.ascontiguousarray(st[:fh]), a)
    n = max(cam_s) + 1

    def series(src):
        keys = ["mean", "std"]
        out = {k: smooth_series({i: v[k] for i, v in src.items()}, n) for k in keys}
        for k in ["sharp", "noise", "dir_x"]:
            out[k] = smooth_series({i: [v[k]] for i, v in src.items()}, n)[:, 0]
        return out
    cs_all, fs_all = series(cam_s), series(frm_s)
    # 2) 합성 + 인코딩
    vf = []
    if lut:
        vf = ["-vf", f"lut3d=file='{lut}':interp=trilinear"]
    enc = media.Writer(out_path, W, H, 30, "bgr24",
                       [*vf, "-c:v", "libx264", "-crf", "18", "-preset", "medium", "-pix_fmt", "yuv420p",
                        "-movflags", "+faststart"])
    pick = None
    for i, (bg, st) in enumerate(zip(read_cover(cam_path), media.read_frames(stacked_path, fw, fh * 2))):
        if i >= n:
            break
        fg = st[:fh].astype(np.float32)
        a = st[fh:, :, 0].astype(np.float32) / 255
        fgc, ac = place(fg, a, x, h_frac)
        at = lambda s: {k: s[k][i] for k in s}
        out = composite(bg, fgc, ac, o, at(cs_all), at(fs_all))
        enc.write(out)
        if compare and i == n // 2:
            plain = np.clip(fgc * ac[..., None] + bg.astype(np.float32) * (1 - ac[..., None]), 0, 255).astype(np.uint8)
            pick = (plain, out)
    enc.close()
    if compare and pick:
        plain, out = pick
        if lut:  # 비교 이미지에도 LUT 반영(ffmpeg로 한 장 처리)
            out = apply_lut_image(out, lut)
        row = np.hstack([plain, np.full((H, 12, 3), 255, np.uint8), out])
        for t, xx in (("before", 20), ("after", W + 32)):
            cv2.putText(row, t, (xx, 60), cv2.FONT_HERSHEY_SIMPLEX, 1.6, (0, 0, 0), 6, cv2.LINE_AA)
            cv2.putText(row, t, (xx, 60), cv2.FONT_HERSHEY_SIMPLEX, 1.6, (255, 255, 255), 2, cv2.LINE_AA)
        cv2.imwrite(compare, cv2.resize(row, None, fx=0.75, fy=0.75, interpolation=cv2.INTER_AREA),
                    [cv2.IMWRITE_JPEG_QUALITY, 90])
    mid = n // 2
    return {"frames": n, "cam_mean_lab": [round(float(v), 1) for v in cs_all["mean"][mid]],
            "frame_mean_lab": [round(float(v), 1) for v in fs_all["mean"][mid]],
            "sharp_ratio": round(float(cs_all["sharp"][mid] / max(fs_all["sharp"][mid], 1e-3)), 2),
            "noise_cam": round(float(cs_all["noise"][mid]), 2), "noise_frame": round(float(fs_all["noise"][mid]), 2),
            "light_dir_x": round(float(cs_all["dir_x"][mid]), 2)}


def apply_lut_image(img, lut):
    h, w = img.shape[:2]
    p = subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-i", "-",
                        "-vf", f"lut3d=file='{lut}':interp=trilinear", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
                       input=img.tobytes(), capture_output=True, check=True)
    return np.frombuffer(p.stdout, np.uint8).reshape(h, w, 3)


def main():
    ap = argparse.ArgumentParser(description="촬영 후 서버 합성 보정")
    ap.add_argument("cam")
    ap.add_argument("stacked")
    ap.add_argument("out")
    ap.add_argument("--x", type=float, default=0.48)
    ap.add_argument("--h", type=float, default=0.88)
    ap.add_argument("--lut")
    ap.add_argument("--compare")
    ap.add_argument("--max-seconds", type=float, default=60)
    for k, v in DEFAULTS.items():
        ap.add_argument("--" + k.replace("_", "-"), type=type(v), default=v)
    a = ap.parse_args()
    opts = {k: getattr(a, k) for k in DEFAULTS}
    print(json.dumps(run(a.cam, a.stacked, a.out, a.x, a.h, a.lut, a.compare, opts, a.max_seconds), ensure_ascii=False))


if __name__ == "__main__":
    main()
