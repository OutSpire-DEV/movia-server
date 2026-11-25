// EDL(JSON) → mp4. 서버 렌더 워커의 핵심. 그래프는 packages/edl의 buildRender가 만들고, 여기서는
// 자산 경로 확인(저장소 밖 경로 차단)·자산 정보 채우기(ffprobe)·임시 파일·ffmpeg 실행만 한다.
//   node apps/render-worker/render.js edit.json out.mp4 [--root .]
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRender } from '../../packages/edl/src/ffmpeg.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '../..');
const FONTS = { anton: 'Anton-Regular.ttf', pacifico: 'Pacifico-Regular.ttf', blackhansans: 'BlackHanSans-Regular.ttf', dohyeon: 'DoHyeon-Regular.ttf', sans: 'DoHyeon-Regular.ttf' };
const LUTS = new Set(['warm_film', 'cool_night', 'mono_soft', 'punch']);

/** 자산 경로는 허용된 폴더(root 아래 assets/, 업로드 키 규칙 post-video/·edit-asset/, 로컬 데모 uploads/) 안이어야 한다 */
export function resolver(root, allowed = ['assets', 'post-video', 'edit-asset', 'uploads']) {
  return src => {
    const p = path.resolve(root, src);
    if (!allowed.some(a => p.startsWith(path.resolve(root, a) + path.sep))) throw new Error(`허용되지 않은 자산 경로: ${src}`);
    if (!fs.existsSync(p)) throw new Error(`자산 파일 없음: ${src}`);
    return p;
  };
}

export function probe(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file]).toString());
  const v = j.streams.find(s => s.codec_type === 'video');
  return { duration: +j.format.duration || 0, hasAudio: j.streams.some(s => s.codec_type === 'audio'), width: v?.width, height: v?.height };
}

/** 비어 있는 자산 정보(길이·소리 유무)를 ffprobe로 채운다 */
export function fillAssets(edl, resolve) {
  const e = structuredClone(edl);
  for (const a of Object.values(e.assets)) {
    if (a.kind === 'video' || a.kind === 'audio') {
      if (a.duration == null || a.hasAudio == null) { const p = probe(resolve(a.src)); a.duration ??= p.duration; a.hasAudio ??= p.hasAudio; }
    }
  }
  return e;
}

export function prepare(edl, { root = REPO, tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'movia_render_')), out = 'out.mp4' } = {}) {
  const resolve = resolver(root);
  const filled = fillAssets(edl, resolve);
  const env = {
    assetPath: src => resolve(src),
    lutPath: name => { if (!LUTS.has(name)) throw new Error(`모르는 LUT: ${name}`); return path.join(REPO, 'assets/luts', `${name}.cube`); },
    fontPath: name => path.join(REPO, 'assets/fonts', FONTS[name] || FONTS.sans),
    tmpPath: name => path.join(tmp, name.replace(/[^\w.\-]/g, '_')),
  };
  const r = buildRender(filled, env, out);
  for (const f of r.files) fs.writeFileSync(f.path, f.content);
  return { ...r, tmp };
}

/** ffmpeg 실행. onProgress(0~1)는 -progress 출력의 out_time으로 계산 */
export function runFfmpeg(args, duration, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-progress', 'pipe:1', '-nostats', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stdout.on('data', d => { const m = /out_time_us=(\d+)/.exec(d.toString()); if (m) onProgress(Math.min(1, +m[1] / 1e6 / duration)); });
    p.stderr.on('data', d => { err += d.toString(); if (err.length > 20000) err = err.slice(-20000); });
    p.on('close', code => (code === 0 ? resolve() : reject(new Error(`ffmpeg 실패(${code}): ${err.slice(-2000)}`))));
  });
}

export async function render(edl, out, opts = {}) {
  const r = prepare(edl, { ...opts, out });
  const t0 = Date.now();
  try { await runFfmpeg(r.args, r.duration, opts.onProgress); }
  finally { if (!opts.keepTmp) fs.rmSync(r.tmp, { recursive: true, force: true }); }
  return { out, duration: r.duration, width: r.width, height: r.height, ms: Date.now() - t0 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [edlPath, out] = process.argv.slice(2);
  const rootIdx = process.argv.indexOf('--root');
  const root = rootIdx > 0 ? path.resolve(process.argv[rootIdx + 1]) : REPO;
  if (!edlPath || !out) { console.error('사용: node render.js edit.json out.mp4 [--root 폴더]'); process.exit(2); }
  const edl = JSON.parse(fs.readFileSync(edlPath, 'utf8'));
  if (process.argv.includes('--print')) { console.log(prepare(edl, { root, out }).graph); process.exit(0); }
  render(edl, path.resolve(out), { root, onProgress: p => process.stdout.write(`\r${Math.round(p * 100)}%`) })
    .then(r => console.log('\n' + JSON.stringify(r)))
    .catch(e => { console.error(e.message); process.exit(1); });
}
