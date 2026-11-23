"""MOVIA 기본 필터(3D LUT, .cube) 만들기. 우리가 직접 정한 수식으로 만든 파일이라 저작권 문제 없음(CC0로 배포).
브라우저(harmony.js·편집기)와 서버(ffmpeg lut3d) 양쪽에서 같은 파일을 쓴다.
python3 tools/make_luts.py  → assets/luts/*.cube
"""
import os

import numpy as np

N = 17
OUT = os.path.join(os.path.dirname(__file__), "..", "assets", "luts")


def luma(c):
    return 0.2126 * c[..., 0] + 0.7152 * c[..., 1] + 0.0722 * c[..., 2]


def sat(c, k):
    y = luma(c)[..., None]
    return y + (c - y) * k


def curve(x, lift=0.0, gamma=1.0, gain=1.0):
    return np.clip(lift + (gain - lift) * np.power(np.clip(x, 0, 1), 1 / gamma), 0, 1)


PRESETS = {
    # 따뜻한 필름: 붉은·노란 쪽으로, 검정을 살짝 들어 올림, 채도 조금 낮춤
    "warm_film": lambda c: sat(np.stack([curve(c[..., 0], 0.04, 1.05, 1.0), curve(c[..., 1], 0.03, 1.0, 0.97),
                                         curve(c[..., 2], 0.05, 0.92, 0.88)], -1), 0.9),
    # 차가운 밤: 파랑 쪽, 어둡게, 대비 약간
    "cool_night": lambda c: sat(np.stack([curve(c[..., 0], 0.0, 0.92, 0.9), curve(c[..., 1], 0.01, 0.97, 0.95),
                                          curve(c[..., 2], 0.04, 1.08, 1.0)], -1), 0.85),
    # 흑백(부드럽게)
    "mono_soft": lambda c: np.repeat(curve(luma(c), 0.04, 1.0, 0.97)[..., None], 3, -1),
    # 선명하게: 채도·대비 올림
    "punch": lambda c: np.clip(sat(0.5 + (c - 0.5) * 1.12, 1.25), 0, 1),
}


def main():
    os.makedirs(OUT, exist_ok=True)
    g = np.linspace(0, 1, N)
    # .cube 순서: R이 가장 빨리 변함 → b, g, r 순 반복
    b, gg, r = np.meshgrid(g, g, g, indexing="ij")
    rgb = np.stack([r, gg, b], -1).reshape(-1, 3)
    for name, fn in PRESETS.items():
        out = np.clip(fn(rgb), 0, 1)
        with open(os.path.join(OUT, f"{name}.cube"), "w") as f:
            f.write(f'TITLE "MOVIA {name}"\n# MOVIA 자체 제작, CC0\nLUT_3D_SIZE {N}\n')
            for v in out:
                f.write(f"{v[0]:.5f} {v[1]:.5f} {v[2]:.5f}\n")
    print("ok", list(PRESETS))


if __name__ == "__main__":
    main()
