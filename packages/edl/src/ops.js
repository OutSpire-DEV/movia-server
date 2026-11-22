// 편집 동작. 모두 '새 EDL을 돌려주는 순수 함수'라 React(useReducer)·바닐라 어디서나 그대로 쓴다.
import { itemDuration, layoutMain, sourceTimeAt, speedSegments } from './time.js';

const clone = o => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));
let seq = 0;
export function newId(prefix = 'i', edl) {
  const used = new Set([...(edl?.main || []), ...(edl?.overlays || []), ...(edl?.audio || [])].map(x => x.id));
  let id;
  do { id = `${prefix}${(++seq).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`; } while (used.has(id));
  return id;
}

export function emptyEdl(aspect = '9:16') {
  return { version: 1, canvas: { aspect, background: { type: 'blur', blur: 24, color: '#000000' } },
    export: { resolution: 720, fps: 30, quality: 'standard' }, assets: {}, main: [], overlays: [], audio: [] };
}

const findIn = (edl, id) => {
  for (const key of ['main', 'overlays', 'audio']) { const i = (edl[key] || []).findIndex(x => x.id === id); if (i >= 0) return [key, i]; }
  return [null, -1];
};

export function addAsset(edl, id, asset) { const e = clone(edl); e.assets[id] = asset; return e; }

export function addClip(edl, assetId, opts = {}) {
  const e = clone(edl), a = e.assets[assetId];
  const item = a.kind === 'image'
    ? { id: newId('c', e), type: 'image', asset: assetId, duration: opts.duration ?? 3 }
    : { id: newId('c', e), type: 'clip', asset: assetId, in: 0, out: a.duration ?? 5, speed: 1, volume: 1 };
  e.main.splice(opts.index ?? e.main.length, 0, item);
  return e;
}

/** 타임라인 시각 t에서 메인 항목을 둘로 나눈다(속도·역재생 반영해 원본 위치 계산) */
export function splitAt(edl, t) {
  const e = clone(edl), lay = layoutMain(e);
  const hit = lay.items.find(x => t > x.start + 0.05 && t < x.end - 0.05);
  if (!hit) return edl;
  const it = e.main[hit.index], local = t - hit.start;
  const right = { ...clone(it), id: newId('c', e) };
  if (it.type === 'clip') {
    const src = sourceTimeAt(it, local);
    if (it.speedCurve) { // 곡선은 구간을 나누면 모양이 달라지므로 그 지점 속도로 고정
      const seg = speedSegments(it); const p = Math.min(0.999, Math.abs(src - (it.reverse ? it.out : it.in)) / Math.max(1e-6, it.out - it.in));
      const sp = seg[Math.floor(p * seg.length)].speed; delete it.speedCurve; delete right.speedCurve; it.speed = right.speed = sp;
    }
    if (it.reverse) { right.out = src; it.in = src; } else { it.out = src; right.in = src; }
  } else { right.duration = it.duration - local; it.duration = local; }
  delete it.transition; // 전환은 오른쪽 조각(원래 끝)에 남김
  delete it.fadeOut; delete right.fadeIn;
  e.main.splice(hit.index + 1, 0, right);
  return e;
}

export function remove(edl, id) { const e = clone(edl), [k, i] = findIn(e, id); if (k) e[k].splice(i, 1); return e; }
export function duplicate(edl, id) {
  const e = clone(edl), [k, i] = findIn(e, id); if (!k) return edl;
  const c = { ...clone(e[k][i]), id: newId('d', e) };
  if (k !== 'main') c.start = (c.start ?? 0) + (k === 'overlays' ? c.duration : 0);
  e[k].splice(i + 1, 0, c); return e;
}
export function move(edl, id, toIndex) {
  const e = clone(edl), [k, i] = findIn(e, id); if (!k) return edl;
  const [x] = e[k].splice(i, 1); e[k].splice(Math.max(0, Math.min(toIndex, e[k].length)), 0, x); return e;
}
/** 경로로 값 바꾸기: update(edl, id, 'transform.scale', 1.2). undefined면 지움 */
export function update(edl, id, path, value) {
  const e = clone(edl), [k, i] = findIn(e, id); if (!k) return edl;
  const keys = path.split('.'); let o = e[k][i];
  for (const key of keys.slice(0, -1)) o = o[key] ??= {};
  if (value === undefined) delete o[keys.at(-1)]; else o[keys.at(-1)] = value;
  return e;
}
export function trim(edl, id, { in: tin, out: tout }) {
  const e = clone(edl), [k, i] = findIn(e, id); if (!k) return edl;
  const it = e[k][i], a = e.assets[it.asset];
  if (tin != null) it.in = Math.max(0, Math.min(tin, (it.out ?? a?.duration ?? 0) - 0.1));
  if (tout != null) it.out = Math.min(a?.duration ?? tout, Math.max(tout, (it.in ?? 0) + 0.1));
  return e;
}
/** 지금 위치 화면을 멈춘 정지 프레임(기본 1초)을 그 자리에 끼워 넣는다 */
export function freezeAt(edl, t, duration = 1) {
  let e = splitAt(edl, t);
  const lay = layoutMain(e);
  const idx = lay.items.findIndex(x => Math.abs(x.start - t) < 0.06);
  const at = idx >= 0 ? idx : lay.items.findIndex(x => t >= x.start && t < x.end);
  if (at < 0) return edl;
  const src = e.main[at];
  if (src.type !== 'clip') return edl;
  e = clone(e);
  const fr = { id: newId('f', e), type: 'freeze', asset: src.asset, at: sourceTimeAt(src, 0), duration,
    ...(src.transform ? { transform: clone(src.transform) } : {}), ...(src.adjust ? { adjust: clone(src.adjust) } : {}), ...(src.filter ? { filter: clone(src.filter) } : {}) };
  e.main.splice(at, 0, fr);
  return e;
}
export function addOverlay(edl, ov) { const e = clone(edl); e.overlays.push({ id: newId('o', e), ...ov }); return e; }
export function addAudio(edl, au) { const e = clone(edl); e.audio.push({ id: newId('a', e), volume: 1, ...au }); return e; }
export function setCanvas(edl, patch) { const e = clone(edl); Object.assign(e.canvas, patch); return e; }
export function setExport(edl, patch) { const e = clone(edl); Object.assign(e.export, patch); return e; }
export function find(edl, id) { const [k, i] = findIn(edl, id); return k ? edl[k][i] : null; }
export { itemDuration };
