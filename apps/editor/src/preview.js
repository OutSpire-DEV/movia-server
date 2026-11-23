// 브라우저 미리보기 엔진. EDL을 받아 시각 t의 화면을 캔버스에 그리고, 재생 중이면 소리도 맞춘다.
// 시간 계산·키프레임·애니메이션은 packages/edl(서버 렌더와 같은 코드)을 그대로 쓴다.
// React에서는 new Preview(canvasRef.current, { url }) 후 setEdl/seek/play/pause만 부르면 된다.
import { canvasSize, layoutMain, activeMain, sourceTimeAt, totalDuration } from '../../../packages/edl/src/time.js';
import { terms, valueAt, typedChars } from '../../../packages/edl/src/kf.js';
import { GlFx } from './gl.js';

export const FONT_FILES = { anton: 'Anton-Regular.ttf', pacifico: 'Pacifico-Regular.ttf', blackhansans: 'BlackHanSans-Regular.ttf', dohyeon: 'DoHyeon-Regular.ttf', sans: 'DoHyeon-Regular.ttf' };
const FONT_FAMILY = n => `movia-${n || 'sans'}`;

export class Preview {
  /** opts.url(src) → 브라우저가 열 URL(업로드 전 blob URL 등). opts.assetBase: 기본 에셋 폴더 URL */
  constructor(canvas, opts = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.url = opts.url || (s => s);
    this.assetBase = opts.assetBase || '../../';
    this.media = new Map();       // assetId → element
    this.fx = new GlFx();
    this.layer = [document.createElement('canvas'), document.createElement('canvas')];
    this.src = document.createElement('canvas');
    this.t = 0; this.playing = false; this.onTime = () => {}; this.edl = null;
    this.fontsReady = this.loadFonts();
  }
  async loadFonts() {
    await Promise.all(Object.entries(FONT_FILES).map(async ([k, f]) => {
      try { const ff = new FontFace(FONT_FAMILY(k), `url(${this.assetBase}assets/fonts/${f})`); await ff.load(); document.fonts.add(ff); } catch { /* 글꼴 없으면 기본 글꼴 */ }
    }));
    this.draw();
  }
  async loadLut(name, parseCube, lutToStrip) {
    if (this.fx.luts[name]) return;
    const txt = await (await fetch(`${this.assetBase}assets/luts/${name}.cube`)).text();
    this.fx.addLut(name, lutToStrip(parseCube(txt)));
  }
  setEdl(edl) {
    this.edl = edl;
    const { w, h } = canvasSize(edl.canvas.aspect, Math.min(edl.export.resolution, 720));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    for (const L of this.layer) { L.width = w; L.height = h; }
    for (const [id, a] of Object.entries(edl.assets)) {
      if (this.media.has(id) && this.media.get(id).dataset.src === a.src) continue;
      let el;
      if (a.kind === 'video') { el = document.createElement('video'); el.playsInline = true; el.preload = 'auto'; el.crossOrigin = 'anonymous'; }
      else if (a.kind === 'audio') { el = document.createElement('audio'); el.preload = 'auto'; el.crossOrigin = 'anonymous'; }
      else { el = new Image(); el.crossOrigin = 'anonymous'; el.onload = () => this.draw(); }
      el.dataset.src = a.src; el.src = this.url(a.src, id);
      if (el.tagName !== 'IMG') el.addEventListener('seeked', () => !this.playing && this.draw());
      this.media.set(id, el);
    }
    this.duration = totalDuration(edl);
    this.draw();
  }
  seek(t) { this.t = Math.max(0, Math.min(t, this.duration || 0)); this.syncMedia(true); this.draw(); this.onTime(this.t); }
  play() {
    if (this.playing || !this.edl) return;
    if (this.t >= this.duration - 0.01) this.t = 0;
    this.playing = true; this.t0 = performance.now() - this.t * 1000; this.syncMedia(true);
    const tick = () => {
      if (!this.playing) return;
      this.t = (performance.now() - this.t0) / 1000;
      if (this.t >= this.duration) { this.t = this.duration; this.pause(); this.onTime(this.t); return; }
      this.syncMedia(false); this.draw(); this.onTime(this.t);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  pause() { this.playing = false; cancelAnimationFrame(this.raf); for (const el of this.media.values()) if (el.pause) el.pause(); }

  // ── 미디어 위치·소리 맞추기 ──
  syncMedia(hard) {
    const e = this.edl; if (!e) return;
    const lay = layoutMain(e), t = this.t;
    const want = new Map();  // element → {time, rate, volume, play}
    for (const it of lay.items) {
      const m = it.item, el = this.media.get(m.asset); if (!el || el.tagName !== 'VIDEO') continue;
      if (t < it.start - 0.3 || t > it.end) continue;
      const local = Math.max(0, t - it.start);
      const normal = m.type === 'clip' && !m.reverse && !(m.speedCurve?.length > 1);
      let vol = m.volume ?? 1;
      if (m.fadeIn && local < m.fadeIn) vol *= local / m.fadeIn;
      if (m.fadeOut && it.duration - local < m.fadeOut) vol *= Math.max(0, it.duration - local) / m.fadeOut;
      if (t >= it.start) want.set(el, { time: sourceTimeAt(m, local), rate: m.speed ?? 1, volume: normal ? vol : 0, play: normal && this.playing, exact: !normal });
    }
    for (const ov of e.overlays || []) {
      if (ov.type !== 'video') continue;
      const el = this.media.get(ov.asset); if (!el) continue;
      const local = t - ov.start; if (local < 0 || local > ov.duration) continue;
      want.set(el, { time: (ov.in ?? 0) + local * (ov.speed ?? 1), rate: ov.speed ?? 1, volume: ov.volume ?? 0, play: this.playing });
    }
    for (const au of e.audio || []) {
      const el = this.media.get(au.asset); if (!el) continue;
      const a = e.assets[au.asset], len = au.loop ? Infinity : (au.out ?? a.duration ?? 1e9) - (au.in ?? 0);
      const local = t - au.start; if (local < 0 || local > len || t > this.duration) continue;
      let vol = au.volume ?? 1;
      if (au.fadeIn && local < au.fadeIn) vol *= local / au.fadeIn;
      const end = Math.min(len, this.duration - au.start);
      if (au.fadeOut && end - local < au.fadeOut) vol *= Math.max(0, end - local) / au.fadeOut;
      let st = (au.in ?? 0) + local; if (au.loop && a.duration) st = (au.in ?? 0) + (local % Math.max(0.1, a.duration - (au.in ?? 0)));
      want.set(el, { time: st, rate: 1, volume: vol, play: this.playing });
    }
    for (const el of this.media.values()) {
      if (!el.pause) continue;
      const w = want.get(el);
      if (!w) { if (!el.paused) el.pause(); continue; }
      el.volume = Math.max(0, Math.min(1, w.volume)); el.muted = w.volume <= 0;
      el.playbackRate = Math.max(0.25, Math.min(4, w.rate));
      const drift = Math.abs(el.currentTime - w.time);
      if (hard || w.exact || drift > 0.25) { if (!w.exact || drift > 1 / 60) el.currentTime = w.time; }
      if (w.play && !w.exact) { if (el.paused) el.play().catch(() => {}); } else if (!el.paused) el.pause();
    }
  }

  // ── 그리기 ──
  draw() {
    const e = this.edl, ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.filter = 'none';
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    if (!e || !e.main.length) return;
    const lay = layoutMain(e), act = activeMain(lay, Math.min(this.t, lay.duration - 1e-4));
    if (act.from) this.drawMainItem(this.layer[0], act.from, this.t);
    if (act.to) { this.drawMainItem(this.layer[1], act.to, this.t); this.transition(ctx, this.layer[0], this.layer[1], act.type, act.progress, W, H); }
    else if (act.from) ctx.drawImage(this.layer[0], 0, 0);
    for (const ov of e.overlays || []) {
      const local = this.t - ov.start;
      if (local < 0 || local > ov.duration || this.t > lay.duration) continue;
      this.drawOverlay(ctx, ov, local, W, H);
    }
  }

  /** 원본 프레임 → 방향·반전·자르기 → 보정·LUT 처리한 캔버스 */
  sourceFrame(item, el) {
    const a = this.edl.assets[item.asset] || {};
    const sw = el.videoWidth || el.naturalWidth || a.width, sh = el.videoHeight || el.naturalHeight || a.height;
    if (!sw || !sh) return null;
    const tr = item.transform || {}, c = tr.crop || { x: 0, y: 0, w: 1, h: 1 };
    const rot = tr.orient || 0, swap = rot === 90 || rot === 270;
    const cw = Math.round(sw * c.w), ch = Math.round(sh * c.h);
    const ow = swap ? ch : cw, oh = swap ? cw : ch;
    const k = Math.min(1, 1280 / Math.max(ow, oh));     // 미리보기는 최대 1280px
    const S = this.src; S.width = Math.max(2, Math.round(ow * k)); S.height = Math.max(2, Math.round(oh * k));
    const x = S.getContext('2d'); x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, S.width, S.height);
    x.translate(S.width / 2, S.height / 2); x.rotate(rot * Math.PI / 180); x.scale(tr.flipH ? -1 : 1, tr.flipV ? -1 : 1);
    const dw = cw * k, dh = ch * k;
    x.drawImage(el, sw * c.x, sh * c.y, cw, ch, -dw / 2, -dh / 2, dw, dh);
    if (!this.fx.needs(item)) return S;
    return this.fx.process(S, S.width, S.height, item);
  }

  drawMainItem(L, it, t) {
    const m = it.item, el = this.media.get(m.asset), W = L.width, H = L.height, x = L.getContext('2d');
    x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.filter = 'none'; x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
    if (!el) return;
    const local = Math.max(0, Math.min(t - it.start, it.duration));
    const fr = this.sourceFrame(m, el); if (!fr) return;
    const bg = this.edl.canvas.background || { type: 'blur', blur: 24 };
    const sw = fr.width, sh = fr.height;
    if (bg.type === 'color') { x.fillStyle = bg.color || '#000'; x.fillRect(0, 0, W, H); }
    else { const k = Math.max(W / sw, H / sh); x.filter = `blur(${(bg.blur ?? 24) * (H / 1280) * 1.2}px)`; x.drawImage(fr, (W - sw * k) / 2, (H - sh * k) / 2, sw * k, sh * k); x.filter = 'none'; }
    const tms = terms(m, it.duration), tr = m.transform || {};
    const s = valueAt(tms, 'scale', tr.scale ?? 1, local), r = valueAt(tms, 'rotate', tr.rotate ?? 0, local);
    const px = valueAt(tms, 'x', tr.x ?? 0, local), py = valueAt(tms, 'y', tr.y ?? 0, local);
    const fit = Math.min(W / sw, H / sh) * s;
    x.save(); x.translate(W / 2 + px * W, H / 2 + py * H); x.rotate(r * Math.PI / 180);
    x.drawImage(fr, -sw * fit / 2, -sh * fit / 2, sw * fit, sh * fit); x.restore();
  }

  transition(ctx, A, B, type, p, W, H) {
    ctx.save();
    const clipRect = (x, y, w, h) => { ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip(); };
    switch (type) {
      case 'fadeblack': case 'fadewhite':
        ctx.fillStyle = type === 'fadeblack' ? '#000' : '#fff'; ctx.fillRect(0, 0, W, H);
        ctx.globalAlpha = Math.max(0, 1 - p * 2); ctx.drawImage(A, 0, 0); ctx.globalAlpha = Math.max(0, p * 2 - 1); ctx.drawImage(B, 0, 0); break;
      case 'wipeleft': ctx.drawImage(A, 0, 0); clipRect(W * (1 - p), 0, W * p, H); ctx.drawImage(B, 0, 0); break;
      case 'wiperight': ctx.drawImage(A, 0, 0); clipRect(0, 0, W * p, H); ctx.drawImage(B, 0, 0); break;
      case 'wipeup': ctx.drawImage(A, 0, 0); clipRect(0, H * (1 - p), W, H * p); ctx.drawImage(B, 0, 0); break;
      case 'wipedown': ctx.drawImage(A, 0, 0); clipRect(0, 0, W, H * p); ctx.drawImage(B, 0, 0); break;
      case 'slideleft': ctx.drawImage(A, -W * p, 0); ctx.drawImage(B, W * (1 - p), 0); break;
      case 'slideright': ctx.drawImage(A, W * p, 0); ctx.drawImage(B, -W * (1 - p), 0); break;
      case 'slideup': ctx.drawImage(A, 0, -H * p); ctx.drawImage(B, 0, H * (1 - p)); break;
      case 'slidedown': ctx.drawImage(A, 0, H * p); ctx.drawImage(B, 0, -H * (1 - p)); break;
      case 'circleopen': case 'circleclose': {
        const R = Math.hypot(W, H) / 2, open = type === 'circleopen';
        ctx.drawImage(open ? A : B, 0, 0); ctx.beginPath(); ctx.arc(W / 2, H / 2, R * (open ? p : 1 - p), 0, Math.PI * 2); ctx.clip(); ctx.drawImage(open ? B : A, 0, 0); break; }
      case 'zoomin': { const k = 1 + p; ctx.globalAlpha = 1 - p; ctx.drawImage(A, W / 2 - W * k / 2, H / 2 - H * k / 2, W * k, H * k); ctx.globalAlpha = p; ctx.drawImage(B, 0, 0); break; }
      default: ctx.drawImage(A, 0, 0); ctx.globalAlpha = p; ctx.drawImage(B, 0, 0); // fade·dissolve 등은 미리보기에서 페이드로
    }
    ctx.restore();
  }

  drawOverlay(ctx, ov, local, W, H) {
    const tms = terms(ov, ov.duration), tr = ov.transform || {};
    const s = valueAt(tms, 'scale', 1, local), r = valueAt(tms, 'rotate', tr.rotate ?? 0, local);
    const op = Math.max(0, Math.min(1, valueAt(tms, 'opacity', ov.opacity ?? 1, local)));
    const px = valueAt(tms, 'x', tr.x ?? 0, local), py = valueAt(tms, 'y', tr.y ?? 0, local);
    ctx.save(); ctx.globalAlpha = op; ctx.translate(W / 2 + px * W, H / 2 + py * H); ctx.rotate(r * Math.PI / 180); ctx.scale(s, s);
    if (ov.type === 'text') this.drawText(ctx, ov, local, W, H);
    else {
      const el = this.media.get(ov.asset), a = this.edl.assets[ov.asset];
      if (el) {
        const bw = W * (tr.scale ?? (ov.type === 'video' ? 0.5 : 0.3));
        if (ov.type === 'sticker' && a?.kind === 'sprite' && el.naturalWidth) {
          const n = a.frames || 1, fw = el.naturalWidth / n, i = Math.floor(local * (a.fps || 12)) % n, bh = bw * el.naturalHeight / fw;
          ctx.drawImage(el, i * fw, 0, fw, el.naturalHeight, -bw / 2, -bh / 2, bw, bh);
        } else {
          let fr = ov.type === 'video' ? this.sourceFrame(ov, el) : (el.naturalWidth ? el : null);
          if (fr && ov.type !== 'video' && this.fx.needs(ov)) fr = this.fx.process(fr, fr.naturalWidth, fr.naturalHeight, ov);
          if (fr) { const fw = fr.width || fr.naturalWidth, fh = fr.height || fr.naturalHeight, bh = bw * fh / fw; ctx.drawImage(fr, -bw / 2, -bh / 2, bw, bh); }
        }
      }
    }
    ctx.restore();
  }

  drawText(ctx, ov, local, W, H) {
    const st = ov.style || {}, size = Math.round((st.size ?? 0.06) * H);
    const chars = [...(ov.text || '')], txt = chars.slice(0, typedChars(ov, local)).join('');
    if (!txt) return;
    ctx.font = `${size}px "${FONT_FAMILY(st.font)}", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const lines = txt.split('\n'), lh = size * 1.15;
    if (st.background) {
      const wmax = Math.max(...lines.map(l => ctx.measureText(l).width)), pad = size * 0.3;
      ctx.save(); ctx.globalAlpha *= st.backgroundOpacity ?? 0.8; ctx.fillStyle = st.background;
      ctx.fillRect(-wmax / 2 - pad, -lh * lines.length / 2 - pad, wmax + pad * 2, lh * lines.length + pad * 2); ctx.restore();
    }
    lines.forEach((l, i) => {
      const y = (i - (lines.length - 1) / 2) * lh;
      if (st.stroke && st.strokeWidth) { ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(1, st.strokeWidth * size) * 2; ctx.strokeStyle = st.stroke; ctx.strokeText(l, 0, y); }
      ctx.fillStyle = st.color || '#ffffff'; ctx.fillText(l, 0, y);
    });
  }
}
