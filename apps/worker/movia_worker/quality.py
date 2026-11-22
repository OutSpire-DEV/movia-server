"""프레임별 품질 점수와 실패 프레임 재처리.

1단계(분할 직후, 거친 마스크): 이웃 두 프레임은 서로 비슷한데 가운데 프레임만 튀는 경우(spike),
  사람이 거의 사라진 경우(empty), 조각이 갑자기 많아진 경우(fragments)를 '실패'로 표시한다.
  → 더 강한 방법(TTA·다른 모델)으로 다시 분할하고, 그래도 튀면 이웃 마스크 평균으로 바꾼다.
2단계(다듬은 뒤, 최종 알파): 광류로 옮긴 이전 알파와의 일치(t_iou)와 경계가 실제 영상 경계에
  붙어 있는 정도(edge)를 0~100점으로 매겨 report에 남긴다. 낮은 프레임은 GPU 큐로 다시 보낼 후보.
"""
import cv2
import numpy as np


def iou(a, b):
    u = np.logical_or(a, b).sum()
    return 1.0 if u == 0 else float(np.logical_and(a, b).sum() / u)


def fragments(hard, min_ratio=0.01):
    n, _, st, _ = cv2.connectedComponentsWithStats(hard.astype(np.uint8), 8)
    if n <= 1:
        return 0
    areas = st[1:, cv2.CC_STAT_AREA]
    return int((areas >= max(areas.max() * min_ratio, 50)).sum())


def find_bad(masks, spike_margin=0.08, empty_ratio=0.35):
    """masks: (N,H,W) uint8 0~255 거친 마스크. 실패 프레임 번호와 이유."""
    n = len(masks)
    small = [cv2.resize(m, (m.shape[1] // 4, m.shape[0] // 4), interpolation=cv2.INTER_AREA) > 127 for m in masks]
    areas = np.array([s.sum() for s in small], np.float32)
    med = float(np.median(areas)) if n else 0
    frags = [fragments(s) for s in small]
    fmed = float(np.median(frags)) if n else 0
    bad = {}
    for i in range(n):
        if med > 0 and areas[i] < med * empty_ratio:
            bad[i] = "empty"
            continue
        if frags[i] > fmed + 3:
            bad[i] = "fragments"
            continue
        if 0 < i < n - 1:
            skip = iou(small[i - 1], small[i + 1])
            if skip - max(iou(small[i], small[i - 1]), iou(small[i], small[i + 1])) > spike_margin:
                bad[i] = "spike"
    return bad


def edge_score(a, bgr):
    """알파 경계 위치에서 영상 밝기 기울기가 얼마나 큰가(0~1). 경계가 엉뚱한 데 있으면 낮음."""
    g = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    gm = cv2.magnitude(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))
    hard = (a > 0.5).astype(np.uint8)
    edge = cv2.morphologyEx(hard, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)) > 0
    if edge.sum() == 0:
        return 0.0
    ref = np.percentile(gm, 90) + 1e-6
    # 경계 근처 2px 안 최대 기울기
    near = cv2.dilate(gm, np.ones((5, 5), np.uint8))
    return float(np.clip(near[edge] / ref, 0, 1).mean())


class FrameScorer:
    """최종 알파 프레임 점수. t_iou(시간 일관성) 60% + edge(경계 정합) 40%."""

    def __init__(self):
        self.prev = None
        self.rows = []

    def __call__(self, i, a, bgr, flow):
        hard = a > 0.5
        t = 1.0
        if self.prev is not None and flow is not None:
            h, w = a.shape
            gx, gy = np.meshgrid(np.arange(w, dtype=np.float32), np.arange(h, dtype=np.float32))
            b = flow["bwd"]
            warped = cv2.remap(self.prev.astype(np.float32), gx + b[..., 0], gy + b[..., 1], cv2.INTER_LINEAR) > 0.5
            t = iou(hard, warped)
        self.prev = hard
        e = edge_score(a, bgr) if i % 3 == 0 else (self.rows[-1]["edge"] if self.rows else 0.5)
        score = round(100 * (0.6 * t + 0.4 * e), 1)
        self.rows.append({"frame": i, "t_iou": round(t, 3), "edge": round(e, 3), "score": score})
        return score

    def summary(self, low=70):
        s = [r["score"] for r in self.rows] or [0]
        return {"mean": round(float(np.mean(s)), 1), "min": float(np.min(s)),
                "low_frames": [r["frame"] for r in self.rows if r["score"] < low]}
