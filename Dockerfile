FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu python3 python3-venv libglib2.0-0 ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements*.txt ./
RUN python3 -m venv /venv && /venv/bin/pip install --no-cache-dir -r requirements.txt
# docker build --build-arg LOCAL_WHISPER=1 ... adds offline transcription
ARG LOCAL_WHISPER=0
RUN if [ "$LOCAL_WHISPER" = "1" ]; then /venv/bin/pip install --no-cache-dir -r requirements-local-whisper.txt; fi
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
ENV PYTHON=/venv/bin/python DATA_DIR=/app/data NODE_ENV=production
EXPOSE 3000
CMD ["node", "server/index.js"]
