import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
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

async function getVideo(url, quality) {
  const format = `best[height<=${quality}][ext=mp4][vcodec!=none][acodec!=none]/best[height<=${quality}][vcodec!=none][acodec!=none]`;
  const { stdout } = await execFileAsync(YT_DLP_PATH, [
    "--no-warnings",
    "--no-playlist",
    "--skip-download",
    "--format", format,
    "--dump-single-json",
    url
  ], {
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true
  });

  const info = JSON.parse(stdout);
  if (!info?.url || !/^https:\/\//i.test(info.url)) {
    throw new Error("No compatible direct video stream was returned.");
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

  if (req.method !== "GET" || !["/api/ytv", "/api/ytv2"].includes(requestUrl.pathname)) {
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
    const result = await getVideo(videoUrl, quality);
    return send(res, 200, { status: true, result });
  } catch {
    return send(res, 502, {
      status: false,
      message: "Unable to obtain a compatible video stream. The video may be unavailable or unsupported."
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SPIDER YTV API listening on port ${PORT}`);
});
