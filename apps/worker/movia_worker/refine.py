"""거친 사람 마스크를 '예쁜' 알파로 다듬는다.

순서: 큰 덩어리만 남기기 → 시간 평활화(움직임 따라 가중) → 가이디드 필터(원본 경계에 맞춤)
→ 대비 곡선(반투명 안개 제거) → 1~2px 깃털 → 가장자리 색 정리(배경색 번짐 제거)
"""
import cv2
import numpy as np


def keep_people(m, min_ratio=0.15):
    """노이즈 덩어리를 지우고, 가장 큰 사람의 15% 이상인 덩어리만 남긴다(구멍은 메움)."""
    hard = (m > 0.5).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(hard, 8)
    if n <= 1:
        return m * 0
    areas = stats[1:, cv2.CC_STAT_AREA]
    keep = np.zeros(n, bool)
    keep[1:] = areas >= areas.max() * min_ratio
    region = keep[lab].astype(np.uint8)
    # 덩어리 주변 띠까지는 부드러운 값 유지
    band = cv2.dilate(region, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
    # 사람 안쪽 작은 구멍 메우기
    inv = 1 - region
    n2, lab2, st2, _ = cv2.connectedComponentsWithStats(inv, 4)
    h, w = m.shape
    for i in range(1, n2):
        x, y, ww, hh, a = st2[i]
        if a < 0.002 * h * w and x > 0 and y > 0 and x + ww < w and y + hh < h:
            region[lab2 == i] = 1
    out = m * band
    out[region.astype(bool) & (out < 0.5)] = np.maximum(out[region.astype(bool) & (out < 0.5)], 0.5)
    return out


class Temporal:
    """움직임이 적은 곳은 이전 마스크와 섞어 깜빡임을 줄이고, 움직이는 곳(손·발)은 새 값을 그대로 쓴다."""

    def __init__(self, strength=0.6):
        self.prev_m = None
        self.prev_g = None
        self.k = strength

    def __call__(self, m, bgr):
        g = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        # 장면이 바뀌면(컷 전환) 이전 마스크를 버림 → 유령 잔상 방지
        if self.prev_g is not None and np.abs(g.astype(np.int16) - self.prev_g.astype(np.int16)).mean() > 18:
            self.prev_m = None
        if self.prev_m is None:
            self.prev_m, self.prev_g = m, g
            return m
        h, w = m.shape
        # 속도를 위해 절반 크기에서 움직임(optical flow)을 구하고 원래 크기로 키움
        a = cv2.resize(self.prev_g, (w // 2, h // 2), interpolation=cv2.INTER_AREA)
        b = cv2.resize(g, (w // 2, h // 2), interpolation=cv2.INTER_AREA)
        flow = cv2.calcOpticalFlowFarneback(a, b, None, 0.5, 3, 15, 3, 5, 1.2, 0)
        flow = cv2.resize(flow, (w, h), interpolation=cv2.INTER_LINEAR) * 2
        gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
        # 이전 마스크를 현재 프레임 위치로 옮김(역방향 근사)
        warped = cv2.remap(self.prev_m, gx - flow[..., 0], gy - flow[..., 1], cv2.INTER_LINEAR)
        mag = np.linalg.norm(flow, axis=2)
        w_prev = self.k * np.exp(-mag / 2.0)          # 많이 움직이면 이전 값 비중 ↓
        w_prev *= np.exp(-((warped - m) / 0.4) ** 2)  # 이번 마스크와 크게 다르면 섞지 않음(잔상 방지)
        out = w_prev * warped + (1 - w_prev) * m
        self.prev_m, self.prev_g = out, g
        return out


def guided(m, bgr, radius=8, eps=1e-4):
    """원본 색 경계를 따라 마스크 가장자리를 맞춘다(머리카락·손가락)."""
    guide = bgr.astype(np.float32) / 255.0
    try:
        return cv2.ximgproc.guidedFilter(guide, m.astype(np.float32), radius, eps)
    except AttributeError:
        return cv2.bilateralFilter(m.astype(np.float32), 9, 0.1, 9)


def contrast(m, lo=0.12, hi=0.88):
    """배경 쪽 옅은 안개와 몸 안쪽 반투명을 없앤다(경계의 부드러움은 남김)."""
    x = np.clip((m - lo) / (hi - lo), 0, 1)
    return x * x * (3 - 2 * x)  # smoothstep


def choke(m, px=1):
    """가장자리를 1px 안으로 당겨 배경색 테두리(헤일로)를 없앤다."""
    if px <= 0:
        return m
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * px + 1, 2 * px + 1))
    return cv2.erode(m, k)


def feather(m, px=0.8):
    return cv2.GaussianBlur(m, (0, 0), px) if px > 0 else m


def decontaminate(bgr, a, band_px=6):
    """가장자리 픽셀에 섞인 배경색을 걷어 내고, 안쪽 사람 색을 바깥으로 번지게 채운다."""
    solid = (a > 0.92).astype(np.uint8)
    if solid.sum() == 0:
        return bgr
    # 안쪽 색을 바깥 띠로 밀어내기(작게 줄였다 키우는 방식으로 빠르게)
    small = cv2.resize(bgr, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA)
    smask = cv2.resize(solid, (small.shape[1], small.shape[0]), interpolation=cv2.INTER_NEAREST)
    fill = cv2.inpaint(small, (1 - smask).astype(np.uint8) * 255, 3, cv2.INPAINT_TELEA) \
        if band_px > 0 else small
    fill = cv2.resize(fill, (bgr.shape[1], bgr.shape[0]), interpolation=cv2.INTER_LINEAR)
    # 알파가 낮을수록(가장자리일수록) 바깥으로 민 사람 색 비중 ↑
    w = np.clip((a - 0.05) / 0.87, 0, 1)[..., None]
    edge = (a > 0.02) & (a < 0.92)
    out = bgr.astype(np.float32)
    mixed = w * out + (1 - w) * fill.astype(np.float32)
    out[edge] = mixed[edge]
    return np.clip(out, 0, 255).astype(np.uint8)


class Refiner:
    def __init__(self, temporal=0.6, radius=4, eps=1e-5, lo=0.22, hi=0.78, choke_px=1, feather_px=0.8,
                 people_ratio=0.15):
        self.temporal = Temporal(temporal) if temporal > 0 else None
        self.radius, self.eps, self.feather_px, self.people_ratio = radius, eps, feather_px, people_ratio
        self.lo, self.hi, self.choke_px = lo, hi, choke_px

    def __call__(self, raw, bgr):
        m = keep_people(raw, self.people_ratio)
        if self.temporal:
            m = self.temporal(m, bgr)
        m = guided(m, bgr, self.radius, self.eps)
        m = contrast(np.clip(m, 0, 1), self.lo, self.hi)
        m = choke(m, self.choke_px)
        m = feather(m, self.feather_px)
        a = np.clip(m, 0, 1).astype(np.float32)
        return a, decontaminate(bgr, a)


# ───────────────────────────── 11/22 고품질 다듬기(HQ) ─────────────────────────────
# 바뀐 점
# 1) 움직임(광류)을 양방향으로 구해 '앞뒤가 맞는 곳'만 이전 마스크와 섞음(가려졌다 나타나는 손에 잔상 없음)
# 2) 빠르게 움직이는 가장자리는 움직임 방향으로 알파를 번지게 함(모션 블러 가장자리). 원본 영상도 흐리게
#    찍혀 있으므로 알파를 칼같이 자르면 오히려 오려 붙인 티가 남
# 3) 머리카락·옷자락처럼 원래 반투명한 곳(모델이 0.05~0.95로 준 곳)은 대비 곡선과 1px 당기기를 약하게
#    → 예전 설정이 지우던 가는 머리카락을 남김
# 4) 가이디드 필터를 두 크기로(몸 경계 r=6, 세부 r=2) 돌려 세부 영역에서는 작은 쪽을 씀


class Flow:
    """반 크기 Farneback 광류. backward(현재→이전)와 앞뒤 일치 여부(occlusion)를 함께 돌려준다."""

    def __init__(self, scale=0.5, cut_thresh=18):
        self.prev_g = None
        self.scale, self.cut = scale, cut_thresh

    def __call__(self, bgr):
        g = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        prev, self.prev_g = self.prev_g, g
        if prev is None or np.abs(g.astype(np.int16) - prev.astype(np.int16)).mean() > self.cut:
            return None  # 첫 프레임 또는 장면 전환
        h, w = g.shape
        sw, sh = int(w * self.scale), int(h * self.scale)
        a = cv2.resize(prev, (sw, sh), interpolation=cv2.INTER_AREA)
        b = cv2.resize(g, (sw, sh), interpolation=cv2.INTER_AREA)
        args = (None, 0.5, 3, 15, 3, 5, 1.2, 0)
        bwd = cv2.calcOpticalFlowFarneback(b, a, *args)   # 현재 픽셀 → 이전 프레임 위치
        fwd = cv2.calcOpticalFlowFarneback(a, b, *args)   # 이전 → 현재
        gx, gy = np.meshgrid(np.arange(sw, dtype=np.float32), np.arange(sh, dtype=np.float32))
        fwd_at = cv2.remap(fwd, gx + bwd[..., 0], gy + bwd[..., 1], cv2.INTER_LINEAR)
        err = np.linalg.norm(fwd_at + bwd, axis=2)
        ok = (err < 1.0 + 0.1 * np.linalg.norm(bwd, axis=2)).astype(np.float32)
        up = lambda x: cv2.resize(x, (w, h), interpolation=cv2.INTER_LINEAR)
        return {"bwd": up(bwd) / self.scale, "ok": up(ok)}


def _grid(h, w):
    return np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))


def temporal_fb(prev_a, m, flow, k=0.6):
    """앞뒤 광류가 일치하는 곳만 이전 알파(현재 위치로 옮긴 것)와 섞는다."""
    if prev_a is None or flow is None:
        return m
    h, w = m.shape
    gx, gy = _grid(h, w)
    b = flow["bwd"]
    warped = cv2.remap(prev_a, gx + b[..., 0], gy + b[..., 1], cv2.INTER_LINEAR)
    mag = np.linalg.norm(b, axis=2)
    wp = k * np.exp(-mag / 3.0) * flow["ok"] * np.exp(-((warped - m) / 0.35) ** 2)
    return wp * warped + (1 - wp) * m


def motion_edge(a, flow, start_px=3.0, full_px=10.0, taps=7):
    """빠르게 움직이는 경계에서 알파를 움직임 방향으로 평균(모션 블러 가장자리)."""
    if flow is None:
        return a
    b = flow["bwd"]
    mag = np.linalg.norm(b, axis=2)
    if mag.max() < start_px:
        return a
    band = cv2.dilate(((a > 0.02) & (a < 0.98)).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    wgt = np.clip((mag - start_px) / (full_px - start_px), 0, 1) * band
    if wgt.max() <= 0:
        return a
    h, w = a.shape
    gx, gy = _grid(h, w)
    acc = np.zeros_like(a)
    a = a.astype(np.float32)
    for s in np.linspace(-0.5, 0.5, taps).astype(np.float32):
        acc += cv2.remap(a, gx + b[..., 0] * s, gy + b[..., 1] * s, cv2.INTER_LINEAR)
    acc /= taps
    return a * (1 - wgt) + acc * wgt


def detail_map(raw, crisp_px=3):
    """머리카락·옷자락처럼 '넓게' 반투명한 곳(0~1). 경계에서 crisp_px 안쪽의 반투명은 그냥 경계 안티앨리어싱이라
    제외한다(신발·팔 같은 또렷한 경계까지 부드러워지는 것을 막음, 11/23 비교에서 확인)."""
    semi = (raw > 0.05) & (raw < 0.95)
    hard = (raw > 0.5).astype(np.uint8)
    d_in = cv2.distanceTransform(hard, cv2.DIST_L2, 3)
    d_out = cv2.distanceTransform(1 - hard, cv2.DIST_L2, 3)
    wide = semi & (np.maximum(d_in, d_out) > crisp_px)
    return cv2.GaussianBlur(wide.astype(np.float32), (0, 0), 3)


class RefinerHQ:
    name = "hq"

    def __init__(self, temporal=0.6, people_ratio=0.15, lo=0.22, hi=0.78, motion=True):
        self.flow = Flow()
        self.prev_a = None
        self.k, self.people_ratio, self.lo, self.hi, self.motion = temporal, people_ratio, lo, hi, motion
        self.last_flow = None

    def __call__(self, raw, bgr):
        flow = self.flow(bgr)
        self.last_flow = flow
        det = detail_map(raw)
        m = keep_people(raw, self.people_ratio)
        m = temporal_fb(self.prev_a, m, flow, self.k)
        big = guided(m, bgr, 6, 1e-4)
        small = guided(m, bgr, 2, 1e-5)
        m = np.clip(big * (1 - det) + small * det, 0, 1)
        # 세부 영역은 대비 곡선을 약하게(머리카락 반투명 보존)
        strong = contrast(m, self.lo, self.hi)
        weak = contrast(m, 0.04, 0.96)
        m = strong * (1 - det) + weak * det
        # 1px 당기기는 단단한 경계에서만
        m = choke(m, 1) * (1 - det) + m * det
        if self.motion:
            m = motion_edge(m, flow)
        m = feather(m, 0.6)
        a = np.clip(m, 0, 1).astype(np.float32)
        self.prev_a = a
        return a, decontaminate(bgr, a)
