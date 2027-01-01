import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const execFileAsync = promisify(execFile);
const EXEC_OPTIONS = {
    timeout: 180000,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true
};

function normalizeVideoUrl(value) {
    const raw = String(value || "").trim();
    let url;

    try {
        url = new URL(raw);
    } catch {
        if (/^[\w-]{11}$/.test(raw)) {
            return "https://www.youtube.com/watch?v=" + raw;
        }
        throw new Error("A valid YouTube video URL is required.");
    }

    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (!["youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"].includes(host)) {
        throw new Error("Only YouTube video links are supported.");
    }

    let id = host === "youtu.be"
        ? url.pathname.split("/").filter(Boolean)[0]
        : url.pathname === "/watch"
            ? url.searchParams.get("v")
            : url.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/)?.[1];

    if (!/^[\w-]{11}$/.test(id || "")) {
        throw new Error("The YouTube link does not contain a valid video ID.");
    }

    return "https://www.youtube.com/watch?v=" + id;
}

function normalizeEntries(data) {
    const entries = Array.isArray(data?.entries) ? data.entries : [data];
    return entries.map(item => {
        const id = String(item?.id || item?.videoId || "").trim();
        const rawUrl = String(item?.webpage_url || item?.original_url || item?.url || "").trim();
        const url = /^[\w-]{11}$/.test(rawUrl)
            ? "https://www.youtube.com/watch?v=" + rawUrl
            : rawUrl || (/^[\w-]{11}$/.test(id) ? "https://www.youtube.com/watch?v=" + id : "");
        if (!url) return null;

        let videoId = id;
        if (!/^[\w-]{11}$/.test(videoId)) {
            try {
                const parsed = new URL(url);
                videoId = parsed.hostname.endsWith("youtu.be")
                    ? parsed.pathname.split("/").filter(Boolean)[0]
                    : parsed.searchParams.get("v") || "";
            } catch {}
        }
        if (!/^[\w-]{11}$/.test(videoId)) return null;

        return {
            title: String(item?.title || item?.fulltitle || "YouTube Video"),
            videoId,
            url: "https://www.youtube.com/watch?v=" + videoId,
            duration: item?.duration_string || item?.duration || "Unknown",
            author: item?.uploader || item?.channel || item?.creator || "YouTube",
            thumbnail: item?.thumbnail || ""
        };
    }).filter(Boolean);
}

async function withTempDirectory(prefix, callback) {
    const directory = await mkdtemp(join(tmpdir(), prefix));
    try {
        return await callback(directory);
    } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
}

async function readOutput(directory, extension, maxBytes, label) {
    const files = await readdir(directory);
    const file = files.find(name => name.toLowerCase().endsWith("." + extension));
    if (!file) {
        throw new Error("yt-dlp completed without producing a " + extension.toUpperCase() + " " + label + " file.");
    }

    const filePath = join(directory, file);
    const info = await stat(filePath);
    if (!info.size) throw new Error("yt-dlp produced an empty " + label + " file.");
    if (info.size > maxBytes) {
        throw new Error(label.charAt(0).toUpperCase() + label.slice(1) +
            " exceeds the WhatsApp sending limit (" +
            (info.size / (1024 * 1024)).toFixed(1) + " MB).");
    }

    return readFile(filePath);
}

export async function searchYouTubeLocal(query, limit = 8) {
    const search = String(query || "").trim();
    if (!search) throw new Error("Provide a YouTube search query.");

    const count = Math.min(Math.max(Number(limit) || 8, 1), 10);
    const { stdout } = await execFileAsync("yt-dlp", [
        "--dump-single-json",
        "--flat-playlist",
        "--no-warnings",
        "--skip-download",
        "--playlist-end",
        String(count),
        "ytsearch" + count + ":" + search
    ], {
        ...EXEC_OPTIONS,
        timeout: 45000
    });

    let data;
    try {
        data = JSON.parse(stdout);
    } catch {
        throw new Error("yt-dlp returned invalid YouTube search data.");
    }

    const results = normalizeEntries(data);
    if (!results.length) throw new Error("No YouTube search results were found.");
    return results;
}

export async function downloadYouTubeAudioLocal(videoUrl, maxBytes = 50 * 1024 * 1024) {
    const targetUrl = normalizeVideoUrl(videoUrl);
    return withTempDirectory("spider-md-audio-", async directory => {
        const output = join(directory, "audio.%(ext)s");
        await execFileAsync("yt-dlp", [
            "--js-runtimes", "node",
            "--no-warnings",
            "--no-progress",
            "--no-playlist",
            "--extract-audio",
            "--audio-format", "mp3",
            "--audio-quality", "5",
            "--output", output,
            targetUrl
        ], EXEC_OPTIONS);

        return readOutput(directory, "mp3", maxBytes, "audio");
    });
}

export async function downloadYouTubeVideoLocal(videoUrl, quality = "1080", maxBytes = 64 * 1024 * 1024) {
    const targetUrl = normalizeVideoUrl(videoUrl);
    const height = String(quality || "1080");
    if (!/^(144|240|360|480|720|1080|1440|2160)$/.test(height)) {
        throw new Error("Unsupported YouTube video quality.");
    }

    return withTempDirectory("spider-md-video-", async directory => {
        const output = join(directory, "video.%(ext)s");
        const format = "bv*[height<=" + height + "][ext=mp4]+ba[ext=m4a]/" +
            "b[height<=" + height + "][ext=mp4]/b[height<=" + height + "]";
        await execFileAsync("yt-dlp", [
            "--js-runtimes", "node",
            "--no-warnings",
            "--no-progress",
            "--no-playlist",
            "--max-filesize", Math.max(1, Math.floor(maxBytes / (1024 * 1024))) + "M",
            "-f", format,
            "--merge-output-format", "mp4",
            "--output", output,
            targetUrl
        ], EXEC_OPTIONS);

        return readOutput(directory, "mp4", maxBytes, "video");
    });
}
