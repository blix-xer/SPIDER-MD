FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

ARG YT_DLP_VERSION=2026.12.12

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl python3 \
    && curl -fsSL "https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}/yt-dlp" -o /usr/local/bin/yt-dlp \
    && chmod 0755 /usr/local/bin/yt-dlp \
    && rm -rf /var/lib/apt/lists/*

COPY package.json ./
COPY server.js ./

USER node
EXPOSE 10000
CMD ["npm", "start"]
