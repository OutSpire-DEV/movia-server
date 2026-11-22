// 키프레임·애니메이션. 같은 '항(term)' 목록을 브라우저는 숫자로 계산(valueAt)하고, 서버는 ffmpeg 식(exprOf)으로 바꾼다.
// 항 종류: kf(키프레임 구간), sin(반복 애니메이션). 합치는 법: scale·opacity는 곱, x·y·rotate는 더함.

export const PROPS = ['x', 'y', 'scale', 'rotate', 'opacity'];
const MUL = { scale: true, opacity: true };
const num = v => (Math.round(v * 1e6) / 1e6).toString();

export const EASE = {
  linear: p => p,
  in: p => p * p,
  out: p => p * (2 - p),
  inOut: p => p * p * (3 - 2 * p),
  hold: () => 0,
};
const EASE_EXPR = {
  linear: p => p,
  in: p => `(${p})*(${p})`,
  out: p => `(${p})*(2-(${p}))`,
  inOut: p => `(${p})*(${p})*(3-2*(${p}))`,
  hold: () => '0',
};

export function kfValue(kfs, t) {
  const k = [...kfs].sort((a, b) => a.t - b.t);
  if (!k.length) return undefined;
  if (t <= k[0].t) return k[0].v;
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i], b = k[i + 1];
    if (t < b.t) { const p = (t - a.t) / Math.max(b.t - a.t, 1e-9); return a.v + (b.v - a.v) * (EASE[a.ease || 'linear'] || EASE.linear)(p); }
  }
  return k[k.length - 1].v;
}

/** 키프레임 → ffmpeg 식. T = 항목 시작 기준 시간 식(예: '(t-1.5)') */
export function kfExpr(kfs, T) {
  const k = [...kfs].sort((a, b) => a.t - b.t);
  if (k.length === 1) return num(k[0].v);
  let e = num(k[k.length - 1].v);
  for (let i = k.length - 2; i >= 0; i--) {
    const a = k[i], b = k[i + 1];
    const p = `(${T}-${num(a.t)})/${num(Math.max(b.t - a.t, 1e-6))}`;
    const seg = `${num(a.v)}+(${num(b.v - a.v)})*${(EASE_EXPR[a.ease || 'linear'] || EASE_EXPR.linear)(p)}`;
    e = `if(lt(${T},${num(b.t)}),${seg},${e})`;
  }
  return `if(lt(${T},${num(k[0].t)}),${num(k[0].v)},${e})`;
}

const IN = {
  fade: d => ({ opacity: [{ t: 0, v: 0 }, { t: d, v: 1 }] }),
  pop: d => ({ scale: [{ t: 0, v: 0.3, ease: 'out' }, { t: d * 0.7, v: 1.08, ease: 'inOut' }, { t: d, v: 1 }], opacity: [{ t: 0, v: 0 }, { t: d * 0.3, v: 1 }] }),
  slideUp: d => ({ y: [{ t: 0, v: 0.08, ease: 'out' }, { t: d, v: 0 }], opacity: [{ t: 0, v: 0 }, { t: d, v: 1 }] }),
  slideDown: d => ({ y: [{ t: 0, v: -0.08, ease: 'out' }, { t: d, v: 0 }], opacity: [{ t: 0, v: 0 }, { t: d, v: 1 }] }),
  slideLeft: d => ({ x: [{ t: 0, v: 0.12, ease: 'out' }, { t: d, v: 0 }], opacity: [{ t: 0, v: 0 }, { t: d, v: 1 }] }),
  slideRight: d => ({ x: [{ t: 0, v: -0.12, ease: 'out' }, { t: d, v: 0 }], opacity: [{ t: 0, v: 0 }, { t: d, v: 1 }] }),
  zoom: d => ({ scale: [{ t: 0, v: 1.6, ease: 'out' }, { t: d, v: 1 }], opacity: [{ t: 0, v: 0 }, { t: d, v: 1 }] }),
  spin: d => ({ rotate: [{ t: 0, v: -180, ease: 'out' }, { t: d, v: 0 }], scale: [{ t: 0, v: 0.2, ease: 'out' }, { t: d, v: 1 }] }),
  bounce: d => ({ y: [{ t: 0, v: -0.15, ease: 'in' }, { t: d * 0.6, v: 0, ease: 'out' }, { t: d * 0.8, v: -0.025, ease: 'in' }, { t: d, v: 0 }], opacity: [{ t: 0, v: 0 }, { t: d * 0.2, v: 1 }] }),
  typewriter: () => ({}),
};
// 반복 애니메이션: prop += amp*sin(2π(t/period)) (scale·opacity는 1+...로 곱)
const LOOP = {
  pulse: { prop: 'scale', amp: 0.06, period: 0.8 },
  wiggle: { prop: 'rotate', amp: 6, period: 0.5 },
  float: { prop: 'y', amp: 0.012, period: 2 },
  bounce: { prop: 'y', amp: -0.02, period: 0.6, abs: true },
  spin: { prop: 'rotate', amp: 360, period: 2, linear: true },
};

