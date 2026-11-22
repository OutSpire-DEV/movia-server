// MOVIA 편집기 데모 UI(바닐라 JS). 코어(packages/edl)와 미리보기(preview.js)는 UI와 분리돼 있어서
// 팀 리액트 앱은 이 파일 대신 자기 컴포넌트로 같은 함수(ops.*, History, Preview)를 부르면 된다.
import * as ops from '../../../packages/edl/src/ops.js';
import { History } from '../../../packages/edl/src/history.js';
import { layoutMain, totalDuration, itemDuration } from '../../../packages/edl/src/time.js';
import { kfValue, valueAt, terms } from '../../../packages/edl/src/kf.js';
import { parseCube, lutToStrip } from '../../worker/demo/harmony.js';
import { Preview } from './preview.js';

const $ = id => document.getElementById(id);
const ROOT = '../../';                        // 저장소 루트(기본 에셋·업로드 파일 위치)
const blobs = new Map();                      // 업로드 전 미리보기용 blob URL(src → url)
const urlOf = src => blobs.get(src) || ROOT + src;
let server = false;                           // 로컬 렌더 서버(apps/render-worker/server.js) 연결 여부

const preview = new Preview($('view'), { url: urlOf, assetBase: ROOT });
const history = new History(ops.emptyEdl('9:16'));
let edl = history.present, sel = null, tab = 'edit';
const commit = next => { if (next && next !== edl) { edl = history.push(next); refresh(); } };
const toast = msg => { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2200); };
const fmt = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

const LUTS = { warm_film: '따뜻한 필름', cool_night: '차가운 밤', mono_soft: '흑백', punch: '선명하게' };
const TRANS = { fade: '페이드', fadeblack: '검정으로', fadewhite: '흰색으로', dissolve: '디졸브', wipeleft: '밀어내기 ←', wiperight: '밀어내기 →', wipeup: '밀어내기 ↑', wipedown: '밀어내기 ↓',
  slideleft: '슬라이드 ←', slideright: '슬라이드 →', slideup: '슬라이드 ↑', slidedown: '슬라이드 ↓', circleopen: '원 열기', circleclose: '원 닫기', zoomin: '확대', radial: '시계', pixelize: '픽셀', smoothleft: '부드럽게 ←', smoothright: '부드럽게 →' };
const ANIMS_IN = { none: '없음', fade: '페이드', pop: '튀어나오기', slideUp: '아래에서', slideDown: '위에서', slideLeft: '오른쪽에서', slideRight: '왼쪽에서', zoom: '줌', spin: '회전', bounce: '통통', typewriter: '타자기' };
const LOOPS = { none: '없음', pulse: '두근', wiggle: '흔들', float: '둥실', bounce: '통통', spin: '빙글' };
const FONTS = { blackhansans: '블랙한산스', dohyeon: '도현', anton: 'Anton', pacifico: 'Pacifico' };
const CURVES = { '느리게→빠르게': [0.4, 0.7, 1, 1.8, 2.5], '빠르게→느리게': [2.5, 1.8, 1, 0.7, 0.4], '가운데 강조': [1.6, 1, 0.35, 1, 1.6], '물결': [1, 2, 0.6, 2, 1], '점프': [2, 2, 0.3, 2, 2] };
const SFX = { whoosh: '휙', pop: '뽁', clap: '짝', ding: '띵', riser: '상승' };

