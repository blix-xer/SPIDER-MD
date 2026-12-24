FROM node:24-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

# Use a pinned yt-dlp nightly containing the post-2026.12.12 YouTube
# webpage-client extraction fixes.
ARG YT_DLP_VERSION=2026.12.22.232701
ARG YT_DLP_SHA256=585357503a8ad15b0b0ca4a68a93b9f3a32db26d982a0f40fbc65264841ffb62

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl python3 \
    && curl -fsSL "https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/download/${YT_DLP_VERSION}/yt-dlp_linux" -o /usr/local/bin/yt-dlp \
    && echo "${YT_DLP_SHA256}  /usr/local/bin/yt-dlp" | sha256sum -c - \
    && chmod 0755 /usr/local/bin/yt-dlp \
    && rm -rf /var/lib/apt/lists/*

COPY package.json ./
COPY server.js ./

USER node
EXPOSE 10000
CMD ["npm", "start"]
