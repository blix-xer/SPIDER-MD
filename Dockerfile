FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

ARG YT_DLP_VERSION=2026.12.12

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        unzip \
        ffmpeg \
        gosu \
        libchromaprint-tools \
        python3 \
        tesseract-ocr \
        tesseract-ocr-eng \
        tesseract-ocr-hin \
        tesseract-ocr-mal \
    && curl -fsSL \
        "https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}/yt-dlp" \
        -o /usr/local/bin/yt-dlp \
    && chmod 0755 /usr/local/bin/yt-dlp \
    && curl -fsSL https://deno.land/install.sh | DENO_INSTALL=/usr/local sh -s -- -y \
    && deno --version \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
    && npm cache clean --force

COPY --chown=node:node . .
RUN npm run build \
    && node --check dist/src/index.js \
    && mkdir -p /app/data \
    && chown -R node:node /app

# Start as root only to prepare the mounted data directory and install secret files.
# The bot itself runs as the unprivileged "node" user.
USER root
CMD ["sh", "-c", "set -eu; mkdir -p /app/data; chown node:node /app/data; for name in acrcloud.json lrclib.json acoustid.json spider-api.json secrets.json; do if [ -f \"/etc/secrets/$name\" ]; then install -m 600 -o node -g node \"/etc/secrets/$name\" \"/app/data/$name\"; fi; done; exec gosu node node dist/src/index.js"]
