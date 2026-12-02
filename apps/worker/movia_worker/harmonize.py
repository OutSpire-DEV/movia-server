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
import os
import subprocess
import tempfile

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
    return {"mean": m, "std": sd, "sharp": sharp, "noise": noise, "dir_x": dir_x, **light_stats(L, wgt)}


def light_stats(L, wgt):
    """빛 정보: 밝기 분포(L 5·50·95%), 조명색(가장 무채색인 1/4 픽셀의 평균 a·b), 채도(크로마 75%)."""
    sel = L[wgt > 0.5] if (wgt > 0.5).sum() > 200 else L
    mid = sel[(sel[:, 0] > 8) & (sel[:, 0] < 97)]
    if len(mid) < 100:
        mid = sel
    chroma = np.hypot(mid[:, 1], mid[:, 2])
    neutral = mid[chroma <= np.percentile(chroma, 25)]
    return {"p": np.percentile(sel[:, 0], [5, 50, 95]).astype(np.float32),
            "bw": np.percentile(sel[:, 0], [2, 97]).astype(np.float32),
            "cast": neutral[:, 1:].mean(0).astype(np.float32),
            "chroma": float(np.percentile(chroma, 75))}


def _Y(L):
    """CIE L*(0~100) → 선형 밝기 Y(0~1)."""
    L = np.asarray(L, np.float32)
    return np.where(L > 8, ((L + 16) / 116) ** 3, L / 903.3)


def _Lstar(Y):
    Y = np.maximum(np.asarray(Y, np.float32), 0)
    return np.where(Y > 0.008856, 116 * np.cbrt(Y) - 16, Y * 903.3)


def grade(bgr, src, scene, person, amt, cast_amt=1.0, max_cast=25.0):
    """크리에이터를 팬 장면의 빛(날씨·조명·배경)에 맞춘다. 옷 고유 색·밝기 관계는 남기고 '빛'만 바꾼다.
    - 노출: 선형 빛에서 곱하기 하나. 크리에이터의 흰색(밝은 옷·피부 하이라이트, 97%)을 장면의 밝은 면(95%)에 맞춤
      (예전처럼 팬 옷의 중간 밝기에 맞추면 팬이 회색 옷이면 크리에이터 검은 바지가 회색으로 뜨고, 검은 옷이면 너무 어두워짐)
    - 검은 수준: 장면의 가장 어두운 곳(2%) — 안개·렌즈 번짐으로 뜬 검은색을 크리에이터도 똑같이 받음(밝은 곳엔 거의 영향 없음)
    - 빛 색(화이트밸런스): 무채색에 가까운 픽셀의 평균 색 = 조명색. 크리에이터 쪽 조명색 → 장면 조명색으로 옮김
    - 채도: 밝기가 바뀐 만큼 함께(어두워지면 덜 쨍하게) + 팬 몸과의 비율을 약하게(0.8~1.2)"""
    if amt <= 0:
        return bgr.astype(np.float32)
    L = lab(bgr)
    s_lo, s_hi = (float(v) for v in src.get("bw", (src["p"][0], src["p"][2])))
    t_lo, _ = (float(v) for v in scene.get("bw", (scene["p"][0], scene["p"][2])))
    t_hi = float(scene["p"][2])
    y_white = float(_Y(np.clip(t_hi * 0.98, 35, 98)))
    gain = float(np.clip(y_white / max(float(_Y(max(s_hi, 60))), 1e-4), 0.2, 1.3))
    offset = max(float(_Y(t_lo)) - float(_Y(s_lo)) * gain, 0.0)
    y = _Y(L[..., 0]) * gain
    y = y + offset * (1 - np.clip(y / max(y_white, 1e-4), 0, 1))
    L0 = L[..., 0].copy()
    L[..., 0] = _Lstar(y)
    ratio = np.clip(L[..., 0] / np.maximum(L0, 1.0), 0.55, 1.25)[..., None]
    shift = (np.asarray(scene["cast"], np.float32) - np.asarray(src["cast"], np.float32)) * cast_amt
    norm = float(np.linalg.norm(shift))
    if norm > max_cast:
        shift *= max_cast / norm
    neutral = np.asarray(src["cast"], np.float32) + shift
    sat = float(np.clip((person["chroma"] / max(src["chroma"], 1e-3)) ** 0.35, 0.8, 1.2))
    L[..., 1:] = neutral + (L[..., 1:] + shift - neutral) * sat * ratio
    return bgr.astype(np.float32) * (1 - amt) + unlab(L) * amt


