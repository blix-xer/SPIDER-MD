import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const KIRAX_YTV_API = "https://kiraxmd-api.onrender.com/api/ytv";
const API_TIMEOUT = 45000;
const MAX_VIDEO_SIZE = 64 * 1024 * 1024;
const PENDING_TIME = 3 * 60 * 1000;
const QUALITY_OPTIONS = [144, 240, 360, 480, 720, 1080, 1440, 2160];
const QUALITY_PROBE = 1080;
const pendingSelections = new Map();

function getContextInfo(message) {
    let content = message?.message;
    if (!content) return null;

    for (let i = 0; i < 10; i++) {
        const wrapped =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;
        if (!wrapped) break;
        content = wrapped;
    }

    return (
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo ||
        null
    );
}

function getSender(message) {
    return message?.key?.participant || message?.key?.remoteJid || "";
}

function getPendingKey(message) {
    const jid = message?.key?.remoteJid;
    const stanzaId = getContextInfo(message)?.stanzaId;
    if (!jid || !stanzaId) return null;
    return jid + ":" + stanzaId;
}

function cleanName(value) {
    return String(value || "SPIDER-MD")
        .replace(/[^\w\s.-]/g, "")
        .trim()
        .slice(0, 90) || "SPIDER-MD";
}

function extractYouTubeUrl(input) {
    const match = String(input || "").match(
        /https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\/[^\s]+/i
    );
    if (!match) return null;

    try {
        const url = new URL(match[0]);
        const host = url.hostname.toLowerCase();

        if (![
            "youtube.com",
            "www.youtube.com",
            "m.youtube.com",
            "music.youtube.com",
            "youtu.be",
            "www.youtu.be"
        ].includes(host)) return null;

        let id = null;

        if (host.endsWith("youtu.be")) {
            id = url.pathname.split("/").filter(Boolean)[0];
        } else if (url.pathname === "/watch") {
            id = url.searchParams.get("v");
        } else {
            id = url.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/)?.[1];
        }

        if (!/^[\w-]{11}$/.test(id || "")) return null;
        return "https://www.youtube.com/watch?v=" + id;
    } catch {
        return null;
    }
}

async function runYtDlp(args, timeout = 60000) {
    return execFileAsync(
        "yt-dlp",
        ["--no-warnings", "--no-playlist", "--js-runtimes", "node", ...args],
        { timeout, maxBuffer: 16 * 1024 * 1024 }
    );
}

async function searchYouTube(query) {
    const { stdout } = await runYtDlp(
        ["--dump-single-json", "--flat-playlist", "--playlist-end", "1", "ytsearch1:" + query],
        60000
    );

    const data = JSON.parse(stdout);
    const video = data.entries?.[0] || data;
    if (!video) throw new Error("No YouTube video found.");

    const id =
        video.id ||
        video.videoId ||
        video.url?.match(/(?:v=|youtu\.be\/)([\w-]{11})/)?.[1];

    if (!/^[\w-]{11}$/.test(id || "")) {
        throw new Error("YouTube search returned an invalid video.");
    }

    return "https://www.youtube.com/watch?v=" + id;
}

