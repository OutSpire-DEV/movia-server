// MOVIA 합성 조화(harmonization) 코어. DOM은 캔버스 2개만 쓰고, React 쪽에서도 그대로 import해서 쓸 수 있게
// UI와 분리했다. 하는 일:
//   1) 색 통계: 카메라 화면과 프레임(크리에이터) 각각의 LAB 평균·표준편차, 밝기(노출), 화이트밸런스(a·b 평균)
//   2) 화질 통계: 선명도(라플라시안 평균), 노이즈(평평한 곳의 고주파 표준편차)
//   3) 조명 방향(대략): 카메라 화면 밝기의 좌우·상하 차이
//   4) 발 위치: 프레임 알파의 가장 아래 줄 → 바닥 그림자 기준점
// 통계는 작은 캔버스(가로 160px)에서 몇 프레임마다 다시 구하고, 지수 평균으로 흔들림을 줄인다.
// 셰이더(FRAG)는 이 통계로 색 맞추기·라이트 랩·블러/그레인 맞추기·그림자·조명·LUT를 한 번에 그린다.

export const DEFAULTS = {
  mode: 'frameToCam',   // frameToCam | camToFrame | middle
  color: 0.8,           // 색 맞추기 세기 0~1
  wrap: 0.35,           // 라이트 랩 세기
  wrapRadius: 14,       // 라이트 랩 반경(px, 1280 높이 기준)
  matchBlur: 1.0,       // 카메라가 흐리면 프레임도 흐리게(0이면 끔)
  matchGrain: 1.0,      // 카메라 노이즈만큼 프레임에 그레인
  shadow: 0.45,         // 발밑 접지 그림자
  castShadow: 0.0,      // 바닥에 눕힌 실루엣 그림자(조명 방향 반영)
  light: 0.25,          // 조명 방향 따라 프레임 한쪽을 밝게/어둡게
  lut: 0.0,             // 전체 화면에 같은 LUT 적용 세기
  split: false,         // 왼쪽 절반 보정 전 / 오른쪽 보정 후
  bypass: false,        // 보정 전부 끄기
};

// ───────── 색 공간 (sRGB D65 ↔ CIELAB) ─────────
const lin = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export function rgb2lab(r, g, b) {
  const R = lin(r), G = lin(g), B = lin(b);
  let x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  let y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  let z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  x = f(x); y = f(y); z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

// 이미지 데이터(RGBA) → 통계. weight(i)가 주어지면 그 픽셀 가중치(알파)로 계산
export function imageStats(px, w, h, weight) {
  let n = 0; const s = [0, 0, 0], q = [0, 0, 0];
  const L = new Float32Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    const lab = rgb2lab(px[p] / 255, px[p + 1] / 255, px[p + 2] / 255);
    L[i] = lab[0];
    const wt = weight ? weight(i) : 1;
    if (wt <= 0) continue;
    n += wt;
    for (let k = 0; k < 3; k++) { s[k] += lab[k] * wt; q[k] += lab[k] * lab[k] * wt; }
  }
  n = Math.max(n, 1e-6);
  const mean = s.map(v => v / n);
  const std = q.map((v, k) => Math.sqrt(Math.max(v / n - mean[k] * mean[k], 1e-6)));
  // 선명도·노이즈: 안쪽 픽셀만(weight가 있으면 확실한 사람 영역만)
  let lap = 0, ln = 0; const flat = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (weight && weight(i) < 0.95) continue;
    const l4 = 4 * L[i] - L[i - 1] - L[i + 1] - L[i - w] - L[i + w];
    lap += Math.abs(l4); ln++;
    const gx = L[i + 1] - L[i - 1], gy = L[i + w] - L[i - w];
    if (gx * gx + gy * gy < 4) flat.push(l4); // 거의 평평한 곳의 고주파 = 노이즈
  }
  let noise = 0;
  if (flat.length > 20) { const m = flat.reduce((a, b) => a + b, 0) / flat.length; noise = Math.sqrt(flat.reduce((a, b) => a + (b - m) ** 2, 0) / flat.length) / 4.5; }
  return { mean, std, sharp: ln ? lap / ln : 0, noise };
}

// 카메라 밝기 분포로 빛이 오는 방향을 대략 추정(-1~1). 장면 내용에 끌려가므로 세기는 작게 쓴다
export function lightDirection(px, w, h) {
  let l = 0, r = 0, t = 0, b = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y * w + x) * 4, Y = 0.2126 * px[p] + 0.7152 * px[p + 1] + 0.0722 * px[p + 2];
    if (x < w / 2) l += Y; else r += Y;
    if (y < h / 2) t += Y; else b += Y;
  }
  const sx = (r - l) / Math.max(r + l, 1), sy = (b - t) / Math.max(b + t, 1);
  return [Math.max(-1, Math.min(1, sx * 4)), Math.max(-1, Math.min(1, sy * 4))];
}

