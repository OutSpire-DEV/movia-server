"""MOVIA 편집기 기본 에셋을 직접 만든다(스티커 스프라이트·효과음·배경 음악). 전부 이 코드로 만든 것이라 CC0로 배포.
python3 tools/make_assets.py  → assets/stickers/*.png(+.json), assets/sfx/*.m4a, assets/music/*.m4a
필요: numpy, pillow, ffmpeg
"""
import json
import math
import os
import subprocess
import tempfile
import wave

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets")
S, SS, NF, FPS = 256, 2, 12, 12  # 칸 크기, 초표본(가장자리 매끈하게), 프레임 수, 재생 fps


def star_pts(cx, cy, r_out, r_in, n=4, rot=0.0):
    pts = []
    for i in range(n * 2):
        r = r_out if i % 2 == 0 else r_in
        a = rot + i * math.pi / n
        pts.append((cx + r * math.sin(a), cy - r * math.cos(a)))
    return pts


def heart_pts(cx, cy, s):
    pts = []
    for i in range(120):
        t = i / 120 * 2 * math.pi
        x = 16 * math.sin(t) ** 3
        y = 13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)
        pts.append((cx + x * s, cy - y * s))
    return pts


def frame_canvas():
    im = Image.new("RGBA", (S * SS, S * SS), (0, 0, 0, 0))
    return im, ImageDraw.Draw(im)


def sparkle(i):
    im, d = frame_canvas()
    k = SS
    p = i / NF
    big = 70 + 22 * math.sin(p * 2 * math.pi)
    d.polygon(star_pts(128 * k, 128 * k, big * k, big * 0.28 * k, 4, p * math.pi / 2), fill=(255, 214, 64, 255),
              outline=(40, 30, 0, 255), width=5 * k)
    for j, (x, y) in enumerate([(60, 70), (196, 84), (180, 200)]):
        r = (18 + 10 * math.sin(p * 2 * math.pi + j * 2)) * k
        d.polygon(star_pts(x * k, y * k, r, r * 0.3, 4, 0), fill=(255, 255, 255, 255))
    return im


def heart(i):
    im, d = frame_canvas()
    p = i / NF
    s = (5.2 + 0.7 * max(0, math.sin(p * 2 * math.pi * 2))) * SS
    d.polygon(heart_pts(128 * SS, 132 * SS, s), fill=(232, 46, 74, 255), outline=(60, 0, 10, 255), width=5 * SS)
    d.ellipse([(92 * SS, 82 * SS), (112 * SS, 100 * SS)], fill=(255, 255, 255, 170))
    return im


def arrow(i):
    im, d = frame_canvas()
    p = i / NF
    dy = 26 * abs(math.sin(p * math.pi)) * SS
    k = SS
    pts = [(98, 40), (158, 40), (158, 130), (200, 130), (128, 214), (56, 130), (98, 130)]
    d.polygon([(x * k, y * k - dy) for x, y in pts], fill=(18, 168, 110, 255), outline=(0, 40, 24, 255), width=5 * k)
    return im


def burst(i, font):
    im, d = frame_canvas()
    p = i / NF
    k = SS
    r = (108 + 8 * math.sin(p * 2 * math.pi)) * k
    d.polygon(star_pts(128 * k, 128 * k, r, r * 0.72, 12, p * 0.4), fill=(255, 92, 40, 255), outline=(30, 0, 0, 255),
              width=6 * k)
    f = ImageFont.truetype(font, int(64 * k))
    d.text((128 * k, 132 * k), "WOW", font=f, fill=(255, 255, 255, 255), anchor="mm", stroke_width=5 * k,
           stroke_fill=(30, 0, 0, 255))
    return im


def notes(i):
    im, d = frame_canvas()
    p = i / NF
    k = SS
    for j, (x0, ph) in enumerate([(80, 0.0), (170, 0.5)]):
        y = 170 - 60 * ((p + ph) % 1.0)
        a = int(255 * (1 - ((p + ph) % 1.0) * 0.6))
        c = (40, 40, 40, a)
        d.ellipse([((x0 - 22) * k, (y - 14) * k), ((x0 + 10) * k, (y + 14) * k)], fill=c)
        d.rectangle([((x0 + 4) * k, (y - 80) * k), ((x0 + 10) * k, y * k)], fill=c)
        d.polygon([((x0 + 10) * k, (y - 80) * k), ((x0 + 40) * k, (y - 60) * k), ((x0 + 10) * k, (y - 56) * k)], fill=c)
    return im


def make_stickers():
    out = os.path.join(ROOT, "stickers")
    os.makedirs(out, exist_ok=True)
    font = os.path.join(ROOT, "fonts", "Anton-Regular.ttf")
    makers = {"sparkle": sparkle, "heart": heart, "arrow": arrow, "burst": lambda i: burst(i, font), "notes": notes}
    meta = {}
    for name, fn in makers.items():
        sheet = Image.new("RGBA", (S * NF, S), (0, 0, 0, 0))
        for i in range(NF):
            sheet.paste(fn(i).resize((S, S), Image.LANCZOS), (i * S, 0))
        sheet.save(os.path.join(out, f"{name}.png"), optimize=True)
        meta[name] = {"kind": "sprite", "src": f"assets/stickers/{name}.png", "frames": NF, "fps": FPS, "width": S,
                      "height": S, "license": "CC0 (MOVIA 자체 제작)"}
    json.dump(meta, open(os.path.join(out, "stickers.json"), "w"), ensure_ascii=False, indent=2)


