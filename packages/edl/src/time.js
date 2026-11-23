// 시간 계산: 캔버스 크기, 속도(곡선 포함)·역재생, 메인 트랙 배치(전환 겹침).
// 브라우저 미리보기와 서버 렌더(ffmpeg 생성기)가 이 파일 하나를 같이 쓴다 → 두 쪽 길이가 어긋나지 않는다.

export const ASPECTS = { '9:16': [9, 16], '16:9': [16, 9], '1:1': [1, 1], '4:5': [4, 5], '4:3': [4, 3], '3:4': [3, 4], '2:3': [2, 3], '21:9': [21, 9] };

const even = v => Math.max(2, Math.round(v / 2) * 2);

/** 캔버스 픽셀 크기. resolution = 짧은 변(720이면 9:16 → 720×1280) */
export function canvasSize(aspect = '9:16', resolution = 720) {
  const [a, b] = ASPECTS[aspect] || ASPECTS['9:16'];
  return a <= b ? { w: even(resolution), h: even(resolution * b / a) } : { w: even(resolution * a / b), h: even(resolution) };
}

export const SPEED_SEGMENTS = 8;
const r6 = v => Math.round(v * 1e6) / 1e6;

/** 속도 곡선 값(원본 재생 진행률 p 0~1에서의 배속). 점 사이는 직선 */
export function speedAt(curve, p) {
  if (!curve || !curve.length) return 1;
  const pts = [...curve].sort((a, b) => a.p - b.p);
  if (p <= pts[0].p) return pts[0].v;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (p <= b.p) return b.p === a.p ? b.v : a.v + (b.v - a.v) * (p - a.p) / (b.p - a.p);
  }
  return pts[pts.length - 1].v;
}

/**
 * 메인 클립을 '일정한 속도 구간' 목록으로 바꾼다. 곡선이면 원본을 8등분하고 각 구간 가운데 값의 속도를 쓴다.
 * 구간의 src는 '재생 순서 기준' 원본 길이 위치(역재생이면 뒤집은 뒤의 위치). ffmpeg는 구간마다 setpts/atempo.
 * @returns [{ from, to, speed }] (from/to = 자른 조각 안에서의 초)
 */
export function speedSegments(item) {
  const len = Math.max(0, (item.out ?? 0) - (item.in ?? 0));
  if (!item.speedCurve || item.speedCurve.length < 2) return [{ from: 0, to: r6(len), speed: item.speed ?? 1 }];
  const segs = [];
  for (let i = 0; i < SPEED_SEGMENTS; i++) {
    const p0 = i / SPEED_SEGMENTS, p1 = (i + 1) / SPEED_SEGMENTS;
    segs.push({ from: r6(len * p0), to: r6(len * p1), speed: r6(speedAt(item.speedCurve, (p0 + p1) / 2)) });
  }
  return segs;
}

/** 메인 트랙 항목의 타임라인 길이(초) */
export function itemDuration(item) {
  if (item.type === 'freeze' || item.type === 'image') return item.duration ?? 2;
  return r6(speedSegments(item).reduce((s, g) => s + (g.to - g.from) / g.speed, 0));
}

/** 항목 시작부터 local초 지났을 때 보여 줄 원본 시각(미리보기가 video.currentTime에 넣을 값) */
export function sourceTimeAt(item, local) {
  if (item.type === 'freeze') return item.at ?? 0;
  if (item.type === 'image') return 0;
  const segs = speedSegments(item);
  let acc = 0, pos = segs.length ? segs[segs.length - 1].to : 0;
  for (const g of segs) {
    const d = (g.to - g.from) / g.speed;
    if (local <= acc + d) { pos = g.from + (local - acc) * g.speed; break; }
    acc += d;
  }
  return item.reverse ? (item.out ?? 0) - pos : (item.in ?? 0) + pos;
}

/** 전환 길이: 앞뒤 항목 길이의 절반을 넘지 않게 */
export function transitionDuration(a, b) {
  if (!a.transition) return 0;
  return r6(Math.min(a.transition.duration, itemDuration(a) / 2, itemDuration(b) / 2));
}

/**
 * 메인 트랙 배치. 전환이 있으면 다음 항목이 그만큼 일찍 시작해 겹친다(ffmpeg xfade의 offset과 같음).
 * @returns { items: [{ item, index, start, end, duration, transIn, transOut }], duration }
 */
export function layoutMain(edl) {
  const list = edl.main || [];
  const out = [];
  let t = 0;
  for (let i = 0; i < list.length; i++) {
    const it = list[i], d = itemDuration(it);
    const transIn = i > 0 ? transitionDuration(list[i - 1], it) : 0;
    const start = r6(Math.max(0, t - transIn));
    const transOut = i < list.length - 1 ? transitionDuration(it, list[i + 1]) : 0;
    out.push({ item: it, index: i, start, end: r6(start + d), duration: d, transIn, transOut });
    t = start + d;
  }
  return { items: out, duration: r6(t) };
}

/** 전체 길이 = 메인 트랙 길이(오버레이·음악은 메인 길이에 맞춰 잘림) */
export function totalDuration(edl) { return layoutMain(edl).duration; }

/** 타임라인 시각 t에 보이는 메인 항목들(전환 중이면 2개)과 전환 진행률 */
export function activeMain(layout, t) {
  const hits = layout.items.filter(x => t >= x.start && t < x.end + 1e-9);
  if (hits.length >= 2) {
    const [a, b] = hits.slice(-2);
    const p = b.transIn > 0 ? Math.min(1, Math.max(0, (t - b.start) / b.transIn)) : 1;
    return { from: a, to: b, progress: p, type: a.item.transition?.type || 'fade' };
  }
  return { from: hits[0] || layout.items[layout.items.length - 1] || null, to: null, progress: 0 };
}
