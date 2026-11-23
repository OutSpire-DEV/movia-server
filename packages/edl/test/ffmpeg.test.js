import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRender, atempoChain } from '../src/ffmpeg.js';
import { layoutMain } from '../src/time.js';

const env = { assetPath: s => `/media/${s}`, lutPath: n => `/luts/${n}.cube`, fontPath: n => `/fonts/${n}.ttf`, tmpPath: n => `/tmp/x/${n}` };
const base = (main, extra = {}) => ({ version: 1, canvas: { aspect: '9:16', background: { type: 'blur', blur: 20 } }, export: { resolution: 720, fps: 30 },
  assets: { v: { kind: 'video', src: 'v.mp4', duration: 10, hasAudio: true }, s: { kind: 'video', src: 's.mp4', duration: 10, hasAudio: false },
    m: { kind: 'audio', src: 'm.m4a', duration: 30 }, st: { kind: 'sprite', src: 'st.png', frames: 12, fps: 12 } }, main, overlays: [], audio: [], ...extra });

test('atempo: 0.5 미만·100 초과는 여러 단으로', () => {
  assert.deepEqual(atempoChain(1), []);
  assert.deepEqual(atempoChain(2), ['atempo=2']);
  assert.deepEqual(atempoChain(0.25), ['atempo=0.5', 'atempo=0.5']);
  assert.deepEqual(atempoChain(0.3), ['atempo=0.5', 'atempo=0.6']);
});

test('xfade offset = 다음 항목 시작 시각(배치 계산과 같음)', () => {
  const edl = base([
    { id: 'a', type: 'clip', asset: 'v', in: 0, out: 3, transition: { type: 'wipeleft', duration: 0.5 } },
    { id: 'b', type: 'clip', asset: 'v', in: 3, out: 6, speed: 2, transition: { type: 'fade', duration: 0.4 } },
    { id: 'c', type: 'clip', asset: 'v', in: 6, out: 8 }]);
  const r = buildRender(edl, env);
  const l = layoutMain(edl);
  const offs = [...r.graph.matchAll(/xfade=transition=(\w+):duration=([\d.]+):offset=([\d.]+)/g)].map(m => [m[1], +m[2], +m[3]]);
  assert.deepEqual(offs.map(o => o[0]), ['wipeleft', 'fade']);
  assert.ok(Math.abs(offs[0][2] - l.items[1].start) < 1e-6);
  assert.ok(Math.abs(offs[1][2] - l.items[2].start) < 1e-6);
  assert.equal((r.graph.match(/acrossfade/g) || []).length, 2);
  assert.equal(r.duration, l.duration);
  assert.ok(r.args.includes('-t'));
});

test('전환 없는 이음은 concat', () => {
  const r = buildRender(base([{ id: 'a', type: 'clip', asset: 'v', in: 0, out: 1 }, { id: 'b', type: 'clip', asset: 'v', in: 1, out: 2 }]), env);
  assert.match(r.graph, /concat=n=2:v=1:a=0/); assert.match(r.graph, /concat=n=2:v=0:a=1/); assert.doesNotMatch(r.graph, /xfade/);
});

test('속도 곡선은 8구간 split + concat, 오디오는 atempo', () => {
  const r = buildRender(base([{ id: 'a', type: 'clip', asset: 'v', in: 0, out: 4, speedCurve: [{ p: 0, v: 0.2 }, { p: 1, v: 3 }] }]), env);
  assert.match(r.graph, /split=8/); assert.match(r.graph, /asplit=8/); assert.match(r.graph, /concat=n=8:v=1:a=0/);
  assert.match(r.graph, /atempo=0\.5,atempo=/); // 0.5 미만 구간
});

test('역재생·정지 프레임·소리 없는 영상', () => {
  const r = buildRender(base([{ id: 'a', type: 'clip', asset: 'v', in: 0, out: 2, reverse: true }, { id: 'f', type: 'freeze', asset: 'v', at: 1, duration: 1 },
    { id: 'b', type: 'clip', asset: 's', in: 0, out: 1 }]), env);
  assert.match(r.graph, /reverse/); assert.match(r.graph, /areverse/); assert.match(r.graph, /tpad=stop_mode=clone/);
  assert.equal((r.graph.match(/anullsrc/g) || []).length, 2); // 정지 프레임 + 소리 없는 영상
});

test('보정·필터·변환이 필터로 바뀐다', () => {
  const r = buildRender(base([{ id: 'a', type: 'clip', asset: 'v', in: 0, out: 2,
    adjust: { brightness: 0.4, temperature: 0.5, hue: 0.1, vignette: 0.5, sharpen: 0.5, fade: 0.2 }, filter: { lut: 'punch', amount: 0.5 },
    transform: { orient: 90, flipH: true, crop: { x: 0.1, y: 0, w: 0.8, h: 1 }, rotate: 10 }, keyframes: { scale: [{ t: 0, v: 1 }, { t: 2, v: 1.5 }] } }]), env);
  for (const re of [/transpose=1/, /hflip/, /crop=/, /eq=brightness=0\.1/, /colortemperature=temperature=5250/, /hue=h=18/, /vignette/, /unsharp/, /curves=/,
    /lut3d=file='\/luts\/punch.cube'/, /blend=all_expr='A\*\(1-0\.5\)\+B\*0\.5'/, /rotate=a=/, /eval=frame/]) assert.match(r.graph, re);
});