// ───────── 미디어 가져오기 ─────────
async function probeLocal(file, url) {
  if (file.type.startsWith('image/')) { const im = new Image(); im.src = url; await im.decode(); return { kind: 'image', width: im.naturalWidth, height: im.naturalHeight }; }
  const el = document.createElement(file.type.startsWith('audio/') ? 'audio' : 'video'); el.preload = 'metadata'; el.src = url;
  await new Promise((r, j) => { el.onloadedmetadata = r; el.onerror = j; });
  return { kind: el.tagName === 'AUDIO' ? 'audio' : 'video', duration: el.duration, width: el.videoWidth, height: el.videoHeight };
}
async function importFile(file, asOverlay = false) {
  const url = URL.createObjectURL(file);
  const info = await probeLocal(file, url);
  let src = `local/${file.name}`;
  if (server) {
    try {
      const r = await fetch(`/api/v1/uploads?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
      if (r.ok) { const j = (await r.json()).data; src = j.src; if (j.hasAudio != null) info.hasAudio = j.hasAudio; }
    } catch { /* 서버 없으면 미리보기만 */ }
  }
  blobs.set(src, url);
  const id = ops.newId('m', edl);
  let next = ops.addAsset(edl, id, { kind: info.kind, src, ...(info.duration ? { duration: +info.duration.toFixed(3) } : {}), ...(info.width ? { width: info.width, height: info.height } : {}), ...(info.hasAudio != null ? { hasAudio: info.hasAudio } : {}) });
  if (info.kind === 'audio') next = ops.addAudio(next, { asset: id, role: 'music', start: +preview.t.toFixed(2), in: 0, out: info.duration, volume: 1 });
  else if (asOverlay) next = ops.addOverlay(next, { type: info.kind === 'video' ? 'video' : 'image', asset: id, start: +preview.t.toFixed(2), duration: Math.min(3, info.duration || 3), volume: 0, transform: { scale: 0.45, x: 0.2, y: -0.2 } });
  else next = ops.addClip(next, id);
  commit(next);
  return id;
}
$('import').onchange = async e => { for (const f of e.target.files) await importFile(f); e.target.value = ''; };

// ───────── 컨트롤 도우미 ─────────
const panel = $('panel');
function h3(t) { const e = document.createElement('h3'); e.textContent = t; panel.append(e); }
function hint(t) { const e = document.createElement('p'); e.className = 'hint'; e.textContent = t; panel.append(e); }
function row(cls = 'btn-row') { const e = document.createElement('div'); e.className = cls; panel.append(e); return e; }
function btn(parent, label, fn, cls = '') { const b = document.createElement('button'); b.textContent = label; b.className = cls; b.onclick = fn; parent.append(b); return b; }
function slider(label, val, min, max, step, onCommit, fmtv = v => (+v).toFixed(2)) {
  const r = row('ctl'), l = document.createElement('label'), i = document.createElement('input'), o = document.createElement('output');
  l.textContent = label; i.type = 'range'; i.min = min; i.max = max; i.step = step; i.value = val; o.textContent = fmtv(val);
  i.oninput = () => { o.textContent = fmtv(i.value); onCommit(+i.value, true); };
  i.onchange = () => onCommit(+i.value, false);
  r.append(l, i, o); return i;
}
function select(label, val, options, onChange) {
  const r = row('ctl wide2'), l = document.createElement('label'), s = document.createElement('select');
  l.textContent = label;
  for (const [k, v] of Object.entries(options)) { const o = document.createElement('option'); o.value = k; o.textContent = v; s.append(o); }
  s.value = val ?? Object.keys(options)[0]; s.onchange = () => onChange(s.value); r.append(l, s); return s;
}
// 슬라이더를 움직이는 동안은 미리보기만 바꾸고(live), 놓을 때 기록(되돌리기 단위)
function live(id, path, v, isLive) {
  const next = ops.update(edl, id, path, v);
  if (isLive) { preview.setEdl(next); edl = next; history.present = next; }
  else { edl = history.present = history.past.length || history.present ? history.present : next; commit(ops.update(history.past.at(-1) ? edl : edl, id, path, v)); }
}
function setLive(id, path) { return (v, isLive) => { const next = ops.update(edl, id, path, v); if (isLive) { edl = next; preview.setEdl(next); } else { edl = next; history.push(next); refresh(); } }; }
// 위 setLive는 live 중에도 edl을 갱신하지만 history에는 놓을 때 한 번만 쌓는다

// ───────── 패널 ─────────
const TABS = { edit: '편집', adjust: '보정·필터', canvas: '캔버스', text: '텍스트', sticker: '스티커', audio: '음악·소리', pip: 'PIP', keys: '키프레임' };
function renderTabs() {
  const nav = $('tabs'); nav.innerHTML = '';
  for (const [k, v] of Object.entries(TABS)) btn(nav, v, () => { tab = k; renderPanel(); renderTabs(); }, tab === k ? 'on' : '');
}
const selected = () => (sel ? ops.find(edl, sel) : null);
const kindOf = it => (!it ? null : edl.main.includes(it) ? 'main' : (edl.overlays || []).includes(it) ? 'overlay' : 'audio');

function renderPanel() {
  panel.innerHTML = '';
  const it = selected(), kind = kindOf(it);
  ({ edit: panelEdit, adjust: panelAdjust, canvas: panelCanvas, text: panelText, sticker: panelSticker, audio: panelAudio, pip: panelPip, keys: panelKeys })[tab](it, kind);
}

function panelEdit(it, kind) {
  h3('타임라인');
  const r = row();
  btn(r, '지금 위치에서 분할', () => commit(ops.splitAt(edl, preview.t)));
  btn(r, '정지 프레임 1초', () => commit(ops.freezeAt(edl, preview.t, 1)));
  if (!it) { hint('아래 타임라인에서 클립을 누르면 속도·역재생·회전 등을 바꿀 수 있습니다. 먼저 "미디어 추가"로 영상을 넣으세요.'); return; }
  const r2 = row();
  btn(r2, '복제', () => commit(ops.duplicate(edl, it.id)));
  btn(r2, '삭제', () => { commit(ops.remove(edl, it.id)); sel = null; refresh(); }, 'danger');
  if (kind === 'main') {
    const i = edl.main.indexOf(it);
    btn(r2, '앞으로', () => commit(ops.move(edl, it.id, i - 1)), '').disabled = i === 0;
    btn(r2, '뒤로', () => commit(ops.move(edl, it.id, i + 1))).disabled = i === edl.main.length - 1;
  }
  if (kind !== 'main') { panelOverlayBasics(it, kind); return; }
  if (it.type === 'clip') {
    h3('속도');
    slider('배속', it.speed ?? 1, 0.25, 4, 0.05, setLive(it.id, 'speed'), v => `${(+v).toFixed(2)}x`);
    const rc = row();
    for (const [name, vs] of Object.entries(CURVES)) btn(rc, name, () => commit(ops.update(edl, it.id, 'speedCurve', vs.map((v, k) => ({ p: k / (vs.length - 1), v })))), it.speedCurve && JSON.stringify(it.speedCurve.map(p => p.v)) === JSON.stringify(vs) ? 'on' : '');
    if (it.speedCurve) {
      it.speedCurve.forEach((pt, k) => slider(`곡선 ${Math.round(pt.p * 100)}%`, pt.v, 0.2, 4, 0.05, (v, l) => { const c = it.speedCurve.map((q, j) => (j === k ? { ...q, v } : q)); setLive(it.id, 'speedCurve')(c, l); }, v => `${(+v).toFixed(2)}x`));
      btn(row(), '곡선 끄기', () => commit(ops.update(edl, it.id, 'speedCurve', undefined)));
    }
    hint(`원본 ${(it.out - it.in).toFixed(2)}초 → 타임라인 ${itemDuration(it).toFixed(2)}초`);
    const rr = row();
    btn(rr, it.reverse ? '역재생 켜짐' : '역재생', () => commit(ops.update(edl, it.id, 'reverse', !it.reverse)), it.reverse ? 'on' : '');
    h3('소리');
    slider('볼륨', it.volume ?? 1, 0, 2, 0.05, setLive(it.id, 'volume'));
    slider('페이드 인', it.fadeIn ?? 0, 0, 3, 0.1, setLive(it.id, 'fadeIn'));
    slider('페이드 아웃', it.fadeOut ?? 0, 0, 3, 0.1, setLive(it.id, 'fadeOut'));
  } else if (it.type === 'freeze' || it.type === 'image') {
    slider('길이(초)', it.duration, 0.2, 10, 0.1, setLive(it.id, 'duration'));
  }
  panelTransform(it, true);
  h3('다음 클립으로 전환');
  const i = edl.main.indexOf(it);
  if (i === edl.main.length - 1) hint('마지막 클립에는 전환이 없습니다.');
  else {
    select('효과', it.transition?.type || 'none', { none: '없음', ...TRANS }, v => commit(ops.update(edl, it.id, 'transition', v === 'none' ? undefined : { type: v, duration: it.transition?.duration ?? 0.5 })));
    if (it.transition) slider('길이', it.transition.duration, 0.1, 2, 0.05, setLive(it.id, 'transition.duration'));
  }
}

function panelTransform(it, isMain) {
  const tr = it.transform || {};
  h3('회전·반전·크롭·위치');
  const r = row();
  btn(r, '90° 회전', () => commit(ops.update(edl, it.id, 'transform.orient', ((tr.orient || 0) + 90) % 360)));
  btn(r, '좌우 반전', () => commit(ops.update(edl, it.id, 'transform.flipH', !tr.flipH)), tr.flipH ? 'on' : '');
  btn(r, '상하 반전', () => commit(ops.update(edl, it.id, 'transform.flipV', !tr.flipV)), tr.flipV ? 'on' : '');
  slider('크기', tr.scale ?? (isMain ? 1 : 0.3), 0.1, isMain ? 3 : 1.5, 0.01, setLive(it.id, 'transform.scale'));
  slider('가로 위치', tr.x ?? 0, -0.6, 0.6, 0.01, setLive(it.id, 'transform.x'));
  slider('세로 위치', tr.y ?? 0, -0.6, 0.6, 0.01, setLive(it.id, 'transform.y'));
  slider('각도', tr.rotate ?? 0, -180, 180, 1, setLive(it.id, 'transform.rotate'), v => `${v}°`);
  if (it.type !== 'text' && it.type !== 'sticker') {
    const c = tr.crop || { x: 0, y: 0, w: 1, h: 1 };
    const setC = k => (v, l) => { const n = { ...c, [k]: v }; n.w = Math.min(n.w, 1 - n.x); n.h = Math.min(n.h, 1 - n.y); setLive(it.id, 'transform.crop')(n, l); };
    slider('크롭 왼쪽', c.x, 0, 0.9, 0.01, setC('x')); slider('크롭 위', c.y, 0, 0.9, 0.01, setC('y'));
    slider('크롭 너비', c.w, 0.1, 1, 0.01, setC('w')); slider('크롭 높이', c.h, 0.1, 1, 0.01, setC('h'));
  }
}

function panelAdjust(it, kind) {
  if (!it || kind === 'audio' || it.type === 'text') { hint('영상·사진·PIP 클립을 선택하세요.'); return; }
  h3('필터');
  select('필터', it.filter?.lut || 'none', { none: '없음', ...LUTS }, async v => { if (v !== 'none') await preview.loadLut(v, parseCube, lutToStrip); commit(ops.update(edl, it.id, 'filter', v === 'none' ? undefined : { lut: v, amount: it.filter?.amount ?? 0.8 })); });
  if (it.filter) slider('세기', it.filter.amount ?? 1, 0, 1, 0.05, setLive(it.id, 'filter.amount'));
  btn(row(), '이 필터를 모든 클립에', () => { let n = edl; for (const m of n.main) n = ops.update(n, m.id, 'filter', it.filter ? { ...it.filter } : undefined); commit(n); toast('모든 클립에 같은 필터'); });
  h3('보정');
  const a = it.adjust || {};
  for (const [k, label, min] of [['brightness', '밝기', -1], ['contrast', '대비', -1], ['saturation', '채도', -1], ['temperature', '색온도', -1], ['hue', '색조', -1], ['fade', '바랜 느낌', 0], ['vignette', '비네트', 0], ['sharpen', '선명도', -1]])
    slider(label, a[k] ?? 0, min, 1, 0.02, setLive(it.id, `adjust.${k}`));
  hint('선명도는 내보낸 영상에만 반영됩니다(미리보기 생략).');
  btn(row(), '보정 초기화', () => commit(ops.update(edl, it.id, 'adjust', undefined)));
}

function panelCanvas() {
  h3('화면 비율');
  const r = row();
  for (const a of ['9:16', '1:1', '4:5', '16:9', '3:4', '4:3', '2:3', '21:9']) btn(r, a, () => commit(ops.setCanvas(edl, { aspect: a })), edl.canvas.aspect === a ? 'on' : '');
  h3('배경');
  const bg = edl.canvas.background || { type: 'blur', blur: 24 };
  const r2 = row();
  btn(r2, '흐림', () => commit(ops.setCanvas(edl, { background: { ...bg, type: 'blur' } })), bg.type === 'blur' ? 'on' : '');
  btn(r2, '단색', () => commit(ops.setCanvas(edl, { background: { ...bg, type: 'color', color: bg.color || '#000000' } })), bg.type === 'color' ? 'on' : '');
  if (bg.type === 'blur') slider('흐림 정도', bg.blur ?? 24, 0, 80, 1, (v, l) => { const n = ops.setCanvas(edl, { background: { ...bg, blur: v } }); edl = n; if (l) preview.setEdl(n); else { history.push(n); refresh(); } }, v => `${v}`);
  else { const c = document.createElement('input'); c.type = 'color'; c.value = bg.color || '#000000'; c.onchange = () => commit(ops.setCanvas(edl, { background: { ...bg, color: c.value } })); row().append(c); }
}

function panelText(it, kind) {
  h3('텍스트 추가');
  const r = row(), inp = document.createElement('input'); inp.type = 'text'; inp.placeholder = '글자 입력'; inp.maxLength = 200; inp.style.flex = '1';
  r.append(inp);
  btn(r, '추가', () => { if (!inp.value.trim()) return toast('글자를 입력하세요');
    const n = ops.addOverlay(edl, { type: 'text', text: inp.value, start: +preview.t.toFixed(2), duration: 3, style: { font: 'blackhansans', size: 0.06, color: '#ffffff', stroke: '#111111', strokeWidth: 0.08 }, transform: { x: 0, y: -0.3 }, animIn: { type: 'pop', duration: 0.4 } });
    sel = n.overlays.at(-1).id; commit(n); });
  if (it?.type !== 'text') { hint('타임라인의 텍스트를 누르면 글꼴·색·애니메이션을 바꿀 수 있습니다.'); return; }
  h3('내용·글꼴');
  const ti = document.createElement('input'); ti.type = 'text'; ti.value = it.text; ti.maxLength = 200; ti.style.width = '100%';
  ti.onchange = () => commit(ops.update(edl, it.id, 'text', ti.value)); row().append(ti);
  const st = it.style || {};
  select('글꼴', st.font || 'blackhansans', FONTS, v => commit(ops.update(edl, it.id, 'style.font', v)));
  slider('크기', st.size ?? 0.06, 0.02, 0.2, 0.005, setLive(it.id, 'style.size'));
  const rc = row();
  for (const [k, label] of [['color', '글자색'], ['stroke', '테두리'], ['background', '배경']]) {
    const l = document.createElement('label'); l.className = 'btn'; l.textContent = label;
    const c = document.createElement('input'); c.type = 'color'; c.value = st[k] || (k === 'color' ? '#ffffff' : '#000000');
    c.onchange = () => { let n = ops.update(edl, it.id, `style.${k}`, c.value); if (k === 'stroke' && !st.strokeWidth) n = ops.update(n, it.id, 'style.strokeWidth', 0.08); commit(n); };
    l.append(c); rc.append(l);
  }
  slider('테두리 두께', st.strokeWidth ?? 0, 0, 0.3, 0.01, setLive(it.id, 'style.strokeWidth'));
  if (st.background) { slider('배경 진하기', st.backgroundOpacity ?? 0.8, 0, 1, 0.05, setLive(it.id, 'style.backgroundOpacity')); btn(row(), '배경 없애기', () => commit(ops.update(edl, it.id, 'style.background', undefined))); }
  panelOverlayBasics(it, kind);
}

function panelOverlayBasics(it, kind) {
  if (kind === 'audio') { panelAudioItem(it); return; }
  h3('시간');
  slider('시작(초)', it.start, 0, Math.max(1, totalDuration(edl)), 0.05, setLive(it.id, 'start'));
  slider('길이(초)', it.duration, 0.2, Math.max(1, totalDuration(edl)), 0.05, setLive(it.id, 'duration'));
  h3('애니메이션');
  select('들어오기', it.animIn?.type || 'none', ANIMS_IN, v => commit(ops.update(edl, it.id, 'animIn', v === 'none' ? undefined : { type: v, duration: v === 'typewriter' ? 1 : 0.4 })));
  if (it.animIn) slider('들어오기 길이', it.animIn.duration ?? 0.4, 0.1, 3, 0.05, setLive(it.id, 'animIn.duration'));
  const outs = { ...ANIMS_IN }; delete outs.typewriter;
  select('나가기', it.animOut?.type || 'none', outs, v => commit(ops.update(edl, it.id, 'animOut', v === 'none' ? undefined : { type: v, duration: 0.4 })));
  select('반복', it.loopAnim?.type || 'none', LOOPS, v => commit(ops.update(edl, it.id, 'loopAnim', v === 'none' ? undefined : { type: v })));
  slider('투명도', it.opacity ?? 1, 0, 1, 0.05, setLive(it.id, 'opacity'));
  panelTransform(it, false);
}

async function stickerList() { if (!stickerList.c) { try { stickerList.c = await (await fetch(`${ROOT}assets/stickers/stickers.json`)).json(); } catch { stickerList.c = {}; } } return stickerList.c; }
async function panelSticker(it, kind) {
  h3('스티커(직접 만든 CC0 그림)');
  const g = row('grid'), list = await stickerList();
  for (const [name, meta] of Object.entries(list)) {
    const b = btn(g, name, () => {
      let n = edl; const aid = `st_${name}`;
      if (!n.assets[aid]) n = ops.addAsset(n, aid, { ...meta });
      n = ops.addOverlay(n, { type: 'sticker', asset: aid, start: +preview.t.toFixed(2), duration: 2.5, transform: { scale: 0.25, x: 0.2, y: -0.2 }, animIn: { type: 'pop', duration: 0.4 }, loopAnim: { type: 'wiggle' } });
      sel = n.overlays.at(-1).id; commit(n);
    });
    const th = document.createElement('span'); th.className = 'thumb'; th.style.backgroundImage = `url(${ROOT}${meta.src})`; b.prepend(th);
  }
  if (it && kind === 'overlay' && it.type === 'sticker') panelOverlayBasics(it, kind);
}

function panelAudio(it, kind) {
  h3('배경 음악');
  btn(row(), '기본 비트 넣기(직접 만든 CC0)', () => {
    let n = edl; if (!n.assets.music_beat) n = ops.addAsset(n, 'music_beat', { kind: 'audio', src: 'assets/music/movia_beat_100bpm.m4a', duration: 28.8, license: 'CC0 (MOVIA 자체 제작)' });
    n = ops.addAudio(n, { asset: 'music_beat', role: 'music', start: 0, in: 0, volume: 0.7, fadeIn: 0.5, fadeOut: 1, loop: true }); sel = n.audio.at(-1).id; commit(n);
  });
  hint('내 음악 파일은 위 "미디어 추가"로 넣습니다. 저작권이 있는 곡은 올리지 마세요.');
  h3('효과음');
  const r = row();
  for (const [k, v] of Object.entries(SFX)) btn(r, v, () => {
    let n = edl; const aid = `sfx_${k}`; if (!n.assets[aid]) n = ops.addAsset(n, aid, { kind: 'audio', src: `assets/sfx/${k}.m4a`, license: 'CC0 (MOVIA 자체 제작)' });
    n = ops.addAudio(n, { asset: aid, role: 'sfx', start: +preview.t.toFixed(2), volume: 1 }); sel = n.audio.at(-1).id; commit(n);
  });
  h3('녹음(보이스오버)');
  const rr = row();
  const recBtn = btn(rr, rec ? '녹음 멈추기' : '지금 위치부터 녹음', toggleRec, rec ? 'on' : '');
  hint('녹음하는 동안 영상이 재생됩니다. 끝나면 녹음이 오디오 트랙에 들어갑니다.');
  recBtn.title = '마이크 권한이 필요합니다';
  if (it && kind === 'audio') panelAudioItem(it);
}
function panelAudioItem(it) {
  h3('선택한 소리');
  const a = edl.assets[it.asset] || {};
  slider('볼륨', it.volume ?? 1, 0, 2, 0.05, setLive(it.id, 'volume'));
  slider('시작(초)', it.start, 0, Math.max(1, totalDuration(edl)), 0.05, setLive(it.id, 'start'));
  if (a.duration) { slider('자르기 앞', it.in ?? 0, 0, a.duration, 0.05, setLive(it.id, 'in')); slider('자르기 뒤', it.out ?? a.duration, 0, a.duration, 0.05, setLive(it.id, 'out')); }
  slider('페이드 인', it.fadeIn ?? 0, 0, 5, 0.1, setLive(it.id, 'fadeIn'));
  slider('페이드 아웃', it.fadeOut ?? 0, 0, 5, 0.1, setLive(it.id, 'fadeOut'));
  btn(row(), it.loop ? '반복 켜짐' : '끝까지 반복', () => commit(ops.update(edl, it.id, 'loop', !it.loop)), it.loop ? 'on' : '');
}

let rec = null;
async function toggleRec() {
  if (rec) { rec.stop(); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find(t => MediaRecorder.isTypeSupported(t));
    const chunks = [], start = preview.t; rec = new MediaRecorder(stream, { mimeType: type });
    rec.ondataavailable = e => chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach(t => t.stop()); preview.pause();
      const ext = type.includes('mp4') ? 'm4a' : 'webm';
      const file = new File(chunks, `voice_${Date.now()}.${ext}`, { type });
      rec = null;
      const id = await importFile(file); // 오디오로 들어감 → 시작 위치를 녹음 시작점으로
      const au = edl.audio.find(x => x.asset === id); if (au) commit(ops.update(ops.update(edl, au.id, 'start', +start.toFixed(2)), au.id, 'role', 'voiceover'));
      toast('녹음을 넣었습니다'); renderPanel();
    };
    rec.start(); preview.play(); renderPanel();
  } catch (e) { toast('마이크를 켤 수 없음: ' + e.message); rec = null; }
}

function panelPip(it, kind) {
  h3('PIP(화면 속 화면)');
  const r = row(); const l = document.createElement('label'); l.className = 'btn file'; l.textContent = '영상·사진을 PIP로 추가';
  const f = document.createElement('input'); f.type = 'file'; f.accept = 'video/*,image/*'; f.onchange = async () => { if (f.files[0]) { await importFile(f.files[0], true); sel = edl.overlays.at(-1)?.id; refresh(); } };
  l.append(f); r.append(l);
  if (!it || kind !== 'overlay' || (it.type !== 'video' && it.type !== 'image')) { hint('PIP 클립을 선택하면 크로마키·투명도·위치를 바꿀 수 있습니다.'); return; }
  h3('크로마키(초록·파랑 배경 지우기)');
  const k = it.chroma;
  const rk = row();
  btn(rk, '초록 지우기', () => commit(ops.update(edl, it.id, 'chroma', { color: '#00ff00', similarity: 0.3, blend: 0.08 })), k?.color === '#00ff00' ? 'on' : '');
  btn(rk, '파랑 지우기', () => commit(ops.update(edl, it.id, 'chroma', { color: '#0000ff', similarity: 0.3, blend: 0.08 })), k?.color === '#0000ff' ? 'on' : '');
  btn(rk, '끄기', () => commit(ops.update(edl, it.id, 'chroma', undefined)));
  if (k) { slider('범위', k.similarity ?? 0.3, 0.01, 0.8, 0.01, setLive(it.id, 'chroma.similarity')); slider('가장자리', k.blend ?? 0.08, 0, 0.5, 0.01, setLive(it.id, 'chroma.blend')); }
  if (it.type === 'video') slider('PIP 볼륨', it.volume ?? 0, 0, 2, 0.05, setLive(it.id, 'volume'));
  panelOverlayBasics(it, kind);
}

function panelKeys(it, kind) {
  if (!it || kind === 'audio') { hint('영상·텍스트·스티커·PIP를 선택하세요. 지금 위치에 키프레임을 찍으면 그 사이가 자연스럽게 움직입니다.'); return; }
  const lay = layoutMain(edl);
  const start = kind === 'main' ? lay.items.find(x => x.item.id === it.id)?.start ?? 0 : it.start;
  const dur = kind === 'main' ? itemDuration(it) : it.duration;
  const local = +(preview.t - start).toFixed(3);
  h3(`지금 위치: 항목 시작 후 ${local.toFixed(2)}초`);
  if (local < 0 || local > dur) hint('재생 위치가 이 항목 밖에 있습니다. 타임라인에서 위치를 옮기세요.');
  const tr = it.transform || {};
  const base = { x: tr.x ?? 0, y: tr.y ?? 0, scale: kind === 'main' ? (tr.scale ?? 1) : 1, rotate: tr.rotate ?? 0, opacity: it.opacity ?? 1 };
  const NAMES = { scale: '크기', x: '가로', y: '세로', rotate: '각도', opacity: '투명도' };
  const ranges = { scale: [0.1, 3, 0.01], x: [-0.8, 0.8, 0.01], y: [-0.8, 0.8, 0.01], rotate: [-360, 360, 1], opacity: [0, 1, 0.01] };
  const tms = terms(it, dur);
  for (const p of ['scale', 'x', 'y', 'rotate', 'opacity']) {
    const kfs = it.keyframes?.[p] || [];
    const cur = kfs.length ? kfValue(kfs, local) : base[p];
    let val = cur;
    slider(NAMES[p], cur, ...ranges[p], v => { val = v; });
    const r = row();
    btn(r, `${NAMES[p]} 키프레임 찍기`, () => {
      const list = (it.keyframes?.[p] || []).filter(k => Math.abs(k.t - local) > 0.02).concat({ t: Math.max(0, local), v: val, ease: 'inOut' }).sort((a, b) => a.t - b.t);
      commit(ops.update(edl, it.id, `keyframes.${p}`, list));
    });
    if (kfs.length) {
      btn(r, '모두 지우기', () => commit(ops.update(edl, it.id, `keyframes.${p}`, undefined)), 'danger');
      const ul = document.createElement('ul'); ul.className = 'kf-list';
      kfs.forEach((k, j) => { const li = document.createElement('li'); li.textContent = `${k.t.toFixed(2)}초 → ${(+k.v).toFixed(2)} (${k.ease || 'linear'})`;
        const x = document.createElement('button'); x.textContent = '지우기'; x.onclick = () => commit(ops.update(edl, it.id, `keyframes.${p}`, kfs.filter((_, q) => q !== j)));
        li.append(x); ul.append(li); });
      panel.append(ul);
    }
  }
  hint(`지금 계산된 값: 크기 ${valueAt(tms, 'scale', base.scale, local).toFixed(2)}, 각도 ${valueAt(tms, 'rotate', base.rotate, local).toFixed(0)}°`);
}

// ───────── 타임라인 ─────────
const tl = $('tlInner');
const pps = () => +$('zoom').value;
$('zoom').oninput = () => renderTimeline();
function renderTimeline() {
  const lay = layoutMain(edl), total = Math.max(lay.duration, 5) + 2, k = pps();
  tl.innerHTML = ''; tl.style.width = `${total * k}px`;
  const ruler = document.createElement('div'); ruler.className = 'ruler';
  for (let s = 0; s <= total; s += k < 50 ? 2 : 1) { const sp = document.createElement('span'); sp.style.left = `${s * k}px`; sp.textContent = `${s}s`; const i = document.createElement('i'); i.style.left = `${s * k}px`; ruler.append(sp, i); }
  ruler.onpointerdown = e => { const r = tl.getBoundingClientRect(); const mv = ev => preview.seek((ev.clientX - r.left) / k); mv(e); window.onpointermove = mv; window.onpointerup = () => (window.onpointermove = null); };
  tl.append(ruler);
  const track = label => { const t = document.createElement('div'); t.className = 'track'; const l = document.createElement('span'); l.className = 'track-label'; l.textContent = label; t.append(l); tl.append(t); return t; };
  const main = track('메인');
  for (const x of lay.items) {
    const m = x.item, b = block(main, m.id, x.start, x.duration, m.type, `${m.type === 'freeze' ? '정지' : m.type === 'image' ? '사진' : '클립'} ${x.duration.toFixed(1)}s${m.reverse ? ' 역' : ''}${m.speedCurve ? ' 곡선' : m.speed && m.speed !== 1 ? ` ${m.speed}x` : ''}`);
    if (m.type === 'clip') { trimHandle(b, m, 'l'); trimHandle(b, m, 'r'); }
    if (x.transOut) { const tdiv = document.createElement('div'); tdiv.className = 'trans'; tdiv.style.left = `${(x.end - x.transOut / 2) * k}px`; tdiv.textContent = '⇄'; tdiv.title = TRANS[m.transition.type]; main.append(tdiv); }
  }
  // 오버레이·오디오는 겹치지 않게 줄 나누기
  const pack = (items, label, dur, cls, name) => {
    const rows = [];
    for (const it of items) { const s = it.start, e = s + dur(it); let r = rows.find(r => r.end <= s + 1e-6); if (!r) { r = { end: 0, el: track(`${label} ${rows.length + 1}`) }; rows.push(r); } r.end = e; draggable(block(r.el, it.id, s, dur(it), cls(it), name(it)), it); }
  };
  pack(edl.overlays || [], '위 레이어', it => it.duration, it => (it.type === 'image' ? 'imageov' : it.type), it => (it.type === 'text' ? `T ${it.text}` : it.type === 'sticker' ? `스티커 ${it.asset.replace('st_', '')}` : it.type === 'video' ? 'PIP 영상' : 'PIP 사진'));
  pack(edl.audio || [], '소리', it => { const a = edl.assets[it.asset] || {}; return it.loop ? Math.max(0.5, lay.duration - it.start) : Math.max(0.3, (it.out ?? a.duration ?? 1) - (it.in ?? 0)); }, it => it.role || 'music', it => ({ music: '음악', sfx: '효과음', voiceover: '녹음' })[it.role || 'music']);
  const ph = document.createElement('div'); ph.className = 'playhead'; ph.id = 'ph'; tl.append(ph); movePlayhead();
}
function block(parent, id, start, dur, cls, label) {
  const b = document.createElement('div'); b.className = `blk ${cls}${sel === id ? ' sel' : ''}`; b.style.left = `${start * pps()}px`; b.style.width = `${Math.max(14, dur * pps() - 2)}px`;
  b.textContent = label; b.title = label; b.dataset.id = id;
  b.addEventListener('pointerdown', e => { if (e.target.classList.contains('h')) return; sel = id; document.querySelectorAll('.blk.sel').forEach(x => x.classList.remove('sel')); b.classList.add('sel'); showSel(); renderPanel(); });
  parent.append(b); return b;
}
function draggable(b, it) {
  b.addEventListener('pointerdown', e => {
    if (e.target !== b) return; const x0 = e.clientX, s0 = it.start; let moved = false; b.setPointerCapture(e.pointerId);
    b.onpointermove = ev => { const d = (ev.clientX - x0) / pps(); if (Math.abs(d) > 0.02) moved = true; b.style.left = `${Math.max(0, s0 + d) * pps()}px`; };
    b.onpointerup = ev => { b.onpointermove = null; if (moved) commit(ops.update(edl, it.id, 'start', +Math.max(0, s0 + (ev.clientX - x0) / pps()).toFixed(2))); };
  });
}
function trimHandle(b, m, side) {
  const hd = document.createElement('span'); hd.className = `h ${side}`; b.append(hd);
  hd.addEventListener('pointerdown', e => {
    e.stopPropagation(); hd.setPointerCapture(e.pointerId); const x0 = e.clientX, sp = m.speed ?? 1;
    hd.onpointerup = ev => { hd.onpointermove = null; const d = (ev.clientX - x0) / pps() * sp; commit(side === 'l' ? ops.trim(edl, m.id, { in: (m.in ?? 0) + d }) : ops.trim(edl, m.id, { out: m.out + d })); };
    hd.onpointermove = ev => { const d = (ev.clientX - x0); if (side === 'r') b.style.width = `${Math.max(14, parseFloat(b.style.width) + ev.movementX)}px`; else { b.style.left = `${parseFloat(b.style.left) + ev.movementX}px`; b.style.width = `${Math.max(14, parseFloat(b.style.width) - ev.movementX)}px`; } return d; };
  });
}
function movePlayhead() { const ph = $('ph'); if (ph) ph.style.left = `${preview.t * pps()}px`; }
function showSel() { const it = selected(); $('selInfo').textContent = it ? `선택: ${it.type || it.role || ''} ${it.text ? `"${it.text}"` : ''}`.trim() : '선택 없음'; }

// ───────── 재생·키보드·내보내기 ─────────
preview.onTime = t => { $('time').textContent = `${fmt(t)} / ${fmt(preview.duration || 0)}`; movePlayhead(); $('play').textContent = preview.playing ? '멈춤' : '재생'; };
$('play').onclick = () => (preview.playing ? preview.pause() : preview.play(), preview.onTime(preview.t));
$('undo').onclick = () => { edl = history.undo(); refresh(); };
$('redo').onclick = () => { edl = history.redo(); refresh(); };
document.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); $('undo').click(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === 'y') { e.preventDefault(); $('redo').click(); }
  else if (e.key === 's') commit(ops.splitAt(edl, preview.t));
  else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) { commit(ops.remove(edl, sel)); sel = null; refresh(); }
});

$('exportBtn').onclick = () => { renderExport(); $('exportDlg').showModal(); };
function renderExport() {
  const body = $('exportBody'); body.innerHTML = '';
  const add = el => body.append(el);
  const mk = (label, val, opts, key) => { const r = document.createElement('div'); r.className = 'ctl wide2'; const l = document.createElement('label'); l.textContent = label; const s = document.createElement('select');
    for (const [k, v] of Object.entries(opts)) { const o = document.createElement('option'); o.value = k; o.textContent = v; s.append(o); }
    s.value = String(val); s.onchange = () => commit(ops.setExport(edl, { [key]: key === 'quality' ? s.value : +s.value })); r.append(l, s); add(r); };
  mk('해상도', edl.export.resolution, { 480: '480p', 540: '540p', 720: '720p', 1080: '1080p' }, 'resolution');
  mk('fps', edl.export.fps, { 24: '24', 25: '25', 30: '30', 50: '50', 60: '60' }, 'fps');
  mk('화질', edl.export.quality || 'standard', { small: '작게', standard: '보통', high: '높게' }, 'quality');
  const p = document.createElement('p'); p.className = 'hint'; p.textContent = `길이 ${fmt(totalDuration(edl))}. 서버에서 ffmpeg로 렌더합니다.`; add(p);
  const prog = document.createElement('progress'); prog.max = 100; prog.value = 0; prog.hidden = true; add(prog);
  const st = document.createElement('p'); st.className = 'hint'; add(st);
  const r = document.createElement('div'); r.className = 'btn-row'; add(r);
  const go = btn(r, '서버에서 렌더', async () => {
    if (!server) return toast('렌더 서버에 연결되지 않았습니다(apps/render-worker/server.js)');
    if (Object.values(edl.assets).some(a => a.src.startsWith('local/'))) return toast('업로드되지 않은 파일이 있습니다');
    go.disabled = true; prog.hidden = false; st.textContent = '대기 중';
    const j = await (await fetch('/api/v1/renders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ edl }) })).json();
    if (!j.data) { st.textContent = j.error?.message || '실패'; go.disabled = false; return; }
    const poll = async () => {
      const s = (await (await fetch(`/api/v1/renders/${j.data.id}`)).json()).data;
      prog.value = s.progress || 0; st.textContent = `${s.status} ${s.progress || 0}%`;
      if (s.status === 'DONE') { st.innerHTML = ''; const a = document.createElement('a'); a.href = s.url; a.textContent = 'mp4 받기'; a.download = 'movia.mp4'; a.style.color = 'var(--accent)'; st.append(a); go.disabled = false; window.__lastRender = s; }
      else if (s.status === 'FAILED') { st.textContent = '실패: ' + s.error; go.disabled = false; }
      else setTimeout(poll, 700);
    };
    poll();
  }, 'primary');
  btn(r, 'EDL(JSON) 받기', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(edl, null, 2)], { type: 'application/json' })); a.download = 'movia-edit.json'; a.click(); });
}

function refresh() {
  edl = history.present;
  if (sel && !ops.find(edl, sel)) sel = null;
  for (const it of [...edl.main, ...(edl.overlays || [])]) if (it.filter?.lut) preview.loadLut(it.filter.lut, parseCube, lutToStrip).then(() => preview.draw());
  preview.setEdl(edl);
  if (preview.t > preview.duration) preview.seek(preview.duration);
  preview.onTime(preview.t);
  $('undo').disabled = !history.canUndo; $('redo').disabled = !history.canRedo;
  renderTabs(); renderPanel(); renderTimeline(); showSel();
}

// 시작: 서버 확인 → ?edl=경로 로 예제 불러오기(시험·스크린숏용)
(async () => {
  try { server = (await fetch('/api/v1/renders/x')).status === 404; } catch { server = false; }
  const q = new URLSearchParams(location.search);
  if (q.get('edl')) { try { const e = await (await fetch(q.get('edl'))).json(); history.present = e; } catch (err) { toast('EDL을 불러오지 못함'); } }
  refresh();
  if (q.get('t')) setTimeout(() => preview.seek(+q.get('t')), 600);
  if (q.get('tab')) { tab = q.get('tab'); renderTabs(); renderPanel(); }
  if (q.get('sel')) { sel = q.get('sel'); refresh(); }
  window.__movia = { get edl() { return edl; }, preview, ops, history };
})();
