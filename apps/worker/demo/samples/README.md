# 합성 데모 샘플

`composite.html`을 카메라 없이 바로 볼 수 있게 넣은 시험 영상 두 개.

## 여는 법

```bash
node apps/render-worker/server.js
```

브라우저에서:

```
http://127.0.0.1:8787/apps/worker/demo/composite.html?cam=samples/cam.mp4&frame=samples/alpha_stacked.mp4&bx=0.78&bs=0.75
```

- `&split=1`을 붙이면 가운데 선 왼쪽이 보정 전, 오른쪽이 보정 후
- `bx`(가로 위치)·`bs`(크기)는 오른쪽 '배치·비교' 슬라이더로도 바꿀 수 있음
- '카메라 켜기'를 누르면 시험 영상 대신 내 카메라 위에 크리에이터가 겹침

## 파일

| 파일 | 내용 | 원본 · 라이선스 |
|---|---|---|
| `alpha_stacked.mp4` | 크리에이터 역할. 위 절반 = 색, 아래 절반 = 투명도, 720×2560, 2.9초(86프레임) | "Stanky Leg - Tutorial", El Martial, Wikimedia Commons, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) · https://commons.wikimedia.org/wiki/File:Stanky_Leg_-_Tutorial.webm |
| `cam.mp4` | 팬 카메라 역할, 540×960, 8초 | "Maya con abanico", Fabiola Mastache, Wikimedia Commons, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) · https://commons.wikimedia.org/wiki/File:Maya_con_abanico.webm |

바꾼 것: `alpha_stacked.mp4`는 원본의 5.15초~끝(전신이 나오는 구간)을 잘라 `python -m movia_worker.cutout --method u2h`(HQ 다듬기)로 배경을 지운 것이다. 앞 5초는 가슴 아래 확대 화면이라 쓰지 않았다. 품질 점수는 평균 99.5, 최저 98.3. `cam.mp4`는 원본 앞 8초를 잘라 크기를 줄였다. `cam.mp4`는 CC BY-SA 4.0이라, 이 파일을 고쳐 배포할 때도 같은 라이선스를 따른다.