def fan_shadow(bg, um, light_x=0.0):
    """팬의 그림자 방향·길이·진하기를 잰다(발에서 바닥 방향으로 광선을 쏴서 가장 어두운 쪽).
    돌려줌: {"dx","dy"(키 1당 그림자 끝 이동, 화면 px 비율), "dark"(0~1)} 또는 None(그림자가 뚜렷하지 않음)."""
    m = um > 0.5
    ys, xs = np.where(m)
    if len(ys) < 500:
        return None
    fy, top = float(np.percentile(ys, 99.5)), float(np.percentile(ys, 0.5))
    hgt = fy - top
    if hgt < 60 or fy > bg.shape[0] - 4:
        return None
    fx = float(np.median(xs[ys > fy - hgt * 0.06]))
    g = cv2.GaussianBlur(cv2.cvtColor(bg, cv2.COLOR_BGR2GRAY).astype(np.float32), (0, 0), 3)
    dil = cv2.dilate(m.astype(np.uint8), np.ones((15, 15), np.uint8)) > 0
    hh, ww = g.shape
    rs = np.linspace(0.1, 0.8, 15) * hgt
    wr = np.linspace(1.0, 0.3, 15)  # 발에 가까운 쪽을 더 봄(그림자는 발에 붙어 있음)
    angs = np.deg2rad(np.arange(0, 360, 10))
    if abs(light_x) > 0.3:  # 빛이 한쪽에서 오면 그림자는 반대쪽으로만
        angs = angs[np.cos(angs) * np.sign(light_x) <= 0.2]
    vals, rays = [], []
    for t in angs:
        vx, vy = np.cos(t), np.sin(t) * 0.45  # 바닥은 원근으로 세로가 눌려 보임
        px, py = (fx + vx * rs).astype(int), (fy + vy * rs).astype(int)
        ok = (px >= 0) & (px < ww) & (py >= 0) & (py < hh)
        idx = np.where(ok)[0]
        ok[idx] = ~dil[py[idx], px[idx]]
        rays.append((vx, vy, px, py, ok))
        vals.append(float((g[py[ok], px[ok]] * wr[ok]).sum() / wr[ok].sum()) if ok.sum() >= 6 else np.nan)
    vals = np.array(vals)
    if np.isnan(vals).all():
        return None
    ref = float(np.nanmedian(vals))
    i = int(np.nanargmin(vals))
    dark = 1 - vals[i] / max(ref, 1.0)
    if dark < 0.12:
        return None
    vx, vy, px, py, ok = rays[i]
    lo = g[py[ok], px[ok]] < ref * (1 - dark * 0.5)
    length = float(rs[ok][lo].max() / hgt) if lo.any() else 0.3
    length = float(np.clip(length, 0.25, 1.2))
    return {"dx": vx * length, "dy": vy * length, "dark": float(min(dark, 0.7))}


