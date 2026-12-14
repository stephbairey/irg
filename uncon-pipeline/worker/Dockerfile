# UnCon video worker: Python + ffmpeg. Polls R2, processes, archives to Drive.
FROM python:3.12-slim-trixie

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY *.py ./
COPY fonts ./fonts
COPY assets ./assets

RUN useradd --create-home --uid 1000 worker && mkdir -p /work /secrets && chown worker /work
USER worker

ENV PYTHONUNBUFFERED=1 \
    UNCON_R2_FILE=/secrets/r2.txt \
    UNCON_GOOGLE_CLIENT=/secrets/google-client.json \
    UNCON_GOOGLE_TOKEN=/secrets/google-token.json \
    UNCON_YOUTUBE_TOKEN=/secrets/youtube-token.json \
    UNCON_WORK_DIR=/work

CMD ["python", "run.py"]
