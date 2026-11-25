import { checkEdl, EDL_LIMITS } from './edits.module';

const base = (assets: Record<string, any>, main: any[] = [{ id: 'c', type: 'clip', asset: 'v', in: 0, out: 1 }]) => ({
  version: 1, canvas: { aspect: '9:16' }, export: { resolution: 720, fps: 30 }, assets, main, overlays: [], audio: [],
});

describe('checkEdl', () => {
  it('내 업로드와 기본 에셋은 통과', () => {
    expect(checkEdl(base({ v: { kind: 'video', src: 'edit-asset/u1/a.mp4' }, s: { kind: 'sprite', src: 'assets/stickers/heart.png' } }), 'u1')).toEqual([]);
  });
  it('남의 업로드·상위 경로·절대 경로는 거부', () => {
    for (const src of ['edit-asset/u2/a.mp4', 'uploads/u1/a.mp4', 'assets/../../etc/passwd', '/etc/passwd', 'https://x.test/a.mp4']) {
      expect(checkEdl(base({ v: { kind: 'video', src } }), 'u1').join()).toMatch(/허용되지 않은 경로/);
    }
  });
  it('없는 자산 참조·빈 메인·버전 오류', () => {
    expect(checkEdl(base({}), 'u1').join()).toMatch(/없는 자산/);
    expect(checkEdl(base({ v: { kind: 'video', src: 'edit-asset/u1/a.mp4' } }, []), 'u1').join()).toMatch(/main/);
    expect(checkEdl({ ...base({ v: { kind: 'video', src: 'edit-asset/u1/a.mp4' } }), version: 2 }, 'u1').join()).toMatch(/version/);
  });
  it('크기·개수 제한', () => {
    const many = Array.from({ length: EDL_LIMITS.main + 1 }, (_, i) => ({ id: `c${i}`, type: 'clip', asset: 'v', in: 0, out: 1 }));
    expect(checkEdl(base({ v: { kind: 'video', src: 'edit-asset/u1/a.mp4' } }, many), 'u1').join()).toMatch(/너무 많음/);
    const big = base({ v: { kind: 'video', src: 'edit-asset/u1/a.mp4' } }) as any;
    big.overlays = [{ id: 'o', type: 'text', text: 'x'.repeat(EDL_LIMITS.bytes), start: 0, duration: 1 }];
    expect(checkEdl(big, 'u1').join()).toMatch(/너무 큼/);
  });
});
