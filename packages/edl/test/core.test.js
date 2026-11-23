import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canvasSize, speedSegments, itemDuration, sourceTimeAt, layoutMain, activeMain } from '../src/time.js';
import { kfValue, kfExpr, terms, valueAt, exprOf, typedChars, maxScale } from '../src/kf.js';
import { emptyEdl, addAsset, addClip, splitAt, freezeAt, update, remove, duplicate, move } from '../src/ops.js';
import { History } from '../src/history.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// ffmpeg 식을 JS로 계산(미리보기 숫자 == 렌더 식인지 확인용)
export function evalFf(expr, vars) {
  const js = expr.replace(/\bif\(/g, '__if(').replace(/\blt\(/g, '__lt(').replace(/\bbetween\(/g, '__btw(').replace(/\bPI\b/g, 'Math.PI')
    .replace(/\b(sin|abs|floor|max|min|trunc|hypot)\(/g, 'Math.$1(').replace(/\bclip\(/g, '__clip(');
  const f = new Function('__if', '__lt', '__btw', '__clip', ...Object.keys(vars), `return ${js};`);
  return f((a, b, c) => (a ? b : c), (a, b) => (a < b ? 1 : 0), (x, a, b) => (x >= a && x <= b ? 1 : 0), (x, a, b) => Math.min(b, Math.max(a, x)), ...Object.values(vars));
}

test('캔버스 크기: 짧은 변 = 해상도, 짝수', () => {
  assert.deepEqual(canvasSize('9:16', 720), { w: 720, h: 1280 });
  assert.deepEqual(canvasSize('16:9', 1080), { w: 1920, h: 1080 });
  assert.deepEqual(canvasSize('1:1', 540), { w: 540, h: 540 });
  assert.deepEqual(canvasSize('4:5', 720), { w: 720, h: 900 });
});

test('일정 속도: 길이 = 원본/배속', () => {
  close(itemDuration({ type: 'clip', in: 1, out: 5, speed: 2 }), 2);
  close(itemDuration({ type: 'clip', in: 0, out: 3, speed: 0.5 }), 6);
  close(itemDuration({ type: 'freeze', duration: 1.5 }), 1.5);
});

test('속도 곡선: 8구간, 구간 속도는 가운데 값', () => {
  const it = { type: 'clip', in: 0, out: 4, speedCurve: [{ p: 0, v: 1 }, { p: 1, v: 3 }] };
  const s = speedSegments(it);
  assert.equal(s.length, 8);
  close(s[0].speed, 1 + 2 * (1 / 16));
  close(itemDuration(it), s.reduce((a, g) => a + 0.5 / g.speed, 0));
});

test('원본 시각: 속도·역재생 반영', () => {
  close(sourceTimeAt({ type: 'clip', in: 2, out: 6, speed: 2 }, 1), 4);
  close(sourceTimeAt({ type: 'clip', in: 2, out: 6, speed: 1, reverse: true }, 1), 5);
  close(sourceTimeAt({ type: 'freeze', at: 3.3, duration: 1 }, 0.7), 3.3);
  const curve = { type: 'clip', in: 0, out: 4, speedCurve: [{ p: 0, v: 0.5 }, { p: 1, v: 2 }] };
  close(sourceTimeAt(curve, itemDuration(curve)), 4, 1e-5);
});

test('배치: 전환만큼 겹치고 전체 길이가 줄어든다', () => {
  const edl = { main: [
    { id: 'a', type: 'clip', in: 0, out: 3, transition: { type: 'fade', duration: 0.5 } },
    { id: 'b', type: 'clip', in: 0, out: 2 },
    { id: 'c', type: 'freeze', at: 0, duration: 1 }] };
  const l = layoutMain(edl);
  close(l.items[1].start, 2.5); close(l.items[2].start, 4.5); close(l.duration, 5.5);
  const act = activeMain(l, 2.75);
  assert.equal(act.from.item.id, 'a'); assert.equal(act.to.item.id, 'b'); close(act.progress, 0.5);
});

test('전환 길이는 짧은 쪽 절반을 넘지 않는다', () => {
  const l = layoutMain({ main: [{ type: 'clip', in: 0, out: 0.6, transition: { type: 'fade', duration: 2 } }, { type: 'clip', in: 0, out: 3 }] });
  close(l.items[1].transIn, 0.3);
});

test('키프레임 값과 ffmpeg 식이 같은 숫자를 낸다(모든 이징)', () => {
  for (const ease of ['linear', 'in', 'out', 'inOut', 'hold']) {
    const kfs = [{ t: 0.5, v: 1, ease }, { t: 2, v: 1.6, ease: 'out' }, { t: 3, v: 0.8 }];
    const e = kfExpr(kfs, 't');
    for (let t = 0; t <= 3.5; t += 0.1) close(evalFf(e, { t }), kfValue(kfs, t), 1e-6);
  }
});

test('애니메이션 항(들어오기·나가기·반복): 미리보기 계산 == 렌더 식', () => {
  const ov = { duration: 3, keyframes: { x: [{ t: 0, v: -0.1 }, { t: 3, v: 0.2, ease: 'inOut' }] },
    animIn: { type: 'pop', duration: 0.5 }, animOut: { type: 'slideUp', duration: 0.4 }, loopAnim: { type: 'wiggle' } };
  const tms = terms(ov);
  for (const [p, base] of [['x', 0.1], ['y', -0.2], ['scale', 1], ['rotate', 5], ['opacity', 0.9]]) {
    const e = exprOf(tms, p, base, 't');
    for (let t = 0; t <= 3; t += 0.05) close(evalFf(e, { t }), valueAt(tms, p, base, t), 1e-6);
  }
  close(valueAt(tms, 'opacity', 1, 0), 0);      // pop 시작은 투명
  close(valueAt(tms, 'opacity', 1, 1.5), 1);
  close(valueAt(tms, 'opacity', 1, 3), 0);      // slideUp 나가기 끝은 투명
  assert.ok(maxScale(tms, 1, 3) >= 1.08 - 1e-9);
});

test('타자기: 시간에 따라 글자 수가 늘어난다', () => {
  const ov = { text: '안녕하세요', animIn: { type: 'typewriter', duration: 1 } };
  assert.equal(typedChars(ov, 0), 0); assert.equal(typedChars(ov, 0.5), 2); assert.equal(typedChars(ov, 1), 5); assert.equal(typedChars(ov, 9), 5);
});

function sample() {
  let e = emptyEdl();
  e = addAsset(e, 'v', { kind: 'video', src: 'uploads/a.mp4', duration: 6 });
  e = addClip(e, 'v');
  return e;
}

test('분할: 같은 길이 유지, 원본 위치는 속도 반영', () => {
  let e = update(sample(), sample().main[0].id, 'speed', 2);
  e = update(e, e.main[0].id, 'speed', 2);
  const before = layoutMain(e).duration;
  const s = splitAt(e, 1);
  assert.equal(s.main.length, 2); close(s.main[0].out, 2); close(s.main[1].in, 2);
  close(layoutMain(s).duration, before);
  assert.notEqual(s.main[0].id, s.main[1].id);
});

test('역재생 클립 분할', () => {
  let e = sample(); e = update(e, e.main[0].id, 'reverse', true);
  const s = splitAt(e, 1);
  close(s.main[0].in, 5); close(s.main[0].out, 6); close(s.main[1].out, 5); close(s.main[1].in, 0);
});

test('정지 프레임: 지금 화면을 1초 끼워 넣고 전체가 1초 늘어난다', () => {
  const e = sample(); const f = freezeAt(e, 2, 1);
  assert.equal(f.main.length, 3); assert.equal(f.main[1].type, 'freeze'); close(f.main[1].at, 2);
  close(layoutMain(f).duration, 7);
});

test('복제·이동·삭제와 되돌리기', () => {
  const h = new History(sample());
  const id = h.present.main[0].id;
  h.push(duplicate(h.present, id)); assert.equal(h.present.main.length, 2);
  h.push(move(h.present, id, 1)); assert.equal(h.present.main[1].id, id);
  h.push(remove(h.present, id)); assert.equal(h.present.main.length, 1);
  h.undo(); h.undo(); assert.equal(h.present.main[0].id, id);
  h.redo(); assert.equal(h.present.main[1].id, id);
  assert.ok(h.canUndo && h.canRedo);
});

test('편집 동작은 원래 EDL을 바꾸지 않는다', () => {
  const e = sample(); const snap = JSON.stringify(e);
  splitAt(e, 1); update(e, e.main[0].id, 'adjust.brightness', 0.3); freezeAt(e, 2);
  assert.equal(JSON.stringify(e), snap);
});
