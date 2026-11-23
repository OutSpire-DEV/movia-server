# MOVIA 배경 제거 워커
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 MOVIA_MODELS=/models
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libegl1 libgles2 libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY movia_worker ./movia_worker
# 사람 분할 모델(u2net_human_seg·MODNet)을 이미지에 미리 받아 두어 첫 작업이 느리지 않게 함
RUN python -c "from movia_worker.segment import _session; _session('u2net_human_seg.onnx'); _session('modnet.onnx')"
CMD ["python", "-m", "movia_worker.run"]