// 위아래 쌓은 알파 영상 한 장(색 위, 알파 아래)에서 프레임 통계 + 발 위치
export function frameStats(px, w, h2) {
  const h = h2 >> 1;
  const alpha = i => px[(i + w * h) * 4] / 255;
  const st = imageStats(px.subarray(0, w * h * 4), w, h, alpha);
  let footY = 0, sx = 0, sn = 0;
  for (let y = h - 1; y >= 0 && !sn; y--) for (let x = 0; x < w; x++) if (alpha(y * w + x) > 0.5) { footY = y / h; sx += x; sn++; }
  st.foot = sn ? [sx / sn / w, footY] : [0.5, 0.98];
  return st;
}

const ema = (a, b, k) => (a == null ? b : Array.isArray(b) ? b.map((v, i) => a[i] * (1 - k) + v * k) : a * (1 - k) + b * k);

// 영상 두 개에서 주기적으로 통계를 뽑아 지수 평균해 두는 객체
export class StatsTracker {
  constructor(width = 160) {
    this.w = width; this.cam = null; this.frame = null; this.dir = [0, 0]; this.k = 0.25;
    this.c1 = document.createElement('canvas'); this.c2 = document.createElement('canvas');
    this.x1 = this.c1.getContext('2d', { willReadFrequently: true }); this.x2 = this.c2.getContext('2d', { willReadFrequently: true });
  }
  update(camEl, frameEl, mirror) {
    const cw = this.w, ch = Math.round(cw * 16 / 9);
    if (camEl) {
      this.c1.width = cw; this.c1.height = ch; this.x1.save();
      if (mirror) { this.x1.translate(cw, 0); this.x1.scale(-1, 1); }
      drawCover(this.x1, camEl, cw, ch); this.x1.restore();
      const d = this.x1.getImageData(0, 0, cw, ch).data, s = imageStats(d, cw, ch);
      this.cam = mergeStats(this.cam, s, this.k); this.dir = ema(this.dir, lightDirection(d, cw, ch), this.k);
    }
    if (frameEl && (frameEl.videoWidth || frameEl.naturalWidth)) {
      const fw = this.w, fh = Math.round(fw * (frameEl.videoHeight || frameEl.naturalHeight) / (frameEl.videoWidth || frameEl.naturalWidth));
      this.c2.width = fw; this.c2.height = fh; this.x2.drawImage(frameEl, 0, 0, fw, fh);
      const s = frameStats(this.x2.getImageData(0, 0, fw, fh).data, fw, fh);
      this.frame = mergeStats(this.frame, s, this.k);
    }
  }
}
function mergeStats(a, b, k) {
  if (!a) return b;
  const o = {};
  for (const key of Object.keys(b)) o[key] = ema(a[key], b[key], k);
  return o;
}
// 화면 비율을 유지하며 꽉 채우기(가운데 자르기)
export function drawCover(ctx, el, w, h) {
  const sw = el.videoWidth || el.naturalWidth || el.width, sh = el.videoHeight || el.naturalHeight || el.height;
  if (!sw || !sh) return;
  const k = Math.max(w / sw, h / sh), dw = sw * k, dh = sh * k;
  ctx.drawImage(el, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

// 통계 → 셰이더 값. 카메라가 흐리면(선명도 비율 < 1) 프레임 블러 반경을 키우고, 노이즈 차이만큼 그레인
export function uniformsFrom(cam, frame, dir, o) {
  if (!cam || !frame) return null;
  const sharpRatio = frame.sharp > 1e-3 ? cam.sharp / frame.sharp : 1;
  const blurPx = o.matchBlur * Math.max(0, Math.min(3.5, (1 - sharpRatio) * 4));
  const grain = o.matchGrain * Math.max(0, Math.min(0.08, (cam.noise - frame.noise) / 100));
  return { blurPx, grain, sharpRatio, dir };
}

// .cube(3D LUT) 텍스트 → {size, data(Float32 RGB, R가 가장 빨리 변함)}
export function parseCube(text) {
  let size = 0; const v = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t[0] === '#') continue;
    if (t.startsWith('LUT_3D_SIZE')) { size = parseInt(t.split(/\s+/)[1], 10); continue; }
    if (/^[A-Z_]/.test(t)) continue;
    const p = t.split(/\s+/).map(Number);
    if (p.length === 3 && p.every(Number.isFinite)) v.push(...p);
  }
  if (!size || v.length !== size ** 3 * 3) throw new Error('잘못된 .cube 파일');
  return { size, data: new Float32Array(v) };
}
// LUT → 2D 띠 텍스처(가로 N*N, 세로 N): x = r + b*N, y = g
export function lutToStrip(lut) {
  const n = lut.size, out = new Uint8Array(n * n * n * 4);
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const src = (r + g * n + b * n * n) * 3, dst = (g * n * n + b * n + r) * 4;
    for (let k = 0; k < 3; k++) out[dst + k] = Math.round(Math.max(0, Math.min(1, lut.data[src + k])) * 255);
    out[dst + 3] = 255;
  }
  return { width: n * n, height: n, pixels: out, size: n };
}

