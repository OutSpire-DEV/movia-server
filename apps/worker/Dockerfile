# MOVIA 배경 제거 워커
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 U2NET_HOME=/models
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libegl1 libgles2 libgl1 libglib2.0-0 \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# 사람 분할 모델을 이미지에 미리 받아 두어 첫 작업이 느리지 않게 함
RUN python -c "from rembg import new_session; new_session('u2net_human_seg')"
COPY movia_worker ./movia_worker
CMD ["python", "-m", "movia_worker.run"]