async function requestYtvApi(videoUrl, quality) {
    const endpoint = new URL(KIRAX_YTV_API);
    endpoint.searchParams.set("url", videoUrl);
    endpoint.searchParams.set("quality", String(quality));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT);

    try {
        const response = await fetch(endpoint, {
            method: "GET",
            headers: { "User-Agent": "Mozilla/5.0" },
            signal: controller.signal
        });

        const body = await response.text();
        const contentType = response.headers.get("content-type") || "unknown";

        if (!response.ok) {
            console.warn("[SPIDER-MD] YTV provider HTTP error:", JSON.stringify({
                status: response.status,
                contentType,
                requestedQuality: quality
            }));
            throw new Error("KIRAXMD YTV API returned HTTP " + response.status + ".");
        }

        let data;
        try {
            data = JSON.parse(body);
        } catch {
            console.warn("[SPIDER-MD] YTV provider returned non-JSON response:", JSON.stringify({
                status: response.status,
                contentType,
                requestedQuality: quality
            }));
            throw new Error("KIRAXMD YTV API returned invalid JSON.");
        }

        if (data?.status !== true) {
            console.warn("[SPIDER-MD] YTV provider rejected request:", JSON.stringify({
                status: response.status,
                contentType,
                requestedQuality: quality,
                providerMessage: String(data?.message || data?.error || "unspecified").slice(0, 160)
            }));
            throw new Error(
                data?.message ||
                data?.error ||
                "KIRAXMD YTV API could not process this video."
            );
        }

        const result = Array.isArray(data?.result) ? data.result[0] : data?.result;
        let downloadHost = null;
        try {
            if (typeof result === "string") downloadHost = new URL(result).host;
        } catch {}

        console.info("[SPIDER-MD] YTV provider response:", JSON.stringify({
            status: response.status,
            contentType,
            requestedQuality: quality,
            reportedQuality: String(data?.quality || "unknown"),
            hasDownloadUrl: typeof result === "string",
            downloadHost: downloadHost || "unavailable"
        }));

        return data;
    } catch (error) {
        if (error?.name === "AbortError") {
            throw new Error("KIRAXMD YTV API request timed out.");
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

function parseQuality(value) {
    const match = String(value || "").match(/(\d{3,4})\s*p?/i);
    const height = match ? Number(match[1]) : 0;
    return Number.isFinite(height) && height > 0 ? height : 0;
}

function getDownloadUrl(data) {
    const candidate = Array.isArray(data?.result) ? data.result[0] : data?.result;
    if (typeof candidate !== "string") {
        throw new Error("KIRAXMD YTV API did not return a download URL.");
    }

    let parsed;
    try {
        parsed = new URL(candidate);
    } catch {
        throw new Error("KIRAXMD YTV API returned an invalid download URL.");
    }

    if (parsed.protocol !== "https:") {
        throw new Error("KIRAXMD YTV API returned an insecure download URL.");
    }

    return parsed.toString();
}

async function getVideoInfo(url, searchResult = null) {
    // The provider's quality field, not a guessed yt-dlp format list, sets the menu ceiling.
    const probe = await requestYtvApi(url, QUALITY_PROBE);
    const maxHeight = parseQuality(probe.quality);

    if (!maxHeight) {
        throw new Error("KIRAXMD YTV API did not report the video's maximum quality.");
    }

    const heights = QUALITY_OPTIONS.filter(height => height <= maxHeight);
    if (!heights.length) {
        throw new Error("The video's maximum quality (" + probe.quality + ") is below the supported selection range.");
    }

    return {
        title: String(probe.title || searchResult?.title || "YouTube Video"),
        duration: String(probe.duration || searchResult?.duration || "Unknown"),
        url,
        maxHeight,
        heights,
        probeDownloadUrl: getDownloadUrl(probe)
    };
}

async function getVideoDownloadUrl(video, height) {
    if (height === video.maxHeight) return video.probeDownloadUrl;
    const data = await requestYtvApi(video.url, height);
    return getDownloadUrl(data);
}

async function downloadVideo(downloadUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 240000);

    try {
        const response = await fetch(downloadUrl, {
            headers: { "User-Agent": "Mozilla/5.0" },
            signal: controller.signal
        });

        const contentType = response.headers.get("content-type") || "unknown";
        const declaredSize = Number(response.headers.get("content-length") || 0);
        let finalHost = "unavailable";
        try {
            if (response.url) finalHost = new URL(response.url).host;
        } catch {}

        console.info("[SPIDER-MD] YTV file-host response:", JSON.stringify({
            status: response.status,
            contentType,
            contentLength: declaredSize || "unknown",
            finalHost
        }));

        if (!response.ok) {
            throw new Error("Video host returned HTTP " + response.status + ".");
        }
        if (declaredSize > MAX_VIDEO_SIZE) {
            throw new Error("Video exceeds the 64 MB WhatsApp limit.");
        }
        if (!response.body) throw new Error("Video host returned an empty response.");

        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            total += value.byteLength;
            if (total > MAX_VIDEO_SIZE) {
                await reader.cancel();
                throw new Error("Video exceeds the 64 MB WhatsApp limit.");
            }
            chunks.push(Buffer.from(value));
        }

        if (!total) throw new Error("Downloaded video is empty.");
        return { buffer: Buffer.concat(chunks), size: total };
    } catch (error) {
        if (error?.name === "AbortError") {
            throw new Error("Video download timed out.");
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

async function performDownload(sock, message, item, height) {
    const jid = message.key.remoteJid;
    const reply = text =>
        sock.sendMessage(jid, { text }, { quoted: message });

    try {
        await reply("⬇️ Downloading " + item.title + " (" + height + "p)...");

        const downloadUrl = await getVideoDownloadUrl(item, height);
        const downloaded = await downloadVideo(downloadUrl);

        await sock.sendMessage(
            jid,
            {
                video: downloaded.buffer,
                mimetype: "video/mp4",
                fileName: cleanName(item.title) + ".mp4",
                caption: "*_MADE BY SPIDER-MD_*�"
            },
            { quoted: message }
        );

        console.log(
            "[SPIDER-MD] YTV completed: " + item.title + " | " + height + "p | " + downloaded.size + " bytes"
        );
    } catch (error) {
        console.error("[SPIDER-MD] YTV download error:", error);
        await reply("❌ YTV failed:\n" + (error.message || "Unknown error"));
    }
}

export const ytv = {
    name: "ytv",
    aliases: ["ytvideo"],
    category: "DOWNLOAD",
    description: "Download YouTube videos with quality selection",

    hasPendingReply(message) {
        const key = getPendingKey(message);
        const item = key ? pendingSelections.get(key) : null;
        if (!item) return false;

        if (Date.now() > item.expires) {
            pendingSelections.delete(key);
            return false;
        }
        return true;
    },

    async handleReply(sock, message, text) {
        const context = getContextInfo(message);
        if (!context?.stanzaId || !context?.quotedMessage) return false;

        const key = getPendingKey(message);
        if (!key) return false;

        const item = pendingSelections.get(key);
        if (!item || item.processing) return false;
        if (getSender(message) !== item.sender) return false;

        if (Date.now() > item.expires) {
            pendingSelections.delete(key);
            await sock.sendMessage(
                message.key.remoteJid,
                { text: "This YTV quality selection has expired. Please search again." },
                { quoted: message }
            );
            return true;
        }

        const choice = String(text || "").trim();
        if (!/^\d+$/.test(choice)) return false;

        const index = Number(choice) - 1;
        if (index < 0 || index >= item.heights.length) {
            await sock.sendMessage(
                message.key.remoteJid,
                { text: "Please reply with a number from 1 to " + item.heights.length + "." },
                { quoted: message }
            );
            return true;
        }

        item.processing = true;
        pendingSelections.delete(key);

        await performDownload(sock, message, item.video, item.heights[index]);
        return true;
    },

    async execute(sock, message, args) {
        const jid = message.key.remoteJid;
        const input = Array.isArray(args)
            ? args.join(" ").trim()
            : String(args || "").trim();

        const sendText = text =>
            sock.sendMessage(jid, { text }, { quoted: message });

        if (!input) {
            return sendText(
                "Give a YouTube video URL or search query.\n\nExample:\n.ytv Alan Walker Faded"
            );
        }

        try {
            await sendText("🔎 Searching YouTube...");

            let videoUrl = extractYouTubeUrl(input);
            if (!videoUrl) videoUrl = await searchYouTube(input);

            const video = await getVideoInfo(videoUrl);

            const menu = [
                "*YOUTUBE VIDEO*",
                "",
                "*Title:* " + video.title,
                "*Duration:* " + video.duration,
                "*Maximum Quality:* " + video.maxHeight + "p",
                "",
                "*AVAILABLE QUALITIES*",
                "",
                ...video.heights.map((height, index) => (index + 1) + ". " + height + "p"),
                "",
                "Reply to this message with a quality number.",
                "Selection expires in " + Math.round(PENDING_TIME / 60000) + " minutes."
            ].join("\n");

            const menuMessage = await sock.sendMessage(
                jid,
                { text: menu },
                { quoted: message }
            );

            if (!menuMessage?.key?.id) {
                throw new Error("Could not create the quality selection menu.");
            }

            const key = jid + ":" + menuMessage.key.id;
            pendingSelections.set(key, {
                video,
                heights: video.heights,
                sender: getSender(message),
                expires: Date.now() + PENDING_TIME,
                processing: false
            });

            console.log(
                "[SPIDER-MD] YTV selection created: " + video.title + " | max " + video.maxHeight + "p"
            );
        } catch (error) {
            console.error("[SPIDER-MD] YTV error:", error);
            await sendText("❌ YTV failed:\n" + (error.message || "Unknown error"));
        }
    }
};