test('캔버스 배경: 흐림/단색', () => {
  assert.match(buildRender(base([{ id: 'a', type: 'clip', asset: 'v', in: 0, out: 1 }]), env).graph, /gblur=sigma=20/);
  const e = base([{ id: 'a', type: 'clip', asset: 'v', in: 0, out: 1 }]); e.canvas = { aspect: '1:1', background: { type: 'color', color: '#112233' } };
  const r = buildRender(e, env); assert.match(r.graph, /drawbox=.*color=0x112233/); assert.equal(r.width, 720); assert.equal(r.height, 720);
});

test('오버레이: 텍스트(파일로 전달)·스티커 스프라이트·PIP 크로마키·키프레임', () => {
  const e = base([{ id: 'a', type: 'clip', asset: 'v', in: 0, out: 5 }], {
    overlays: [
      { id: 't', type: 'text', text: "it's 50% : ok", start: 1, duration: 2, style: { font: 'anton', size: 0.05, stroke: '#000000', strokeWidth: 0.1 }, animIn: { type: 'typewriter', duration: 0.5 } },
      { id: 'k', type: 'sticker', asset: 'st', start: 0, duration: 3, transform: { scale: 0.2 }, loopAnim: { type: 'pulse' } },
      { id: 'p', type: 'video', asset: 'v', start: 2, duration: 2, volume: 0.5, chroma: { color: '#00ff00' }, keyframes: { opacity: [{ t: 0, v: 0.2 }, { t: 1, v: 1 }] } }] });
  const r = buildRender(e, env);
  assert.equal(r.files.length, 13); // 글자 13개(타자기) → 파일 13개
  assert.equal(r.files.at(-1).content, "it's 50% : ok");
  assert.doesNotMatch(r.graph, /it's 50%/); // 글자 내용은 그래프에 들어가지 않음(따옴표·콜론 안전)
  assert.match(r.graph, /crop=w=iw\/12:h=ih:x='mod\(floor\(t\*12\),12\)\*iw\/12'/);
  assert.match(r.graph, /chromakey=color=0x00ff00/); assert.match(r.graph, /geq=/); assert.match(r.graph, /adelay=2000\|2000/);
  assert.match(r.graph, /enable='between\(t,1,3\)'/);
});

test('음악 반복·페이드·효과음 지연, amix는 메인 길이 기준', () => {
  const r = buildRender(base([{ id: 'a', type: 'clip', asset: 'v', in: 0, out: 4 }], {
    audio: [{ id: 'm', asset: 'm', start: 0, loop: true, volume: 0.5, fadeIn: 1, fadeOut: 1 }, { id: 's', asset: 'm', start: 1.5, in: 0, out: 0.5 }] }), env);
  assert.ok(r.args.join(' ').includes('-stream_loop -1'));
  assert.match(r.graph, /afade=t=out:st=3:d=1/); assert.match(r.graph, /adelay=1500\|1500/);
  assert.match(r.graph, /amix=inputs=3:normalize=0:duration=first/);
});

test('위험한 경로 문자는 거부', () => {
  const e = base([{ id: 'a', type: 'clip', asset: 'v', in: 0, out: 1, filter: { lut: 'punch' } }]);
  assert.throws(() => buildRender(e, { ...env, lutPath: () => "/x/a';b.cube" }), /허용되지 않는 경로/);
});

// 실제 ffmpeg로 아주 작은 영상을 만들어 렌더 → 길이·크기·fps 확인
test('실제 렌더: 길이·해상도·fps가 EDL과 같다', { timeout: 180000 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edl_it_'));
  const mk = (name, extra) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=320x240:d=3:r=25', ...extra, '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(dir, name)]);
  mk('a.mp4', ['-f', 'lavfi', '-i', 'sine=f=440:d=3', '-c:a', 'aac']);
  mk('b.mp4', []);
  const edl = { version: 1, canvas: { aspect: '1:1', background: { type: 'blur', blur: 10 } }, export: { resolution: 480, fps: 24, quality: 'small' },
    assets: { a: { kind: 'video', src: 'a.mp4', duration: 3, hasAudio: true }, b: { kind: 'video', src: 'b.mp4', duration: 3, hasAudio: false } },
    main: [{ id: 'x', type: 'clip', asset: 'a', in: 0, out: 2, speed: 2, transition: { type: 'fade', duration: 0.3 } },
      { id: 'y', type: 'clip', asset: 'b', in: 0, out: 1.5, reverse: true }, { id: 'z', type: 'freeze', asset: 'a', at: 1, duration: 0.5 }],
    overlays: [{ id: 'o', type: 'text', text: 'hi', start: 0.2, duration: 1, animIn: { type: 'pop', duration: 0.3 } }], audio: [] };
  const font = fs.existsSync('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf') ? '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf' : path.resolve('../../assets/fonts/Anton-Regular.ttf');
  const out = path.join(dir, 'out.mp4');
  const r = buildRender(edl, { assetPath: s => path.join(dir, s), lutPath: n => n, fontPath: () => font, tmpPath: n => path.join(dir, n) }, out);
  for (const f of r.files) fs.writeFileSync(f.path, f.content);
  execFileSync('ffmpeg', r.args);
  const p = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,r_frame_rate:format=duration', '-of', 'json', out]).toString());
  const v = p.streams.find(s => s.codec_type === 'video');
  assert.equal(v.width, 480); assert.equal(v.height, 480); assert.equal(v.r_frame_rate, '24/1');
  assert.ok(p.streams.some(s => s.codec_type === 'audio'));
  assert.ok(Math.abs(+p.format.duration - r.duration) < 0.1, `${p.format.duration} vs ${r.duration}`);
  fs.rmSync(dir, { recursive: true, force: true });
});