def shadow_map(ac, ground_y, h_px, shp, contact=0.35):
    """크리에이터 그림자(0~1 진하기 지도). 바닥(ground_y) 기준으로 그림 — 점프해도 그림자는 바닥에 남는다.
    shp = fan_shadow 결과(팬 그림자 방향·길이·진하기). 없으면 발밑 접촉 그림자만."""
    hh, ww = ac.shape
    out = np.zeros_like(ac)
    ys, xs = np.where(ac > 0.5)
    if not len(ys):
        return out
    lift = max(ground_y - float(ys.max()), 0.0)
    if shp is not None:
        dx, dy = shp["dx"], shp["dy"]
        dy = float(np.sign(dy or 1) * max(abs(dy), 0.1))
        M = np.float32([[1, -dx, dx * ground_y], [0, -dy, ground_y + dy * ground_y]])
        cast = cv2.warpAffine(ac, M, (ww, hh), flags=cv2.INTER_LINEAR, borderValue=0)
        cast = cv2.GaussianBlur(cast, (0, 0), 4 + 0.03 * h_px)  # 바닥 그림자는 실루엣이 또렷하지 않게
        out = np.maximum(out, cast * shp["dark"] * 0.7)
    # 접촉 그림자: 발밑 부드러운 타원(떠오르면 옅어짐)
    near = xs[ys > ys.max() - max(h_px * 0.04, 4)]
    fx = float(near.mean()) if len(near) else float(xs.mean())
    sp = max(float(np.percentile(xs, 95) - np.percentile(xs, 5)), 20) * 0.45
    y0, y1 = int(max(ground_y - h_px * 0.06, 0)), int(min(ground_y + h_px * 0.06, hh))
    x0, x1 = int(max(fx - sp * 2.5, 0)), int(min(fx + sp * 2.5, ww))
    if y1 > y0 and x1 > x0:
        yy, xx = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        d = ((xx - fx) / sp) ** 2 + ((yy - ground_y) / max(h_px * 0.018, 2)) ** 2
        c = np.exp(-d * 1.4) * contact * float(np.exp(-lift / max(h_px * 0.08, 1)))
        out[y0:y1, x0:x1] = np.maximum(out[y0:y1, x0:x1], c)
    return out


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


