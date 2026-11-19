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