SR = 44100


def env(n, a=0.005, r=0.2):
    t = np.arange(n) / SR
    return np.minimum(1, t / a) * np.exp(-t / r)


def noise(n, seed=0):
    return np.random.default_rng(seed).uniform(-1, 1, n)


def lowpass(x, cut):
    a = math.exp(-2 * math.pi * cut / SR)
    y = np.zeros_like(x)
    acc = 0.0
    for i, v in enumerate(x):
        acc = (1 - a) * v + a * acc
        y[i] = acc
    return y


def write_m4a(path, x, stereo=True, br="128k"):
    x = np.clip(x / max(1e-6, np.abs(x).max()) * 0.89, -1, 1)
    pcm = (x * 32767).astype(np.int16)
    tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False).name
    with wave.open(tmp, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", tmp, "-ac", "2" if stereo else "1", "-c:a", "aac", "-b:a", br,
                    path], check=True)
    os.remove(tmp)


def make_sfx():
    out = os.path.join(ROOT, "sfx")
    os.makedirs(out, exist_ok=True)
    n = int(SR * 0.7)
    t = np.arange(n) / SR
    # 휙: 잡음을 저역 통과시키며 차단 주파수를 올렸다 내림
    nz = noise(n, 1)
    sweep = np.concatenate([lowpass(nz[i:i + 2205], 300 + 3000 * math.sin(math.pi * i / n)) for i in range(0, n, 2205)])[:n]
    write_m4a(os.path.join(out, "whoosh.m4a"), sweep * np.sin(np.pi * t / t[-1]) ** 2)
    # 뽁: 높이가 떨어지는 사인
    n2 = int(SR * 0.18)
    t2 = np.arange(n2) / SR
    write_m4a(os.path.join(out, "pop.m4a"), np.sin(2 * np.pi * (900 * t2 - 2000 * t2 ** 2)) * env(n2, 0.002, 0.05))
    # 짝: 잡음 버스트 3겹
    n3 = int(SR * 0.4)
    clap = np.zeros(n3)
    for k, off in enumerate([0, 0.012, 0.024]):
        s = int(off * SR)
        clap[s:] += noise(n3 - s, 10 + k) * env(n3 - s, 0.001, 0.06 if k < 2 else 0.12)
    write_m4a(os.path.join(out, "clap.m4a"), clap - lowpass(clap, 600))
    # 띵: 종소리 배음
    n4 = int(SR * 1.2)
    t4 = np.arange(n4) / SR
    write_m4a(os.path.join(out, "ding.m4a"), sum(a * np.sin(2 * np.pi * f * t4) for f, a in [(880, 1), (1760, 0.4), (2640, 0.2), (3960, 0.1)]) * env(n4, 0.003, 0.35))
    # 상승: 2초 동안 올라가는 소리
    n5 = int(SR * 2)
    t5 = np.arange(n5) / SR
    f = 200 * (8 ** (t5 / 2))
    ph = 2 * np.pi * np.cumsum(f) / SR
    write_m4a(os.path.join(out, "riser.m4a"), (np.sin(ph) * 0.6 + noise(n5, 7) * 0.15) * (t5 / 2) ** 1.5)


def make_music(bpm=100, bars=12):
    out = os.path.join(ROOT, "music")
    os.makedirs(out, exist_ok=True)
    beat = 60 / bpm
    n = int(SR * beat * 4 * bars)
    x = np.zeros(n)

    def add(sig, at):
        s = int(at * SR)
        e = min(n, s + len(sig))
        x[s:e] += sig[:e - s]

    kn = int(SR * 0.4)
    kt = np.arange(kn) / SR
    kick = np.sin(2 * np.pi * (50 * kt + 60 * (1 - np.exp(-kt * 30)) / 30)) * env(kn, 0.002, 0.18)
    sn = int(SR * 0.25)
    snare = (noise(sn, 3) * 0.7 + np.sin(2 * np.pi * 190 * np.arange(sn) / SR) * 0.4) * env(sn, 0.001, 0.07)
    hn = int(SR * 0.05)
    hat = noise(hn, 5) * env(hn, 0.001, 0.015)
    hat = hat - lowpass(hat, 5000)
    roots = [55.0, 55.0, 43.65, 49.0]  # A, A, F, G
    for b in range(bars):
        t0 = b * 4 * beat
        for q in range(4):
            if q in (0, 2) or (q == 3 and b % 2):
                add(kick, t0 + q * beat)
            if q in (1, 3):
                add(snare * 0.8, t0 + q * beat)
            for e in range(2):
                add(hat * (0.5 if e else 0.35), t0 + q * beat + e * beat / 2)
        f = roots[b % 4]
        for q in range(8):
            bn = int(SR * beat / 2 * 0.9)
            bt = np.arange(bn) / SR
            note = f * (2 if q in (3, 6) else 1)
            saw = 2 * (bt * note % 1) - 1
            add(lowpass(saw, 400) * env(bn, 0.005, 0.15) * 0.6, t0 + q * beat / 2)
    write_m4a(os.path.join(out, "movia_beat_100bpm.m4a"), x, br="128k")


if __name__ == "__main__":
    make_stickers()
    make_sfx()
    make_music()
    print("ok")
