// EDL → ffmpeg 인자(filter_complex). 서버 렌더 워커가 쓰고, 단위 테스트로 그래프 모양을 확인한다.
// 순서: 메인 트랙(항목마다 자르기·속도·역재생 → 원본 보정 → 캔버스 배치(배경 흐림/색)) → 전환(xfade/acrossfade)
//       → 오버레이(PIP·이미지·스티커·텍스트, 키프레임·애니메이션) → 오디오 섞기(amix) → H.264/AAC
import { canvasSize, layoutMain, speedSegments } from './time.js';
import { terms, exprOf, isAnimated, maxScale, typedChars } from './kf.js';

const n6 = v => (Math.round(v * 1e6) / 1e6).toString();
const even = v => Math.max(2, Math.round(v / 2) * 2);
const SAFE_PATH = /^[\w/.\-가-힣 ]+$/;
const q = p => { if (!SAFE_PATH.test(p)) throw new Error(`허용되지 않는 경로 문자: ${p}`); return `'${p}'`; };
const hex = c => `0x${(c || '#000000').slice(1)}`;
const CRF = { small: 28, standard: 22, high: 18 };

/** atempo는 0.5~100만 받으므로 0.5 미만은 여러 번 곱한다 */
export function atempoChain(speed) {
  const parts = []; let s = speed;
  while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
  while (s > 100) { parts.push('atempo=100'); s /= 100; }
  if (Math.abs(s - 1) > 1e-6) parts.push(`atempo=${n6(s)}`);
  return parts;
}

/** 원본 보정 필터 목록(방향·반전·자르기·밝기 등·LUT). LUT 세기는 split+blend */
export function visualFilters(item, env) {
  const f = []; const tr = item.transform || {}, ad = item.adjust || {};
  if (tr.orient === 90) f.push('transpose=1'); else if (tr.orient === 270) f.push('transpose=2'); else if (tr.orient === 180) f.push('hflip', 'vflip');
  if (tr.flipH) f.push('hflip');
  if (tr.flipV) f.push('vflip');
  const c = tr.crop;
  if (c && (c.w < 1 || c.h < 1 || c.x > 0 || c.y > 0)) f.push(`crop=trunc(iw*${n6(c.w)}/2)*2:trunc(ih*${n6(c.h)}/2)*2:iw*${n6(c.x)}:ih*${n6(c.y)}`);
  if (ad.brightness || ad.contrast || ad.saturation) f.push(`eq=brightness=${n6((ad.brightness || 0) * 0.25)}:contrast=${n6(1 + (ad.contrast || 0) * 0.5)}:saturation=${n6(1 + (ad.saturation || 0))}`);
  if (ad.temperature) f.push(`colortemperature=temperature=${Math.round(6500 - ad.temperature * 2500)}`);
  if (ad.hue) f.push(`hue=h=${n6(ad.hue * 180)}`);
  if (ad.fade) f.push(`curves=all='0/${n6(ad.fade * 0.25)} 1/1'`);
  if (ad.sharpen) f.push(`unsharp=5:5:${n6(ad.sharpen * 1.5)}:5:5:0`);
  if (ad.vignette) f.push(`vignette=angle=${n6(0.15 + ad.vignette * 0.6)}`);
  const chain = f.join(',');
  if (!item.filter?.lut) return { pre: chain, lut: null };
  const amt = item.filter.amount ?? 1, path = q(env.lutPath(item.filter.lut));
  if (amt >= 0.999) return { pre: [chain, `lut3d=file=${path}:interp=trilinear`].filter(Boolean).join(','), lut: null };
  // 세기 < 1: 원본과 LUT 결과를 섞는 작은 그래프가 필요 → 호출하는 쪽이 이어 붙임
  return { pre: chain, lut: { path, amt } };
}

