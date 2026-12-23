FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

ARG YT_DLP_VERSION=2026.10.26

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        ffmpeg \
        libchromaprint-tools \
    && curl -fsSL \
        "https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}/yt-dlp" \
        -o /usr/local/bin/yt-dlp \
    && chmod 0755 /usr/local/bin/yt-dlp \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
    && npm cache clean --force

COPY --chown=node:node . .
RUN mkdir -p /app/data \
    && chown -R node:node /app

USER node

# Render Secret Files are copied into the persistent data directory at startup.
# GITHUB_TOKEN should be provided as an environment variable, not a file.
CMD ["sh", "-c", "set -eu; mkdir -p /app/data; umask 077; for name in acrcloud.json lrclib.json acoustid.json spider-api.json secrets.json; do if [ -f \"/etc/secrets/$name\" ]; then cp \"/etc/secrets/$name\" \"/app/data/$name\"; fi; done; exec npm start"]