export const VERT = `attribute vec2 p; varying vec2 uv;
void main(){ uv = p * 0.5 + 0.5; uv.y = 1.0 - uv.y; gl_Position = vec4(p, 0.0, 1.0); }`;

export const FRAG = `precision highp float; varying vec2 uv;
uniform sampler2D camTex, frameTex, lutTex;
uniform vec4 box; uniform vec2 camScale, frameTexel, foot, lightDir;
uniform float mirror, hasFrame, mode, colorAmt, wrapAmt, wrapRad, blurPx, grainAmt, shadowAmt, castAmt, lightAmt, lutAmt, lutSize, split, bypass, seed;
uniform vec3 fMean, fStd, cMean, cStd; uniform vec2 res;

vec3 toLin(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c){ c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
float fl(float t){ return t > 0.008856 ? pow(t, 1.0/3.0) : 7.787 * t + 16.0/116.0; }
float fi(float t){ return t > 0.206893 ? t*t*t : (t - 16.0/116.0) / 7.787; }
vec3 lab(vec3 c){ vec3 l = toLin(c);
  float x = dot(l, vec3(0.4124, 0.3576, 0.1805)) / 0.95047, y = dot(l, vec3(0.2126, 0.7152, 0.0722)), z = dot(l, vec3(0.0193, 0.1192, 0.9505)) / 1.08883;
  x = fl(x); y = fl(y); z = fl(z); return vec3(116.0*y - 16.0, 500.0*(x - y), 200.0*(y - z)); }
vec3 rgb(vec3 L){ float y = (L.x + 16.0)/116.0, x = L.y/500.0 + y, z = y - L.z/200.0;
  vec3 X = vec3(fi(x)*0.95047, fi(y), fi(z)*1.08883);
  vec3 l = vec3(dot(X, vec3(3.2406, -1.5372, -0.4986)), dot(X, vec3(-0.9689, 1.8758, 0.0415)), dot(X, vec3(0.0557, -0.2040, 1.0570)));
  return clamp(toSrgb(l), 0.0, 1.0); }
// Reinhard 색 전달을 사람 색이 안 바뀌게 약하게 한 판:
//  밝기(L)는 평균·대비를 모두 맞춤(비율 0.6~1.6), 색(a·b)은 평균 이동을 20%만(조명 색 기울기만), 채도 비율은 0.9~1.1
//  (11/23 시험: a·b를 그대로 맞추면 바닥이 노란 방에서 파란 청바지가 갈색이 됨)
vec3 transfer(vec3 c, vec3 m0, vec3 s0, vec3 m1, vec3 s1, float amt){
  if (amt <= 0.0) return c;
  vec3 r = s1 / max(s0, vec3(1e-3));
  r = vec3(clamp(r.x, 0.6, 1.6), clamp(r.y, 0.9, 1.1), clamp(r.z, 0.9, 1.1));
  vec3 l = lab(c);
  vec3 L = vec3((l.x - m0.x) * r.x + m1.x, (l.yz - m0.yz) * r.yz + m0.yz + (m1.yz - m0.yz) * 0.2);
  return mix(c, rgb(L), amt); }
vec2 camUV(vec2 u){ vec2 c = (u - 0.5) * camScale + 0.5; if (mirror > 0.5) c.x = 1.0 - c.x; return c; }
vec3 cam(vec2 u){ return texture2D(camTex, camUV(u)).rgb; }
float fa(vec2 f){ if (f.x < 0.0 || f.x > 1.0 || f.y < 0.0 || f.y > 1.0) return 0.0;
  return texture2D(frameTex, vec2(f.x, 0.5 + clamp(f.y, 0.002, 0.998) * 0.5)).r; }
vec3 fc(vec2 f){ return texture2D(frameTex, vec2(f.x, clamp(f.y, 0.002, 0.998) * 0.5)).rgb; }
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + seed) * 43758.5453); }
vec3 lut(vec3 c){ float n = lutSize; float b = c.b * (n - 1.0); float b0 = floor(b); float b1 = min(b0 + 1.0, n - 1.0);
  vec2 q = vec2(c.r * (n - 1.0) + 0.5, c.g * (n - 1.0) + 0.5);
  vec3 a0 = texture2D(lutTex, vec2((b0 * n + q.x) / (n * n), q.y / n)).rgb;
  vec3 a1 = texture2D(lutTex, vec2((b1 * n + q.x) / (n * n), q.y / n)).rgb;
  return mix(a0, a1, b - b0); }

void main(){
  float on = (bypass > 0.5 || (split > 0.5 && uv.x < 0.5)) ? 0.0 : 1.0;
  vec3 mid = 0.5 * (fMean + cMean), smid = 0.5 * (fStd + cStd);
  vec3 bg = cam(uv);
  // 카메라 쪽 색 맞추기(카메라→프레임, 중간 모드)
  if (mode > 0.5 && mode < 1.5) bg = transfer(bg, cMean, cStd, fMean, fStd, colorAmt * on);
  if (mode > 1.5) bg = transfer(bg, cMean, cStd, mid, smid, colorAmt * on);
  vec2 f = (uv - box.xy) / box.zw;
  vec2 fpx = frameTexel / box.zw * vec2(1.0, 1.0);   // 화면 1px이 프레임 좌표로 얼마인지
  // 바닥 그림자: 발밑 타원(접지) + 조명 반대쪽으로 눕힌 실루엣
  if (hasFrame > 0.5 && on > 0.5) {
    vec2 d = vec2((f.x - foot.x) / 0.30, (f.y - foot.y) / 0.035);
    float contact = exp(-dot(d, d) * 1.6);
    float castS = 0.0;
    if (castAmt > 0.0 && f.y < foot.y + 0.01) {
      float sy = foot.y - (foot.y - f.y) / 0.35;               // 세로로 납작하게
      float sx = f.x + (foot.y - sy) * (-lightDir.x) * 0.6;    // 빛 반대쪽으로 기울임
      castS = fa(vec2(sx, sy)) * smoothstep(0.0, 0.25, f.y - (foot.y - 0.35)) * 0.6;
    }
    bg *= 1.0 - shadowAmt * contact * 0.7 - castAmt * castS;
  }
  vec3 outc = bg;
  if (hasFrame > 0.5 && f.x >= 0.0 && f.x <= 1.0 && f.y >= 0.0 && f.y <= 1.0) {
    vec3 col = fc(f); float a = fa(f);
    // 카메라가 흐리면 프레임도 같은 만큼 흐리게(색·알파 같이)
    if (blurPx > 0.05 && on > 0.5) {
      vec3 cs = col; float as = a; float n = 1.0;
      for (int i = 0; i < 8; i++) { float t = float(i) * 0.785398; vec2 o = vec2(cos(t), sin(t)) * blurPx * fpx;
        cs += fc(f + o); as += fa(f + o); n += 1.0; }
      col = cs / n; a = as / n;
    }
    if (mode < 0.5) col = transfer(col, fMean, fStd, cMean, cStd, colorAmt * on);
    if (mode > 1.5) col = transfer(col, fMean, fStd, mid, smid, colorAmt * on);
    // 조명 방향(대략): 빛 오는 쪽을 조금 밝게, 반대쪽을 조금 어둡게
    col *= 1.0 + lightAmt * on * dot(f - vec2(0.5, 0.45), lightDir) * 0.8;
    // 라이트 랩: 주변 배경(흐리게) 빛이 가장자리에 스밈
    if (wrapAmt > 0.0 && on > 0.5 && a > 0.01) {
      vec3 wb = vec3(0.0); float wa = 0.0, wn = 0.0;
      for (int i = 0; i < 12; i++) { float t = float(i) * 0.523599; vec2 o = vec2(cos(t), sin(t)) * wrapRad / res;
        float k = 1.0 - fa(f + o / box.zw); wb += cam(uv + o) * k; wa += k; wn += 1.0; }
      float edge = clamp(wa / wn * 1.8, 0.0, 1.0);
      if (wa > 0.0) col = mix(col, max(col, wb / wa), wrapAmt * edge);
    }
    // 그레인: 카메라 노이즈만큼 프레임에 입힘
    col += grainAmt * on * (hash(uv * res) - 0.5) * 2.0;
    outc = mix(bg, col, a);
  }
  if (lutAmt > 0.0 && lutSize > 1.0 && on > 0.5) outc = mix(outc, lut(clamp(outc, 0.0, 1.0)), lutAmt);
  if (split > 0.5 && abs(uv.x - 0.5) < 0.0015) outc = vec3(1.0);
  gl_FragColor = vec4(outc, 1.0);
}`;
