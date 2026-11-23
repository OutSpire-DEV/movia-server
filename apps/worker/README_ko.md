# MOVIA 워커: 크리에이터 배경 제거 → 투명 '프레임' 영상

크리에이터가 춤추는 영상에서 **크리에이터만 오려 내**, 사용자 카메라 화면 위에 겹칠 수 있는 투명 영상을 만든다.

```
원본 영상 ──ffmpeg──▶ 720p·30fps로 맞춤
           ──사람 분할 모델──▶ 프레임마다 거친 마스크
           ──다듬기──▶ 덩어리 정리 → 움직임 따라 시간 평활화 → 가이디드 필터(경계 맞춤)
                       → 대비 곡선(안개 제거) → 1px 안으로 당기기(헤일로 제거) → 0.8px 깃털
                       → 가장자리 색 정리(배경색 번짐 제거)
           ──인코딩──▶ alpha_stacked.mp4 / alpha.webm / thumb.png
```

## 결과 파일

| 파일 | 내용 | 어디서 쓰나 |
|---|---|---|
| `alpha_stacked.mp4` | H.264, **위 절반 = 색, 아래 절반 = 투명도(회색)**, 720×2560 | **기본.** 사파리·크롬 모두 재생 → WebGL로 카메라 위에 합성 (`demo/composite.html`) |
| `alpha.webm` | VP9 + 알파(yuva420p) | 크롬·엣지·파이어폭스에서 `<video>` 하나로 바로 투명 재생 (사파리는 안 됨) |
| `thumb.png` | 가운데 프레임, 투명 PNG | 프레임 목록 썸네일 |
| `preview_checker.png`, `preview_color.png` | 확인용 합성 이미지 | 품질 확인 |
| `report.json` | 프레임 수, 프레임당 처리 시간 | 로그 |

## 실행

```bash
sudo apt install -y ffmpeg libegl1 libgles2        # libEGL은 MediaPipe가 필요
python3.13 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
export MOVIA_MODELS=~/.movia_models   # 모델 저장 위치(처음 실행 때 자동 다운로드)

python -m movia_worker.cutout 입력.mp4 out/                        # 기본(u2h + HQ 다듬기)
python -m movia_worker.cutout 입력.mp4 out/ --refine basic        # 빠른 다듬기
python -m unittest discover -s apps/worker/tests                    # 단위 시험(모델 없이)
python -m movia_worker.cutout 입력.mp4 cmp/ --compare              # 방법별 비교 이미지
python -m movia_worker.run --local 입력.mp4 out/                   # 워커 한 번 실행(API 없이)
python -m movia_worker.run                                          # API에서 작업 받아 계속 처리
```

워커 환경변수: `API_URL`(예: `https://api.moviaapp.xyz/api/v1` — API 내부 경로가 `/api/v1/internal/...`이라 `/api/v1`까지 적음. 빠뜨리면 워커가 자동으로 붙임), `WORKER_TOKEN`, `MOVIA_SEG_METHOD`(기본 u2h), `POLL_SECONDS`. 저장소 키는 필요 없다(서명 URL 사용).

API 약속(apps/api/src/jobs, 헤더 `X-Worker-Token`, 응답은 `{data}` 봉투):
- `POST /internal/jobs/claim` → `data: null`(일 없음) 또는 `{jobId, frameId, sourceKey, sourceUrl, upload: {alphaKey, alphaUrl, thumbKey, thumbUrl}}`
- 워커: `sourceUrl`에서 원본 받기 → 처리 → `alphaUrl`에 `alpha_stacked.mp4` PUT(video/mp4), `thumbUrl`에 썸네일 jpg PUT(image/jpeg)
- `POST /internal/jobs/:id/complete` ← `{alphaKey, thumbKey, durationMs}` (이 세 키만. API가 다른 키를 거부함)
- `POST /internal/jobs/:id/fail` ← `{reason}` (3번까지 다시 QUEUED)
- `tests/test_run_contract.py`가 가짜 API 서버로 이 약속을 확인함

## 방법 비교 (2026-11-19, 4코어 CPU·GPU 없음, 720×1280 세로 영상 기준)

| 방법 | 모델 라이선스 | 분할 속도(프레임당) | 품질 | 판단 |
|---|---|---|---|---|
| `mediapipe` (selfie_multiclass_256x256) | Apache-2.0 | **약 0.15~0.18초** | 다듬기 후 좋음. 256px 모델이라 신발·손끝이 살짝 둥글게 | 빠른 모드. 미리보기·대량 처리 |
| `rembg-human` (u2net_human_seg) | rembg MIT, U²-Net Apache-2.0 | 약 0.9~1.2초 | **신발·손 가장자리가 가장 또렷**, 영상 자막 같은 글자는 안 잡음 | **기본(추천)** |
| `rembg-isnet` (isnet-general-use) | rembg MIT, DIS Apache-2.0 | 약 2.1초 | 좋지만 화면 위 글자·물건까지 같이 잡는 경우 있음(사람 전용 아님) | 쓰지 않음 |
| `birefnet` (birefnet-portrait) | MIT | **약 27초** | 가장자리 가장 깨끗 | CPU로는 1분 영상에 13시간 → GPU 생기면 고려 |
| RVM (Robust Video Matting) | **GPL-3.0** | (시험 안 함) | 머리카락이 좋다고 알려짐 | 상업 서비스에 코드 공개 의무 위험 → 제외 |

다듬기(가이디드 필터·시간 평활화·색 정리)는 프레임당 약 0.2초 추가(실측 207~233ms).
**1분 영상(1,800프레임) 기준 대략**: mediapipe 약 12분, rembg-human 약 43분(4코어 실측 8초 영상: 240프레임 × 1.43초). Render의 작은 인스턴스(0.5~1 CPU)는 몇 배 느려지므로, 대회 데모는 **크리에이터 영상을 미리 처리**해 두고, 서비스에서는 "처리 중" 상태를 보여 준다.