/** 오버레이·메인 전경에 쓰는 변환 필터(정적 크기 → 회전 → 시간 따라 크기 → 투명도) */
function layerTransform(tms, { baseW, dur, rotate0 = 0, opacity0 = 1, scale0 = 1, W, H }) {
  const f = [];
  const sMax = maxScale(tms, scale0, dur);
  const animS = isAnimated(tms, 'scale'), animR = isAnimated(tms, 'rotate'), animO = isAnimated(tms, 'opacity');
  f.push(`scale=${even(baseW * sMax)}:-2`, 'format=rgba');
  // 투명도는 크기가 바뀌기 전에(geq·fade는 프레임 크기가 바뀌면 안전하지 않음)
  if (animO) {
    const fades = fadeFilters(tms.opacity, dur);
    if (fades && opacity0 >= 0.999) f.push(...fades);
    else f.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*clip(${exprOf(tms, 'opacity', opacity0, 'T')},0,1)'`);
  } else if (opacity0 < 0.999) f.push(`colorchannelmixer=aa=${n6(opacity0)}`);
  if (animR || rotate0) f.push(`rotate=a='(${exprOf(tms, 'rotate', rotate0, 't')})*PI/180':c=none:ow='hypot(iw,ih)':oh='hypot(iw,ih)'`);
  if (animS) f.push(`scale=w='max(2,trunc(iw*(${exprOf(tms, 'scale', scale0, 't')})/${n6(sMax)}/2)*2)':h='-2':eval=frame`);
  return f;
}

/** 투명도 항이 '0→1 직선(들어오기)'·'1→0 직선(나가기)'뿐이면 빠른 fade 필터로 바꾼다 */
function fadeFilters(list, dur) {
  const out = [];
  for (const tm of list) {
    if (tm.kind !== 'kf' || tm.kfs.length !== 2) return null;
    const [a, b] = [...tm.kfs].sort((x, y) => x.t - y.t);
    if ((a.ease && a.ease !== 'linear')) return null;
    if (a.v === 0 && b.v === 1) out.push(`fade=t=in:st=${n6(a.t)}:d=${n6(b.t - a.t)}:alpha=1`);
    else if (a.v === 1 && b.v === 0 && Math.abs(b.t - dur) < 1e-3) out.push(`fade=t=out:st=${n6(a.t)}:d=${n6(b.t - a.t)}:alpha=1`);
    else return null;
  }
  return out;
}

/**
 * @param edl 편집 내용
 * @param env { assetPath(src, asset), lutPath(name), fontPath(name), tmpPath(name) }
 * @returns { args, graph, files:[{path, content}], duration, width, height }
 */