def composite(bg, fg, a, o, cs, fs, cp=None):
    """한 프레임 보정 합성. cs/fs = 이 프레임 시점의 카메라/프레임 통계.
    크리에이터 주변(알파 bbox + 라이트 랩·그림자 여유)만 계산해서 빠르게 한다(전체 화면 대비 3~5배)."""
    mode, amt = o["mode"], o["color"]
    if mode in ("camToFrame", "middle"):
        return _composite_full(bg, fg, a, o, cs, fs, cp=cp)
    ys, xs = np.where(a > 0.003)
    if not len(ys):
        return bg
    pad = int(o["wrap_radius"] * 2 + 8)
    span = max(int((xs.max() - xs.min()) * 0.7), 40)
    y0, y1 = max(int(ys.min()) - pad, 0), min(int(ys.max()) + int(H * 0.06) + pad, H)
    x0, x1 = max(int(xs.min()) - max(pad, span // 2), 0), min(int(xs.max()) + max(pad, span // 2) + 1, W)
    out = bg.copy()
    out[y0:y1, x0:x1] = _composite_full(bg[y0:y1, x0:x1], fg[y0:y1, x0:x1], a[y0:y1, x0:x1], o, cs, fs, full_w=W, cp=cp)
    return out


def _composite_full(bg, fg, a, o, cs, fs, full_w=None, cp=None):
    """영역(bg·fg·a 같은 크기) 하나를 합성. full_w = 조명 기울기용 전체 폭(영역이면 W)."""
    h, w = a.shape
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
        fgf = grade(fg8, fs, cs, cp or cs, amt)
    elif mode == "middle":
        fgf = transfer(fg8, fs, mid, amt)
    else:
        fgf = fg.astype(np.float32)
    # 조명 방향(가로만, 대략)
    if o["light"] > 0 and a.max() > 0:
        cols = np.where(a.max(0) > 0.5)[0]
        if len(cols):
            cx, half = cols.mean(), max((cols.max() - cols.min()) / 2, 1)
            ramp = np.clip((np.arange(w) - cx) / half, -1, 1)[None, :, None]
            fgf *= 1 + o["light"] * 0.2 * ramp * cs["dir_x"]
    # 접지 그림자(발밑 타원, 빛이 오는 반대쪽으로 조금 밀림)
    if o["shadow"] > 0:
        yy_, xx_ = np.where(a > 0.5)
        if len(yy_):
            fy = yy_.max()
            fx = xx_[yy_ >= fy - 4].mean() - cs["dir_x"] * 12
            sp = max(xx_.max() - xx_.min(), 40) * 0.6
            yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
            d = ((xx - fx) / sp) ** 2 + ((yy - fy) / (H * 0.022)) ** 2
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


DEFAULTS = {"mode": "frameToCam", "color": 0.9, "wrap": 0.35, "wrap_radius": 14, "match_blur": 1.0,
            "match_grain": 1.0, "shadow": 0.45, "light": 0.25}


def loop_frames(stacked_path, fw, fh2, skip=0):
    """프레임 영상이 카메라보다 짧으면 처음부터 다시(안무 반복). 길면 카메라 길이에서 끝남.
    skip = 앞에서 건너뛸 프레임 수(촬영을 안무 중간부터 시작했을 때 박자 맞춤)."""
    while True:
        got = False
        for f in media.read_frames(stacked_path, fw, fh2):
            got = True
            if skip > 0:
                skip -= 1
                continue
            yield f
        if not got:
            return


def draw_watermark(img, text="MOVIA"):
    """오른쪽 아래 반투명 워터마크(무료 영상). Reels·Shorts에 다시 올려도 어디서 만들었는지 보이게(성장 고리).
    워터마크 없는 저장은 프리미엄 혜택으로 남겨 둔다."""
    h, w = img.shape[:2]
    s = w / 720
    font, scale, th = cv2.FONT_HERSHEY_DUPLEX, 0.95 * s, max(1, int(round(2 * s)))
    (tw, _), _ = cv2.getTextSize(text, font, scale, th)
    x, y = w - tw - int(28 * s), h - int(40 * s)
    layer = img.copy()
    cv2.putText(layer, text, (x + 2, y + 2), font, scale, (0, 0, 0), th + 2, cv2.LINE_AA)
    cv2.putText(layer, text, (x, y), font, scale, (255, 255, 255), th, cv2.LINE_AA)
    return cv2.addWeighted(layer, 0.75, img, 0.25, 0)


def box_to_feet(pl, cref, fw, fh):
    """촬영 화면의 프레임 박스(가운데 x, 아래 y, 높이 — 캔버스 비율) → 크리에이터 발 가운데·발 높이·몸 키.
    박스는 프레임 영상(fw×fh) 전체이고 크리에이터는 그 안의 일부이므로, 클립 전체 기준(cref)으로 옮긴다.
    W·H는 이번 합성의 출력 크기(세로·가로)."""
    box_h = float(pl.get("scale") or 0.9) * H
    box_w = box_h * fw / fh
    left, top = float(pl["x"]) * W - box_w / 2, float(pl["y"]) * H - box_h
    cx = left + box_w * ((cref.get("cx") or fw / 2) / fw)
    feet = top + box_h * (cref["feet"] / fh)
    body = box_h * (cref["body"] / fh)
    out = {"x": cx / W, "y": feet / H, "scale": body / H}
    if "mirror" in pl:
        out["mirror"] = bool(pl["mirror"])
        if pl["mirror"] and cref.get("cx") is not None:  # 반전하면 박스 안 위치도 좌우가 바뀜
            out["x"] = (left + box_w * (1 - cref["cx"] / fw)) / W
    return out


def run(cam_path, stacked_path, out_path, x=0.48, h_frac=0.88, lut=None, compare=None, opts=None, max_seconds=60,
        scene=True, layout=None, height_ratio=1.05, track=True, occlusion=True, audio=True, progress=None,
        side="auto", frame_offset_ms=0, placement=None, watermark=None, orientation="auto"):
    """scene=True: 사용자 위치·카메라 움직임·앞뒤 순서를 분석해 '같이 있는 것처럼' 놓음(scene.py).
    scene=False: 예전처럼 고정 위치(x = 왼쪽 끝 비율, h_frac = 키 비율).
    orientation: auto(카메라 영상 방향 그대로) · portrait(720×1280) · landscape(1280×720).
      가로로 찍은 영상은 가로로 내보낸다 — 세로로 자르면 크리에이터가 설 옆 공간이 사라지므로."""
    global W, H
    if orientation == "auto":
        cw_, ch_ = media.display_size(cam_path)
        orientation = "landscape" if cw_ > ch_ else "portrait"
    W, H = (1280, 720) if orientation == "landscape" else (720, 1280)
    o = {**DEFAULTS, **(opts or {})}
    info = media.probe(stacked_path)
    fw, fh = info["width"], info["height"] // 2
    an = None
    if scene:
        from .scene import SceneAnalyzer
        an = SceneAnalyzer(keep_masks=occlusion, out_w=W, out_h=H)
    # 1) 통계(5프레임마다) + 장면 분석(매 프레임)
    cam_s, frm_s, per_s = {}, {}, {}
    shadows = []
    aspects, ref_samples = [], []
    total = int(max_seconds * 30)
    skip = int(round(frame_offset_ms / 1000 * 30))
    for i, (bg, st) in enumerate(zip(read_cover(cam_path, W, H), loop_frames(stacked_path, fw, fh * 2, skip))):
        if i >= total:
            break
        if an:
            an.feed(bg)
        if progress and i % 30 == 0:
            progress(min(45, int(45 * i / max(total, 1))))
        if i % 5:
            continue
        a = st[fh:, :, 0].astype(np.float32) / 255
        yy, xx = np.where(a > 0.5)
        if len(yy) > 200:
            aspects.append((np.percentile(xx, 98) - np.percentile(xx, 2)) / max(yy.max() - yy.min(), 1))
            ref_samples.append((float(yy.max()), float(yy.min()), float(np.median(xx))))
        cam_s[i] = stats(bg)
        frm_s[i] = stats(np.ascontiguousarray(st[:fh]), a)
        # 팬 몸(같은 빛을 받는 사람)의 밝기·채도. 사람을 못 찾으면 화면 전체 값
        um = an.masks[-1] if an is not None and an.keep and an.masks else None
        if um is not None and (um > 128).mean() > 0.01:
            umf = cv2.resize(um, (W, H)).astype(np.float32) / 255
            per_s[i] = stats(bg, umf)
            if i % 15 == 0:
                shadows.append(fan_shadow(bg, umf, cam_s[i]["dir_x"]))
        else:
            per_s[i] = cam_s[i]
    n = max(cam_s) + 1

    def series(src):
        keys = ["mean", "std", "p", "cast", "bw"]
        out = {k: smooth_series({i: v[k] for i, v in src.items()}, n) for k in keys}
        for k in ["sharp", "noise", "dir_x", "chroma"]:
            out[k] = smooth_series({i: [v[k]] for i, v in src.items()}, n)[:, 0]
        return out
    cs_all, fs_all, ps_all = series(cam_s), series(frm_s), series(per_s)
    # 팬 그림자: 절반 이상에서 보이면 방향·길이·진하기의 중앙값(흔들림 없이 하나로)
    seen = [s_ for s_ in shadows if s_]
    shp = None
    if o["shadow"] > 0 and seen and len(seen) >= max(2, len(shadows) // 2):
        shp = {k: float(np.median([s_[k] for s_ in seen])) for k in ("dx", "dy", "dark")}
        shp["dark"] *= o["shadow"] / DEFAULTS["shadow"]
    plan = None
    if an:
        an.close()
        from .scene import creator_ref
        cref = creator_ref(ref_samples, fh)
        if placement and placement.get("box"):
            placement = box_to_feet(placement, cref, fw, fh)
        plan = an.finish(float(np.median(aspects)) if aspects else 0.35, layout=layout, height_ratio=height_ratio, track=track, side=side, placement=placement)
    # 2) 합성 + 인코딩(소리는 뒤에 카메라 원본에서 붙임)
    vf = []
    if lut:
        vf = ["-vf", f"lut3d=file='{lut}':interp=trilinear"]
    has_audio = audio and media.probe(cam_path).get("audio", False)
    video_out = out_path if not has_audio else os.path.join(tempfile.mkdtemp(prefix="movia_mux_"), "v.mp4")
    enc = media.Writer(video_out, W, H, 30, "bgr24",
                       [*vf, "-c:v", "libx264", "-crf", "18", "-preset", "medium", "-pix_fmt", "yuv420p",
                        "-movflags", "+faststart"])
    pick = None
    live = None  # 크리에이터 쪽 빛(밝기·조명색·채도)은 매 프레임 다시 잰다(무대 조명처럼 원본 빛이 바뀌어도 따라가게)
    for i, (bg, st) in enumerate(zip(read_cover(cam_path, W, H), loop_frames(stacked_path, fw, fh * 2, skip))):
        if i >= n:
            break
        fg = st[:fh].astype(np.float32)
        a = st[fh:, :, 0].astype(np.float32) / 255
        sm = cv2.resize(np.ascontiguousarray(st[:fh]), (fw // 4, fh // 4), interpolation=cv2.INTER_AREA)
        sa = cv2.resize(a, (fw // 4, fh // 4), interpolation=cv2.INTER_AREA)
        if (sa > 0.5).sum() > 200:
            now = light_stats(lab(sm).reshape(-1, 3), sa.reshape(-1))
            live = now if live is None else {k: 0.5 * np.asarray(live[k]) + 0.5 * np.asarray(now[k]) for k in now}
        if plan:
            from .scene import occlude, place_at
            fgc, ac = place_at(fg, a, plan["x"][i], plan["y"][i], plan["h"][i], plan["mirror"], ref=cref, w=W, h=H)
            um_i = an.user_mask(i) if occlusion else None
            if o["shadow"] > 0:
                sm_ = shadow_map(ac, float(plan["y"][i]), float(plan["h"][i]), shp, contact=0.3 * o["shadow"] / DEFAULTS["shadow"])
                if um_i is not None:
                    sm_ *= 1 - np.clip(um_i * 1.5, 0, 1)  # 팬 몸에는 안 드리움
                bg = np.clip(bg.astype(np.float32) * (1 - sm_[..., None]), 0, 255).astype(np.uint8)
            if occlusion:
                ac = occlude(ac, um_i, plan["user_feet"][i], plan["y"][i])
        else:
            fgc, ac = place(fg, a, x, h_frac)
        if progress and i % 30 == 0:
            progress(45 + min(50, int(50 * i / max(n, 1))))
        at = lambda s: {k: s[k][i] for k in s}
        fs_i = at(fs_all)
        if live is not None:
            fs_i.update(p=live["p"], bw=live["bw"], cast=live["cast"], chroma=float(live["chroma"]))
        out = composite(bg, fgc, ac, {**o, "shadow": 0.0} if plan else o, at(cs_all), fs_i, at(ps_all))
        if watermark:
            out = draw_watermark(out, watermark)
        enc.write(out)
        if compare and i == n // 2:
            plain = np.clip(fgc * ac[..., None] + bg.astype(np.float32) * (1 - ac[..., None]), 0, 255).astype(np.uint8)
            pick = (plain, out)
    enc.close()
    if has_audio:
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", video_out, "-i", cam_path, "-map", "0:v", "-map", "1:a:0",
                        "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", out_path], check=True)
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
    return {"frames": n, "orientation": "landscape" if W > H else "portrait", "size": [W, H], "cam_mean_lab": [round(float(v), 1) for v in cs_all["mean"][mid]],
            "frame_mean_lab": [round(float(v), 1) for v in fs_all["mean"][mid]],
            "sharp_ratio": round(float(cs_all["sharp"][mid] / max(fs_all["sharp"][mid], 1e-3)), 2),
            "noise_cam": round(float(cs_all["noise"][mid]), 2), "noise_frame": round(float(fs_all["noise"][mid]), 2),
            "light_dir_x": round(float(cs_all["dir_x"][mid]), 2),
            "shadow": {k: round(v, 3) for k, v in shp.items()} if shp else None,
            "placement": plan["mode"] if plan else "fixed", "audio": bool(has_audio),
            "start": plan["start"] if plan else None,
            "horizon_y": round(float(plan["horizon"]) / H, 4) if plan and plan.get("horizon") is not None else None,
            "camera_shift_px": [round(float(plan["x"][-1] - plan["x"][0]), 1), round(float(plan["y"][-1] - plan["y"][0]), 1)] if plan else None}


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
    ap.add_argument("--no-scene", action="store_true", help="자동 배치·추적·가림 끄기(고정 위치)")
    ap.add_argument("--place", help="사용자 배치 x,y[,scale] (0~1, 발 가운데·발 높이·키)")
    ap.add_argument("--height-ratio", type=float, default=1.05, help="크리에이터 키 / 사용자 키")
    for k, v in DEFAULTS.items():
        ap.add_argument("--" + k.replace("_", "-"), type=type(v), default=v)
    a = ap.parse_args()
    opts = {k: getattr(a, k) for k in DEFAULTS}
    print(json.dumps(run(a.cam, a.stacked, a.out, a.x, a.h, a.lut, a.compare, opts, a.max_seconds,
                         scene=not a.no_scene, height_ratio=a.height_ratio,
                         placement=dict(zip(("x", "y", "scale"), map(float, a.place.split(",")))) if a.place else None), ensure_ascii=False))


if __name__ == "__main__":
    main()
