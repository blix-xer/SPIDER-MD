import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT || 10000);
const API_KEY = process.env.YTV_API_KEY;
const YT_DLP_PATH = process.env.YT_DLP_PATH || "/usr/local/bin/yt-dlp";
const ALLOWED_QUALITIES = new Set([144, 240, 360, 480, 720]);
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 20;
const requestCounts = new Map();

const send = (res, status, payload) => {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(JSON.stringify(payload));
};

function isYouTubeUrl(value) {
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    return parsed.protocol === "https:" &&
      ["youtube.com", "m.youtube.com", "youtu.be", "music.youtube.com"].includes(host);
  } catch {
    return false;
  }
}

function withinRateLimit(ip) {
  const now = Date.now();
  const current = requestCounts.get(ip);
  if (!current || now - current.startedAt >= RATE_WINDOW_MS) {
    requestCounts.set(ip, { startedAt: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= RATE_LIMIT;
}

function logYtDlpFailure(requestId, operation, error) {
  const stderr = String(error?.stderr || "").trim().slice(0, 4000);
  console.error("[SPIDER-YTV] yt-dlp failed", {
    requestId,
    operation,
    code: error?.code || null,
    signal: error?.signal || null,
    message: String(error?.message || "Unknown yt-dlp error").slice(0, 500),
    stderr: stderr || null
  });
}

async function runYtDlp(args, operation, requestId, timeout = 60_000) {
  try {
    return await execFileAsync(YT_DLP_PATH, args, {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true
    });
  } catch (error) {
    logYtDlpFailure(requestId, operation, error);
    throw error;
  }
}

async function searchVideos(query, requestId) {
  const { stdout } = await runYtDlp([
    "--no-warnings",
    "--js-runtimes", "node",
    "--dump-single-json",
    "--flat-playlist",
    "--playlist-end", "1",
    `ytsearch1:${query}`
  ], "search", requestId, 60_000);

  const data = JSON.parse(stdout);
  const video = data.entries?.[0] || data;
  const id = video?.id || video?.videoId;

  if (!/^[\w-]{11}$/.test(id || "")) {
    throw new Error("YouTube search returned no valid video.");
  }

  return [{
    url: `https://www.youtube.com/watch?v=${id}`,
    videoId: id,
    title: String(video.title || "YouTube video").slice(0, 180),
    duration: video.duration_string || video.duration || "Unknown"
  }];
}

async function getVideo(url, quality, requestId) {
  // Prefer a single-file MP4 containing both audio and video. Fall back to
  // another single-file format at or below the selected resolution.
  const format = `best[height<=${quality}][ext=mp4][vcodec!=none][acodec!=none]/best[height<=${quality}][vcodec!=none][acodec!=none]`;
  const { stdout } = await runYtDlp([
    "--no-warnings",
    "--js-runtimes", "node",
    "--no-playlist",
    "--skip-download",
    "--format", format,
    "--format-sort", "res,ext:mp4:m4a",
    "--dump-single-json",
    url
  ], "video-resolution", requestId, 90_000);

  const info = JSON.parse(stdout);
  if (!info?.url || !/^https:\/\//i.test(info.url)) {
    throw new Error("yt-dlp did not return a direct single-file video stream.");
  }

  return {
    download: info.url,
    stream_url: info.url,
    title: String(info.title || "YouTube video").slice(0, 180),
    quality: Number(info.height) || quality,
    ext: info.ext || "mp4",
    duration: Number(info.duration) || null
  };
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && requestUrl.pathname === "/health") {
    return send(res, 200, {
      ok: true,
      service: "spider-ytv-api",
      apiKeyConfigured: Boolean(API_KEY)
    });
  }

  const isSearch = requestUrl.pathname === "/api/yts";
  const isVideo = ["/api/ytv", "/api/ytv2"].includes(requestUrl.pathname);
  if (req.method !== "GET" || (!isSearch && !isVideo)) {
    return send(res, 404, { status: false, message: "Endpoint not found." });
  }

  if (!API_KEY) {
    return send(res, 503, { status: false, message: "API is not configured." });
  }

  if (req.headers["x-api-key"] !== API_KEY) {
    return send(res, 401, { status: false, message: "Unauthorized." });
  }

  const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket.remoteAddress || "unknown";
  if (!withinRateLimit(ip)) {
    return send(res, 429, { status: false, message: "Rate limit exceeded. Try again shortly." });
  }

  const requestId = randomUUID();

  if (isSearch) {
    const query = String(requestUrl.searchParams.get("q") || "").trim().slice(0, 200);
    if (!query) {
      return send(res, 400, { status: false, message: "Provide a YouTube search query." });
    }

    try {
      const result = await searchVideos(query, requestId);
      return send(res, 200, { status: true, result });
    } catch (error) {
      console.error("[SPIDER-YTV] Search request failed", {
        requestId,
        message: String(error?.message || "Unknown error").slice(0, 500)
      });
      return send(res, 502, {
        status: false,
        requestId,
        message: "YouTube search failed. Check the SPIDER YTV API logs for this request ID."
      });
    }
  }

  const videoUrl = requestUrl.searchParams.get("url") || "";
  const quality = Number(requestUrl.searchParams.get("quality") || 720);

  if (!isYouTubeUrl(videoUrl)) {
    return send(res, 400, { status: false, message: "Provide a valid HTTPS YouTube URL." });
  }

  if (!ALLOWED_QUALITIES.has(quality)) {
    return send(res, 400, {
      status: false,
      message: "Unsupported quality.",
      allowedQualities: [...ALLOWED_QUALITIES]
    });
  }

  try {
    const result = await getVideo(videoUrl, quality, requestId);
    return send(res, 200, { status: true, result });
  } catch (error) {
    console.error("[SPIDER-YTV] Video resolution failed", {
      requestId,
      message: String(error?.message || "Unknown error").slice(0, 500)
    });
    return send(res, 502, {
      status: false,
      requestId,
      message: "Unable to obtain a compatible single-file video stream. Check the SPIDER YTV API logs for this request ID."
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SPIDER YTV API listening on port ${PORT}`);
});