다듬기 전/후 차이: 다듬기 전에는 신발 둘레에 바닥색(흰 테두리)이 남고 모자 둘레가 뿌옇게 번짐 → 1px 안으로 당기기 + 대비 곡선 + 색 정리로 없앰.

## 크리에이터 촬영 가이드 (품질의 절반은 촬영에서 결정)

1. **단순한 배경**: 무늬 없는 벽, 사람 옷과 다른 색. 뒤에 다른 사람·거울·포스터 없게
2. **밝고 고른 조명**: 정면이나 45° 앞에서. 역광(창문 등지기) 피하기
3. **전신이 다 나오게**: 머리 위·발 아래 여유를 두고, 춤추는 동안 화면 밖으로 나가지 않기
4. **카메라 고정**: 삼각대나 받침. 줌·흔들림 없이
5. **자막·스티커·필터 없이 원본으로**: 글자를 얹은 영상은 글자가 사람과 같이 잡힐 수 있음
6. 헐렁한 옷·긴 머리카락은 괜찮지만, 배경과 같은 색 옷은 피하기
7. 세로 영상(9:16), 60초 이하, 30fps 권장

## 남은 문제(솔직하게)

- 빠르게 움직이는 손·발은 모션 블러 때문에 가장자리가 흐릴 수 있음(모델 공통)
- 머리카락 한 올 단위의 투명도는 CPU 모델로는 한계 → GPU + BiRefNet/전용 매팅 모델이면 개선
- 영상에 이미 박힌 자막·스티커는 사람으로 잘못 잡힐 수 있음(촬영 가이드 5번)
- 사람이 화면에 작게 나오면(단체·원거리 영상) mediapipe는 잘 못 잡음 → 크리에이터가 화면 높이의 1/3 이상 차게 촬영
- 컷이 바뀌는 순간은 시간 평활화를 끊어 잔상을 막음(회색 평균 차이 18 이상이면 새 장면)
- `demo/composite.html`은 문법 검사만 함. 실제 카메라로는 아직 시험 안 함
- 여러 사람이 나오면 가장 큰 사람의 15% 이상 크기인 사람은 모두 남김(한 명만 남기려면 `Refiner(people_ratio=1.0)`)

## 파일

- `movia_worker/media.py`: ffmpeg 읽기·쓰기, 정규화, 투명 영상 인코더
- `movia_worker/segment.py`: 분할 모델(mediapipe / rembg)
- `movia_worker/refine.py`: 마스크 다듬기
- `movia_worker/cutout.py`: 명령줄 도구(처리·비교)
- `movia_worker/run.py`: API 작업 워커
- `demo/composite.html`: 카메라 위에 `alpha_stacked.mp4`를 WebGL로 합성·녹화하는 데모(프론트에서 그대로 옮겨 쓰기)
  - 카메라 없이 바로 보기: `node apps/render-worker/server.js` → `http://127.0.0.1:8787/apps/worker/demo/composite.html?cam=samples/cam.mp4&frame=samples/alpha_stacked.mp4&bx=0.78&bs=0.75` (샘플 출처·라이선스: `demo/samples/README.md`)


## Docker로 돌리기
`apps/worker/Dockerfile`은 python:3.13-slim에 ffmpeg를 깔고, 빌드할 때 사람 분할 모델(u2net_human_seg 약 170MB, MODNet 약 25MB)을 미리 받아 둔다.
```bash
docker build -t movia-worker apps/worker
docker run --rm -e API_URL=http://host.docker.internal:3000/api/v1 -e WORKER_TOKEN=... movia-worker
```
- 메모리: 720p 프레임과 onnx 모델 때문에 512MB에서는 모자랄 수 있다. Render에 올린다면 Background Worker를 Docker 런타임, Standard(2GB) 이상으로(가격은 Render 요금 페이지 확인).
- 대회 기간에는 Render에 올리지 않고 로컬에서 미리 처리하는 것을 권한다(배포가이드.md 1-4).

## 11/22 바뀐 점(고품질 프레임)

- 기본 방법이 `u2h`(u2net_human_seg를 rembg 없이 onnxruntime으로 직접 실행) + `--refine hq`로 바뀜. `fusion`(u2h 몸 + MODNet 가장자리)은 선택. 11/23 비교에서 fusion은 들고 있는 천 색이 머리·팔 가장자리에 번졌음. `requirements-extra.txt`는 예전 방법 비교용
- 다듬기 기본이 `--refine hq`: 양방향 광류 시간 평활화, 빠른 동작 가장자리 모션 블러, 반투명 세부 보존, 실패 프레임 다시 분할, 프레임별 품질 점수(`quality_frames.json`)
- 2코어 Codespace 실측(720p): u2h 1.6초, MODNet 0.9초, fusion 3.2초(분할만). BiRefNet_lite ONNX는 CPU 메모리 부족으로 종료 → GPU
- GPU: `gpu_segment.py`(BiRefNet-matting, ViTMatte), Kaggle 노트북 `kaggle/movia_gpu_matting.ipynb`(`python3 tools/make_kaggle.py`로 다시 만듦)
- 비교 이미지: `python -m movia_worker.compare_outputs 비교.jpg "old=a/alpha_stacked.mp4" "new=b/alpha_stacked.mp4"`
- 합성 보정: `demo/composite.html` + `demo/harmony.js`(촬영 중), `python -m movia_worker.harmonize`(촬영 후, 선택)
- 자세한 설계·라이선스·비용 추정: 대회 폴더 `영상처리_편집기_설계.md`
