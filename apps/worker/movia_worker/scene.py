"""팬 카메라 영상을 읽어 '크리에이터가 그 자리에 같이 있는 것처럼' 놓기 위한 장면 정보를 만든다.

1) 사용자 위치: MediaPipe 사람 분할(빠름)로 매 프레임 사용자 마스크 → 발(바닥선)·머리·가운데 x·크기
2) 자동 배치: 사용자 발과 같은 바닥선에 크리에이터 발을 놓고, 키를 사용자 키에 맞추고(비율 조절 가능),
   사용자 옆 빈 쪽에 세운다. 사용자가 전신이 아니면(상반신만) 프레임 기본 배치를 쓴다.
3) 카메라 움직임: 사용자를 뺀 배경의 특징점을 프레임마다 추적(광류) → 이동·확대 누적 →
   크리에이터가 화면에 붙어 떠 있지 않고 배경과 함께 움직이게 한다.
4) 앞뒤 순서: 사용자 발이 크리에이터 발보다 아래(= 카메라에 더 가까움)이고 둘이 겹치면,
   사용자 마스크로 크리에이터를 가린다.

모든 값은 시간축으로 부드럽게 만들어 떨림이 없게 한다.
"""
import cv2
import numpy as np

from . import segment

AW, AH = 360, 640  # 분석 해상도(출력 720×1280의 절반)
MOTION_DEADBAND = 0.5  # 분석 해상도 px. 기준 프레임과 이보다 덜 다르면 추적 잡음으로 보고 기준 위치 유지
FEET_EDGE = 0.996      # 발이 이 높이(비율)보다 아래면 화면 밖으로 잘린 것으로 봄(맨 아래 몇 줄)


def _bbox(m, thr=0.5):
    ys, xs = np.where(m > thr)
    if len(ys) < 200:
        return None
    # 발 = 사람 픽셀의 아래 1% 지점(그림자·잡티에 덜 흔들리게), 머리 = 위 1%
    return {"feet": float(np.percentile(ys, 99.5)), "head": float(np.percentile(ys, 0.5)),
            "cx": float(np.median(xs)), "x0": float(np.percentile(xs, 2)), "x1": float(np.percentile(xs, 98)),
            "area": float(len(ys)) / m.size}


def _smooth(arr, sigma):
    """NaN을 보간한 뒤 가우시안 평활."""
    a = np.array(arr, np.float64)
    n = len(a)
    ok = ~np.isnan(a)
    if not ok.any():
        return a
    a = np.interp(np.arange(n), np.where(ok)[0], a[ok])
    r = int(3 * sigma)
    if r < 1 or n < 3:
        return a
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    return np.convolve(np.pad(a, r, mode="edge"), k, "valid")