export function buildRender(edl, env, outPath = 'out.mp4') {
  const { w: W, h: H } = canvasSize(edl.canvas.aspect, edl.export.resolution);
  const fps = edl.export.fps;
  const lay = layoutMain(edl);
  if (!lay.items.length) throw new Error('메인 트랙이 비어 있음');
  const total = lay.duration;
  const inputs = [], F = [], files = [];
  let lc = 0; const L = p => `${p}${lc++}`;
  const addInput = (opts, src, asset) => { inputs.push(...opts, '-i', env.assetPath(src, asset)); return inputs.filter(x => x === '-i').length - 1; };
  const bg = edl.canvas.background || { type: 'blur', blur: 24 };
  const vOut = [], aOut = [];

  // ── 메인 트랙 ──
  for (const it of lay.items) {
    const m = it.item, a = edl.assets[m.asset], d = it.duration;
    if (!a) throw new Error(`없는 자산: ${m.asset}`);
    let src, kIn = -1;
    if (m.type === 'image') {
      const k = addInput(['-loop', '1', '-t', n6(d + 0.5)], a.src, a); src = `[${k}:v]setpts=PTS-STARTPTS`;
    } else {
      const k = addInput([], a.src, a); kIn = k;
      if (m.type === 'freeze') src = `[${k}:v]trim=start=${n6(m.at ?? 0)},setpts=PTS-STARTPTS,trim=end_frame=1,tpad=stop_mode=clone:stop_duration=${n6(d + 0.5)}`;
      else {
        src = `[${k}:v]trim=start=${n6(m.in ?? 0)}:end=${n6(m.out)},setpts=PTS-STARTPTS${m.reverse ? ',reverse' : ''}`;
        const segs = speedSegments(m);
        if (segs.length > 1) {
          const ls = segs.map(() => L('sg'));
          F.push(`${src},split=${segs.length}${ls.map(x => `[${x}]`).join('')}`);
          const outs = segs.map((g, j) => { const o = L('sp'); F.push(`[${ls[j]}]trim=start=${n6(g.from)}:end=${n6(g.to)},setpts=(PTS-STARTPTS)/${n6(g.speed)}[${o}]`); return `[${o}]`; });
          const cat = L('cv'); F.push(`${outs.join('')}concat=n=${segs.length}:v=1:a=0[${cat}]`); src = `[${cat}]null`;
        } else if (Math.abs(segs[0].speed - 1) > 1e-6) src += `,setpts=PTS/${n6(segs[0].speed)}`;
      }
    }
    const vis = visualFilters(m, env);
    let pre = [src, `fps=${fps}`, vis.pre].filter(Boolean).join(',');
    if (vis.lut) { const [x, y, z] = [L('la'), L('lb'), L('lc')];
      F.push(`${pre},split[${x}][${y}]`, `[${y}]lut3d=file=${vis.lut.path}:interp=trilinear[${z}]`);
      pre = `[${x}][${z}]blend=all_expr='A*(1-${n6(vis.lut.amt)})+B*${n6(vis.lut.amt)}'`; }
    const [fl, bl, bb, ff, mv] = [L('f'), L('b'), L('bb'), L('ff'), L('mv')];
    F.push(`${pre},split[${fl}][${bl}]`);
    if (bg.type === 'color') F.push(`[${bl}]scale=${W}:${H},drawbox=x=0:y=0:w=iw:h=ih:color=${hex(bg.color)}:t=fill[${bb}]`);
    else F.push(`[${bl}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=${n6(bg.blur ?? 24)}[${bb}]`);
    const tr = m.transform || {}, tms = terms(m, d);
    const s0 = tr.scale ?? 1, r0 = tr.rotate ?? 0;
    const fit = `scale=${W}:${H}:force_original_aspect_ratio=decrease`;
    const simple = !isAnimated(tms, 'scale') && !isAnimated(tms, 'rotate') && !r0;
    if (simple) F.push(`[${fl}]${fit}${Math.abs(s0 - 1) > 1e-6 ? `,scale=trunc(iw*${n6(s0)}/2)*2:trunc(ih*${n6(s0)}/2)*2` : ''}[${ff}]`);
    else {
      const sMax = maxScale(tms, s0, d);
      const f = [fit, `scale=trunc(iw*${n6(sMax)}/2)*2:trunc(ih*${n6(sMax)}/2)*2`, 'format=rgba'];
      if (isAnimated(tms, 'rotate') || r0) f.push(`rotate=a='(${exprOf(tms, 'rotate', r0, 't')})*PI/180':c=none:ow='hypot(iw,ih)':oh='hypot(iw,ih)'`);
      if (isAnimated(tms, 'scale')) f.push(`scale=w='max(2,trunc(iw*(${exprOf(tms, 'scale', s0, 't')})/${n6(sMax)}/2)*2)':h=-2:eval=frame`);
      F.push(`[${fl}]${f.join(',')}[${ff}]`);
    }
    const X = exprOf(tms, 'x', tr.x ?? 0, 't'), Y = exprOf(tms, 'y', tr.y ?? 0, 't');
    F.push(`[${bb}][${ff}]overlay=x='(W-w)/2+(${X})*W':y='(H-h)/2+(${Y})*H':format=auto,format=yuv420p,setsar=1,tpad=stop_mode=clone:stop_duration=1,trim=duration=${n6(d)},setpts=PTS-STARTPTS,settb=AVTB,fps=${fps}[${mv}]`);
    vOut.push(mv);

    // 오디오
    const ma = L('ma');
    const hasA = m.type === 'clip' && a.kind === 'video' && a.hasAudio !== false && (m.volume ?? 1) > 0;
    if (hasA) {
      let as = `[${kIn}:a]atrim=start=${n6(m.in ?? 0)}:end=${n6(m.out)},asetpts=PTS-STARTPTS${m.reverse ? ',areverse' : ''}`;
      const segs = speedSegments(m);
      if (segs.length > 1) {
        const ls = segs.map(() => L('as'));
        F.push(`${as},asplit=${segs.length}${ls.map(x => `[${x}]`).join('')}`);
        const outs = segs.map((g, j) => { const o = L('at'); F.push(`[${ls[j]}]atrim=start=${n6(g.from)}:end=${n6(g.to)},asetpts=PTS-STARTPTS${['', ...atempoChain(g.speed)].join(',')}[${o}]`); return `[${o}]`; });
        const cat = L('ca'); F.push(`${outs.join('')}concat=n=${segs.length}:v=0:a=1[${cat}]`); as = `[${cat}]anull`;
      } else as += ['', ...atempoChain(segs[0].speed)].join(',');
      const fades = [];
      if (m.fadeIn) fades.push(`afade=t=in:st=0:d=${n6(m.fadeIn)}`);
      if (m.fadeOut) fades.push(`afade=t=out:st=${n6(Math.max(0, d - m.fadeOut))}:d=${n6(m.fadeOut)}`);
      F.push([as, 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo', `volume=${n6(m.volume ?? 1)}`, ...fades, 'apad', `atrim=duration=${n6(d)}`, 'asetpts=PTS-STARTPTS'].join(',') + `[${ma}]`);
    } else F.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${n6(d)},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[${ma}]`);
    aOut.push(ma);
  }

  // ── 전환으로 잇기 ──
  let cv = vOut[0], ca = aOut[0], acc = lay.items[0].duration;
  for (let i = 1; i < vOut.length; i++) {
    const it = lay.items[i], prev = lay.items[i - 1].item, td = it.transIn;
    const [nv, na] = [L('xv'), L('xa')];
    if (td > 0) {
      F.push(`[${cv}][${vOut[i]}]xfade=transition=${prev.transition.type}:duration=${n6(td)}:offset=${n6(acc - td)}[${nv}]`);
      F.push(`[${ca}][${aOut[i]}]acrossfade=d=${n6(td)}:c1=tri:c2=tri[${na}]`);
    } else {
      F.push(`[${cv}][${vOut[i]}]concat=n=2:v=1:a=0[${nv}]`);
      F.push(`[${ca}][${aOut[i]}]concat=n=2:v=0:a=1[${na}]`);
    }
    acc += it.duration - td; cv = nv; ca = na;
  }

  // ── 오버레이 ──
  const mixes = [ca];
  for (const ov of edl.overlays || []) {
    const start = ov.start, dur = Math.min(ov.duration, Math.max(0, total - start));
    if (dur <= 0) continue;
    const tms = terms(ov, dur), tr = ov.transform || {};
    let srcChain, baseW;
    const a = ov.asset ? edl.assets[ov.asset] : null;
    if (ov.type === 'text') {
      const st = ov.style || {};
      const font = q(env.fontPath(st.font || 'sans'));
      const size = Math.round((st.size ?? 0.06) * H);
      const common = [`fontfile=${font}`, `fontsize=${size}`, `fontcolor=${hex(st.color || '#ffffff')}`, 'x=(w-text_w)/2', 'y=(h-text_h)/2', 'text_align=C'];
      if (st.stroke && st.strokeWidth) common.push(`borderw=${Math.max(1, Math.round(st.strokeWidth * size))}`, `bordercolor=${hex(st.stroke)}`);
      if (st.background) common.push('box=1', `boxcolor=${hex(st.background)}@${n6(st.backgroundOpacity ?? 0.8)}`, `boxborderw=${Math.round(size * 0.3)}`);
      const chars = [...(ov.text || '')];
      const dts = [];
      if (ov.animIn?.type === 'typewriter') {
        const d = ov.animIn.duration ?? 1;
        for (let k = 1; k <= chars.length; k++) {
          const t0 = (k / chars.length) * d, t1 = k < chars.length ? ((k + 1) / chars.length) * d : dur + 1;
          const p = env.tmpPath(`text_${ov.id}_${k}.txt`); files.push({ path: p, content: chars.slice(0, k).join('') });
          dts.push(`drawtext=${[...common, `textfile=${q(p)}`, `enable='between(t,${n6(t0)},${n6(t1)})'`].join(':')}`);
        }
        if (typedChars(ov, 0) !== 0) throw new Error('typewriter 시작 글자 수 불일치');
      } else {
        const p = env.tmpPath(`text_${ov.id}.txt`); files.push({ path: p, content: ov.text || '' });
        dts.push(`drawtext=${[...common, `textfile=${q(p)}`].join(':')}`);
      }
      // 글자는 캔버스 크기 투명 층 가운데에 그리고, 그 층 전체를 변환(크기·회전은 가운데 기준)
      srcChain = `color=c=black@0.0:s=${W}x${H}:r=${fps}:d=${n6(dur)},format=rgba,${dts.join(',')}`;
      baseW = W;
    } else if (ov.type === 'video') {
      const k = addInput([], a.src, a), sp = ov.speed ?? 1;
      srcChain = `[${k}:v]trim=start=${n6(ov.in ?? 0)}:duration=${n6(dur * sp)},setpts=(PTS-STARTPTS)/${n6(sp)},fps=${fps}`;
      const vis = visualFilters(ov, env); if (vis.pre) srcChain += `,${vis.pre}`;
      if (vis.lut) srcChain += `,lut3d=file=${vis.lut.path}:interp=trilinear`; // PIP는 세기 1로 단순화
      if (ov.chroma) srcChain += `,format=yuv444p,chromakey=color=${hex(ov.chroma.color)}:similarity=${n6(ov.chroma.similarity ?? 0.3)}:blend=${n6(ov.chroma.blend ?? 0.08)},despill=type=${ov.chroma.color.toLowerCase() === '#0000ff' ? 'blue' : 'green'}:mix=0.5`;
      baseW = W * (tr.scale ?? 0.5);
      if (a.hasAudio !== false && (ov.volume ?? 0) > 0) {
        const pa = L('pa'), ms = Math.round(start * 1000);
        F.push([`[${k}:a]atrim=start=${n6(ov.in ?? 0)}:duration=${n6(dur * sp)}`, 'asetpts=PTS-STARTPTS', ...atempoChain(sp), 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo', `volume=${n6(ov.volume)}`, `adelay=${ms}|${ms}`].join(',') + `[${pa}]`);
        mixes.push(pa);
      }
    } else if (ov.type === 'sticker' && a?.kind === 'sprite') {
      const k = addInput(['-loop', '1', '-t', n6(dur + 0.5)], a.src, a), nF = a.frames || 1;
      srcChain = `[${k}:v]fps=${fps},crop=w=iw/${nF}:h=ih:x='mod(floor(t*${n6(a.fps || 12)}),${nF})*iw/${nF}':y=0`;
      baseW = W * (tr.scale ?? 0.3);
    } else {
      const k = addInput(['-loop', '1', '-t', n6(dur + 0.5)], a.src, a);
      srcChain = `[${k}:v]fps=${fps}`;
      const vis = visualFilters(ov, env); if (vis.pre) srcChain += `,${vis.pre}`;
      baseW = W * (tr.scale ?? 0.3);
    }
    const ol = L('ol'), nv = L('ov');
    const lt = layerTransform(tms, { baseW, dur, rotate0: tr.rotate ?? 0, opacity0: ov.opacity ?? 1, scale0: 1, W, H });
    F.push(`${srcChain},trim=duration=${n6(dur)},${lt.join(',')},setpts=PTS-STARTPTS+${n6(start)}/TB[${ol}]`);
    const T = `(t-${n6(start)})`;
    const X = exprOf(tms, 'x', tr.x ?? 0, T), Y = exprOf(tms, 'y', tr.y ?? 0, T);
    F.push(`[${cv}][${ol}]overlay=x='(W-w)/2+(${X})*W':y='(H-h)/2+(${Y})*H':enable='between(t,${n6(start)},${n6(start + dur)})':eof_action=pass:format=auto[${nv}]`);
    cv = nv;
  }

  // ── 음악·효과음·녹음 ──
  for (const au of edl.audio || []) {
    const a = edl.assets[au.asset]; if (!a) throw new Error(`없는 자산: ${au.asset}`);
    const room = Math.max(0, total - au.start); if (room <= 0) continue;
    const k = addInput(au.loop ? ['-stream_loop', '-1'] : [], a.src, a);
    const len = Math.min(room, au.loop ? room : Math.max(0, (au.out ?? a.duration ?? room) - (au.in ?? 0)));
    const ms = Math.round(au.start * 1000), o = L('au');
    const f = [`[${k}:a]atrim=start=${n6(au.in ?? 0)}:duration=${n6(len)}`, 'asetpts=PTS-STARTPTS', 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo', `volume=${n6(au.volume ?? 1)}`];
    if (au.fadeIn) f.push(`afade=t=in:st=0:d=${n6(au.fadeIn)}`);
    if (au.fadeOut) f.push(`afade=t=out:st=${n6(Math.max(0, len - au.fadeOut))}:d=${n6(au.fadeOut)}`);
    f.push(`adelay=${ms}|${ms}`);
    F.push(f.join(',') + `[${o}]`); mixes.push(o);
  }
  const aFinal = L('aout');
  if (mixes.length > 1) F.push(`${mixes.map(x => `[${x}]`).join('')}amix=inputs=${mixes.length}:normalize=0:duration=first:dropout_transition=0,alimiter=limit=0.95[${aFinal}]`);
  else F.push(`[${ca}]anull[${aFinal}]`);
  const vFinal = L('vout');
  F.push(`[${cv}]format=yuv420p[${vFinal}]`);

  const graph = F.join(';\n');
  const args = ['-y', '-hide_banner', '-loglevel', 'error', ...inputs, '-filter_complex', graph, '-map', `[${vFinal}]`, '-map', `[${aFinal}]`,
    '-r', String(fps), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(CRF[edl.export.quality || 'standard']), '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-t', n6(total), outPath];
  return { args, graph, files, duration: total, width: W, height: H };
}