const INV = { in: 'out', out: 'in', inOut: 'inOut', linear: 'linear', hold: 'hold' };
function mirror(kfs, total) {
  // 들어오기 애니메이션을 시간 반대로 뒤집어 '나가기'로(끝에서 d초 동안). 구간 이징 E(p)는 1-E(1-p)가 되므로 in↔out
  const k = [...kfs].sort((a, b) => a.t - b.t);
  const out = [];
  for (let i = k.length - 1; i >= 0; i--) {
    const segEase = i > 0 ? INV[k[i - 1].ease || 'linear'] : undefined;
    out.push({ t: total - k[i].t, v: k[i].v, ...(segEase && segEase !== 'linear' ? { ease: segEase } : {}) });
  }
  return out;
}

/** 항목 → 속성별 항 목록. item.duration(오버레이) 또는 dur 인자 사용 */
export function terms(item, dur = item.duration) {
  const out = Object.fromEntries(PROPS.map(p => [p, []]));
  for (const p of PROPS) if (item.keyframes?.[p]?.length) out[p].push({ kind: 'kf', kfs: item.keyframes[p] });
  const ai = item.animIn, ao = item.animOut, lp = item.loopAnim;
  if (ai && IN[ai.type]) {
    const d = Math.min(ai.duration ?? 0.4, dur);
    for (const [p, kfs] of Object.entries(IN[ai.type](d))) out[p].push({ kind: 'kf', kfs });
  }
  if (ao && IN[ao.type]) {
    const d = Math.min(ao.duration ?? 0.4, dur);
    for (const [p, kfs] of Object.entries(IN[ao.type](d))) out[p].push({ kind: 'kf', kfs: mirror(kfs, dur) });
  }
  if (lp && LOOP[lp.type]) { const L = LOOP[lp.type]; out[L.prop].push({ kind: 'sin', ...L, period: lp.duration ?? L.period }); }
  return out;
}

function termValue(tm, t) {
  if (tm.kind === 'kf') return kfValue(tm.kfs, t);
  if (tm.linear) return tm.amp * (t / tm.period);
  const s = Math.sin(2 * Math.PI * t / tm.period);
  return tm.amp * (tm.abs ? Math.abs(s) : s);
}
function termExpr(tm, T) {
  if (tm.kind === 'kf') return kfExpr(tm.kfs, T);
  if (tm.linear) return `${num(tm.amp)}*(${T})/${num(tm.period)}`;
  const s = `sin(2*PI*(${T})/${num(tm.period)})`;
  return `${num(tm.amp)}*${tm.abs ? `abs(${s})` : s}`;
}

/** 속성값 = base ⊕ 항들. base: transform 값(x,y,rotate) 또는 1(scale·opacity 배수) */
export function valueAt(tms, prop, base, t) {
  let v = base;
  for (const tm of tms[prop] || []) {
    const x = termValue(tm, t);
    if (MUL[prop]) v *= tm.kind === 'sin' ? 1 + x : x; else v += x;
  }
  return v;
}
export function exprOf(tms, prop, base, T) {
  const list = tms[prop] || [];
  if (!list.length) return num(base);
  const parts = list.map(tm => { const e = termExpr(tm, T); return MUL[prop] && tm.kind === 'sin' ? `(1+${e})` : `(${e})`; });
  return MUL[prop] ? `${num(base)}*${parts.join('*')}` : `${num(base)}+${parts.join('+')}`;
}
export const isAnimated = (tms, prop) => (tms[prop] || []).some(tm => tm.kind !== 'kf' || new Set(tm.kfs.map(k => k.v)).size > 1);

/** 키프레임·애니메이션이 만들 수 있는 최대 배율(ffmpeg에서 회전 캔버스·확대 기준 크기를 정할 때) */
export function maxScale(tms, base, dur, step = 1 / 30) {
  let m = base;
  const ts = [];
  for (let t = 0; t <= dur + 1e-9; t += step) ts.push(t);
  for (const tm of tms.scale || []) if (tm.kind === 'kf') ts.push(...tm.kfs.map(k => k.t));
  for (const t of ts) m = Math.max(m, valueAt(tms, 'scale', base, t));
  return m;
}

/** 타자기 효과: t초에 보일 글자 수 */
export function typedChars(item, t) {
  const n = [...(item.text || '')].length;
  if (item.animIn?.type !== 'typewriter') return n;
  const d = item.animIn.duration ?? 1;
  return Math.max(0, Math.min(n, Math.floor((t / d) * n + 1e-9)));
}