class SceneAnalyzer:
    """프레임을 하나씩 넣으면(feed) 사용자 마스크·카메라 움직임을 쌓고, finish()로 배치 정보를 낸다.
    출력 크기(ow×oh)는 세로 720×1280 또는 가로 1280×720. 분석은 그 절반 해상도."""

    ow, oh, aw, ah = 720, 1280, AW, AH

    def __init__(self, keep_masks=True, out_w=720, out_h=1280):
        self.ow, self.oh, self.aw, self.ah = out_w, out_h, out_w // 2, out_h // 2
        # MediaPipe(빠름, 0.13초/프레임)가 안 되는 환경(GL 라이브러리 없음 등)이면 u2net_human_seg로 5프레임마다
        try:
            self.seg, self.stride = segment.MediaPipeSeg(), 1
        except Exception:
            self.seg, self.stride = segment.make("u2h"), 5
        self.last = None
        self.keep = keep_masks
        self.masks = []      # 프레임별 사용자 마스크(AW×AH, uint8 0~255)
        self.boxes = []      # 프레임별 bbox 또는 None
        # 프레임별 절대 변환 (s, dx, dy): 첫 프레임 좌표 p0 → 이 프레임 좌표 = s·p0 + (dx, dy) (분석 해상도)
        # 앞 프레임끼리 이어 붙이면 작은 오차가 쌓여 고정 카메라에서도 크리에이터가 끌려가므로,
        # 기준 프레임과 직접 비교하고 배경이 많이 바뀌었을 때만 기준을 새로 잡는다.
        self.abs = []
        self.ref = self.ref_pts = None
        self.ref_abs = (1.0, 0.0, 0.0)
        self.prev = self.prev_mask = None
        self.prev_abs = (1.0, 0.0, 0.0)

    def close(self):
        if hasattr(self.seg, "close"):
            self.seg.close()

    def feed(self, bgr):
        small = cv2.resize(bgr, (self.aw, self.ah), interpolation=cv2.INTER_AREA)
        if self.last is None or len(self.boxes) % self.stride == 0:
            m = cv2.GaussianBlur(self.seg(small).astype(np.float32), (0, 0), 1.0)
            self.last = m
        else:
            m = self.last
        self.boxes.append(_bbox(m))
        if self.keep:
            self.masks.append((np.clip(m, 0, 1) * 255).astype(np.uint8))
        g = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        a = self._track(g, m)
        self.abs.append(a)
        self.prev, self.prev_mask, self.prev_abs = g, m, a

    def _set_ref(self, g, m, a):
        bgmask = (cv2.dilate((m > 0.3).astype(np.uint8), np.ones((15, 15), np.uint8)) == 0).astype(np.uint8) * 255
        self.ref, self.ref_abs = g, a
        self.ref_pts = cv2.goodFeaturesToTrack(g, maxCorners=300, qualityLevel=0.01, minDistance=8, mask=bgmask)

    def _estimate(self, g):
        """기준 프레임 → 현재 프레임 배경 변환 (s, dx, dy). 믿을 수 없으면 None."""
        pts = self.ref_pts
        if pts is None or len(pts) < 12:
            return None
        nxt, st, _ = cv2.calcOpticalFlowPyrLK(self.ref, g, pts, None, winSize=(21, 21), maxLevel=3)
        good = st.reshape(-1) == 1
        if good.sum() < 12:
            return None
        M, inl = cv2.estimateAffinePartial2D(pts[good], nxt[good], method=cv2.RANSAC, ransacReprojThreshold=2.0)
        if M is None or inl is None or inl.sum() < max(10, 0.4 * good.sum()):
            return None
        s = float(np.sqrt(M[0, 0] ** 2 + M[1, 0] ** 2))
        dx, dy = float(M[0, 2]), float(M[1, 2])
        if abs(dx) > self.aw * 0.35 or abs(dy) > self.ah * 0.35 or not 0.8 < s < 1.25:
            return None
        return s, dx, dy

    def _track(self, g, m):
        if self.ref is None:
            self._set_ref(g, m, (1.0, 0.0, 0.0))
            return (1.0, 0.0, 0.0)
        e = self._estimate(g)
        if e is None and self.prev is not None:
            # 기준과 너무 달라짐(크게 이동·가림) → 직전 프레임을 새 기준으로
            self._set_ref(self.prev, self.prev_mask, self.prev_abs)
            e = self._estimate(g)
        if e is None:
            return self.prev_abs  # 이번 프레임은 알 수 없으면 직전 위치 유지
        s, dx, dy = e
        if abs(dx) < MOTION_DEADBAND and abs(dy) < MOTION_DEADBAND and abs(s - 1) < 0.003:
            return self.ref_abs  # 기준과 거의 같음 = 추적 잡음
        rs, rdx, rdy = self.ref_abs
        return (s * rs, s * rdx + dx, s * rdy + dy)

    def finish(self, body_aspect, layout=None, height_ratio=0.95, track=True, side="auto", placement=None):
        """배치 계획: 프레임마다 크리에이터 발 가운데 (x, y)와 키(px), 출력 좌표(ow×oh).

        body_aspect = 크리에이터 몸의 가로/세로(알파 bbox 중앙값, 팔 벌림 포함). layout = 서버 Frame.layout(x, y, scale, mirror) 기본값.
        placement = 사용자가 촬영 화면에서 끌어 놓은 배치 {x: 발 가운데 0~1, y: 발 0~1, scale?: 키/화면 높이, mirror?}.
          scale을 주면 그대로(미리보기와 결과가 같게), 비우면 원근으로 키를 정함(뒤로 갈수록 작게).
        """
        n = len(self.boxes)
        ow, oh, ah = self.ow, self.oh, self.ah
        sx, sy = ow / self.aw, oh / ah
        lay = {"x": 0.5, "y": 0.54, "scale": 0.86, **(layout or {})}
        # 처음 3초에서 사용자 전신이 보이는지
        early = [b for b in self.boxes[: min(n, 90)] if b]
        full = [b for b in early if b["feet"] < ah * FEET_EDGE and b["head"] > ah * 0.01 and (b["feet"] - b["head"]) > ah * 0.3]
        has_user = len(full) >= max(5, len(early) // 3)
        mode = "manual" if placement else ("auto" if has_user else "layout")
        horizon = None
        if has_user:
            u_feet = float(np.median([b["feet"] for b in full])) * sy
            u_h = float(np.median([b["feet"] - b["head"] for b in full])) * sy
            # 지평선: 평평한 바닥이면 '카메라 높이'에 해당하는 몸 지점이 지평선에 놓임.
            # 폰을 가슴 높이(사람 키의 약 0.75)에 둔다고 보고 추정. 그 위치 사람 키 ∝ (발 y − 지평선 y)
            horizon = u_feet - 0.75 * u_h
        if mode == "manual":
            cx = ow * float(np.clip(placement.get("x", 0.5), -0.2, 1.2))
            fy = oh * float(np.clip(placement.get("y", 0.95), 0.3, 1.2))
            if placement.get("scale"):
                ch = oh * float(np.clip(placement["scale"], 0.15, 1.5))
            elif horizon is not None and fy > horizon + 20:
                ch = float(np.clip(u_h * height_ratio * (fy - horizon) / max(u_feet - horizon, 1), oh * 0.15, oh * 1.5))
            else:
                ch = oh * float(lay["scale"])
            base = (cx, fy, ch)
            if "mirror" in placement:
                lay["mirror"] = bool(placement["mirror"])
        elif mode == "auto":
            feet = float(np.median([b["feet"] for b in full])) * sy
            uh = float(np.median([b["feet"] - b["head"] for b in full])) * sy
            ucx = float(np.median([b["cx"] for b in full])) * sx
            uw = float(np.median([b["x1"] - b["x0"] for b in full])) * sx
            ch = float(np.clip(uh * height_ratio, oh * 0.35, oh * 0.98))
            cw = ch * body_aspect
            # 사용자 옆 빈 쪽(공간이 더 넓은 쪽), 두 사람 사이 간격 = 몸 너비의 0.2
            gap = 0.2 * max(uw, cw)
            room_r, room_l = ow - (ucx + uw / 2), ucx - uw / 2
            right = room_r >= room_l if side not in ("left", "right") else side == "right"
            cx = ucx + (uw / 2 + gap + cw / 2) * (1 if right else -1)
            # 크리에이터 몸 전체가 화면 안에 들어오게(공간이 좁으면 팬과 겹치고, 겹친 곳은 아래 앞뒤 순서로 처리)
            cx = float(np.clip(cx, cw * 0.55, ow - cw * 0.55))
            base = (cx, feet, ch)
        else:
            # Frame.layout은 몸 '가운데' 좌표(x, y)와 키 비율(scale). 여기서는 발 위치가 필요하므로 가운데 + 키/2,
            # 그리고 발이 화면 아래 끝을 넘지 않게(머리가 잘리면 키를 줄여서) 맞춘다.
            ch = oh * float(np.clip(lay["scale"], 0.3, 0.95))
            fy = min(oh * float(lay["y"]) + ch / 2, oh * 0.97)
            ch = min(ch, fy - oh * 0.03)
            base = (ow * float(lay["x"]), fy, ch)
        # 카메라 움직임 누적(배경 기준 '세계' 좌표에 크리에이터를 고정)
        cx, fy, ch = base
        xs, ys, hs = [], [], []
        for s, dx, dy in (self.abs if track else [(1.0, 0.0, 0.0)] * n):
            # 첫 프레임 좌표의 크리에이터 발 (cx, fy)를 이 프레임 좌표로(분석 → 출력 해상도)
            xs.append(s * cx + dx * sx)
            ys.append(s * fy + dy * sy)
            hs.append(ch * s)
        # 너무 멀리 끌려가지 않게(화면 밖으로 사라짐 방지) + 평활
        xs = np.clip(_smooth(xs, 2.0), -0.2 * ow, 1.2 * ow)
        ys = np.clip(_smooth(ys, 2.0), 0.4 * oh, 1.15 * oh)
        hs = np.clip(_smooth(hs, 3.0), 0.3 * oh, 1.2 * oh)
        user_feet = _smooth([b["feet"] * sy if b else np.nan for b in self.boxes], 2.0)
        return {"mode": mode, "x": xs, "y": ys, "h": hs, "user_feet": user_feet, "n": n,
                "mirror": bool(lay.get("mirror", False)), "horizon": horizon,
                # 시작 배치(0~1): 프론트 미리보기와 맞춰 보거나 사용자가 이어서 조절할 때 씀
                "start": {"x": round(float(xs[0]) / ow, 4), "y": round(float(ys[0]) / oh, 4), "scale": round(float(hs[0]) / oh, 4)}}

    def user_mask(self, i, w=None, h=None):
        if not self.keep or i >= len(self.masks):
            return None
        w, h = w or self.ow, h or self.oh
        return cv2.resize(self.masks[i], (w, h), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0


def creator_ref(samples, frame_h):
    """크리에이터 클립 전체의 기준: 바닥에 닿은 발(아래쪽 75백분위), 몸 높이 중앙값, 가운데 x 중앙값(프레임 좌표).
    프레임마다 다시 재지 않으므로 점프하면 실제로 떠오르고, 머리가 잠깐 잘려도 크기가 튀지 않는다."""
    if not samples:
        return {"feet": frame_h - 1, "body": frame_h * 0.9, "cx": None}
    bots = np.array([b for b, _, _ in samples], np.float32)
    tops = np.array([t for _, t, _ in samples], np.float32)
    cxs = np.array([c for _, _, c in samples], np.float32)
    feet = float(np.percentile(bots, 75))
    return {"feet": feet, "body": float(max(np.median(bots - tops), 1)), "cx": float(np.median(cxs))}


def place_at(fg, a, cx, feet_y, height, mirror=False, ref=None, w=720, h=1280):
    """크리에이터 프레임(fg, a)을 '바닥 발' 가운데 (cx, feet_y)·키 height(px)로 놓는다. 기준(ref)은 클립 전체 값."""
    if ref is None:
        ys = np.where(a.max(1) > 0.5)[0]
        top, bot = (int(ys.min()), int(ys.max())) if len(ys) else (0, a.shape[0] - 1)
        cols0 = np.where(a.max(0) > 0.5)[0]
        ref = {"feet": bot, "body": max(bot - top, 1), "cx": float(cols0.mean()) if len(cols0) else a.shape[1] / 2}
    scale = height / ref["body"]
    bw, bh = max(int(fg.shape[1] * scale), 1), max(int(fg.shape[0] * scale), 1)
    fgs = cv2.resize(fg, (bw, bh), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
    as_ = cv2.resize(a, (bw, bh), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
    fcx = (ref["cx"] if ref["cx"] is not None else fg.shape[1] / 2) * scale
    if mirror:
        fgs, as_ = fgs[:, ::-1], as_[:, ::-1]
        fcx = bw - fcx
    x0 = int(round(cx - fcx))
    y0 = int(round(feet_y - ref["feet"] * scale))
    canvas_c = np.zeros((h, w, 3), np.float32)
    canvas_a = np.zeros((h, w), np.float32)
    xs, ys_ = max(x0, 0), max(y0, 0)
    xe, ye = min(x0 + bw, w), min(y0 + bh, h)
    if xe > xs and ye > ys_:
        canvas_c[ys_:ye, xs:xe] = fgs[ys_ - y0:ye - y0, xs - x0:xe - x0]
        canvas_a[ys_:ye, xs:xe] = as_[ys_ - y0:ye - y0, xs - x0:xe - x0]
    return canvas_c, canvas_a


def occlude(ca, um, user_feet, creator_feet, margin=-4.0):
    """사용자가 더 가까우면(발이 더 아래) 겹친 곳에서 사용자가 크리에이터를 가린다."""
    if um is None or np.isnan(user_feet) or user_feet < creator_feet + margin:
        return ca
    soft = cv2.GaussianBlur(um, (0, 0), 1.5)
    return ca * (1 - np.clip((soft - 0.35) / 0.4, 0, 1))
