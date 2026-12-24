const YTV_API_BASE = (process.env.SPIDER_YTV_API || "https://spider-ytv-api.onrender.com").replace(/\/+$/, "");
const YTV_API_KEY = process.env.YTV_API_KEY;
const MAX_VIDEO_SIZE = 64 * 1024 * 1024;
const PENDING_TIME = 3 * 60 * 1000;
const API_TIMEOUT = 45000;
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
    return (
        message?.key?.participant ||
        message?.key?.remoteJid ||
        ""
    );
}

function getPendingKey(message) {
    const jid = message?.key?.remoteJid;
    const stanzaId = getContextInfo(message)?.stanzaId;

    if (!jid || !stanzaId) return null;

    return `${jid}:${stanzaId}`;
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

        if (
            ![
                "youtube.com",
                "www.youtube.com",
                "m.youtube.com",
                "music.youtube.com",
                "youtu.be",
                "www.youtu.be"
            ].includes(host)
        ) {
            return null;
        }

        let id = null;

        if (host.endsWith("youtu.be")) {
            id = url.pathname.split("/").filter(Boolean)[0];
        } else if (url.pathname === "/watch") {
            id = url.searchParams.get("v");
        } else {
            id = url.pathname.match(
                /^\/(?:shorts|live|embed|v)\/([\w-]{11})/
            )?.[1];
        }

        if (!/^[\w-]{11}$/.test(id || "")) return null;

        return `https://www.youtube.com/watch?v=${id}`;
    } catch {
        return null;
    }
}

async function fetchJsonWithRetry(url, attempts = 3, extraHeaders = {}, timeoutMs = API_TIMEOUT) {
    let lastError;

    for (let attempt = 1; attempt <= attempts; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const response = await fetch(url, {
                method: "GET",
                headers: {
                    "User-Agent": "Mozilla/5.0",
                    ...extraHeaders
                },
                signal: controller.signal
            });

            const body = await response.text();

            if (!response.ok) {
                throw new Error(`SPIDER YTV API returned HTTP ${response.status}.`);
            }

            let data;

            try {
                data = JSON.parse(body);
            } catch {
                throw new Error("SPIDER YTV API returned invalid JSON.");
            }

            if (data?.status !== true) {
                throw new Error(data?.message || data?.error || "SPIDER YTV API request failed.");
            }

            return data;
        } catch (error) {
            lastError = error;

            if (attempt < attempts) {
                await new Promise(resolve => setTimeout(resolve, 700 * attempt));
            }
        } finally {
            clearTimeout(timer);
        }
    }

    throw new Error(lastError?.name === "AbortError"
        ? "SPIDER YTV API request timed out."
        : (lastError?.message || "SPIDER YTV API request failed."));
}

function normalizeSearchResult(video) {
    if (!video || typeof video !== "object") return null;

    const rawUrl = video.url || video.videoUrl || video.link ||
        (video.videoId ? `https://www.youtube.com/watch?v=${video.videoId}` : null);
    const url = extractYouTubeUrl(rawUrl);

    if (!url) return null;

    return {
        url,
        title: String(video.title || video.name || "YouTube Video"),
        duration: String(video.duration || video.timestamp || video.duration_string || "Unknown")
    };
}

async function searchYouTube(query) {
    const data = await fetchJsonWithRetry(
        `${YTV_API_BASE}/api/yts?q=${encodeURIComponent(query)}`,
        3,
        { "x-api-key": YTV_API_KEY }
    );

    const results = Array.isArray(data.result) ? data.result : [];
    const video = results.map(normalizeSearchResult).find(Boolean);

    if (!video) {
        throw new Error("No YouTube video found.");
    }

    return video;
}

async function getVideoInfo(url, searchResult = null) {
    return {
        url,
        title: searchResult?.title || "YouTube Video",
        duration: searchResult?.duration || "Unknown",
        heights: [144, 240, 360, 480, 720]
    };
}

async function getVideoDownloadUrl(video, height) {
    if (!YTV_API_KEY) {
        throw new Error("SPIDER YTV API is not configured. Set YTV_API_KEY in the SPIDER-MD environment.");
    }

    const data = await fetchJsonWithRetry(
        `${YTV_API_BASE}/api/ytv2?url=${encodeURIComponent(video.url)}&quality=${encodeURIComponent(height)}`,
        1,
        { "x-api-key": YTV_API_KEY },
        26_000
    );

    const result = data?.result || {};
    const downloadUrl = result.download || result.stream_url;

    if (typeof downloadUrl !== "string" || !/^https?:\/\//i.test(downloadUrl)) {
        throw new Error("SPIDER YTV API did not return a valid video download URL.");
    }

    return {
        url: downloadUrl,
        title: String(result.title || video.title || "YouTube Video")
    };
}

async function downloadVideo(downloadUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 240000);

    try {
        const response = await fetch(downloadUrl, {
            headers: { "User-Agent": "Mozilla/5.0" },
            signal: controller.signal
        });

        if (!response.ok) {
            throw new Error(`Video host returned HTTP ${response.status}.`);
        }

        const declaredSize = Number(response.headers.get("content-length") || 0);

        if (declaredSize > MAX_VIDEO_SIZE) {
            throw new Error("Video exceeds the 64 MB WhatsApp limit.");
        }

        if (!response.body) {
            throw new Error("Video host returned an empty response.");
        }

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

            chunks.push(value);
        }

        if (!total) {
            throw new Error("Downloaded video is empty.");
        }

        const buffer = Buffer.concat(chunks.map(chunk => Buffer.from(chunk)));

        return { buffer, size: total };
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
        sock.sendMessage(
            jid,
            { text },
            { quoted: message }
        );

    try {
        await reply(
            `⬇️ Downloading ${item.title} (${height}p)...`
        );

        const download = await getVideoDownloadUrl(item, height);
        const downloaded = await downloadVideo(download.url);

        await sock.sendMessage(
            jid,
            {
                video: downloaded.buffer,
                mimetype: "video/mp4",
                fileName: `${cleanName(download.title || item.title)}.mp4`,
                caption: "*_MADE BY SPIDER-MD_*�"
            },
            { quoted: message }
        );

        console.log(
            `[SPIDER-MD] YTV completed: ${download.title || item.title} | ${height}p | ${downloaded.size} bytes`
        );

    } catch (error) {
        console.error("[SPIDER-MD] YTV download error:", error);

        await reply(
            `❌ YTV failed:\n${error.message || "Unknown error"}`
        );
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

        if (!context?.stanzaId || !context?.quotedMessage) {
            return false;
        }

        const key = getPendingKey(message);
        if (!key) return false;

        const item = pendingSelections.get(key);
        if (!item || item.processing) return false;

        if (getSender(message) !== item.sender) {
            return false;
        }

        if (Date.now() > item.expires) {
            pendingSelections.delete(key);

            await sock.sendMessage(
                message.key.remoteJid,
                {
                    text: "This YTV quality selection has expired. Please search again."
                },
                { quoted: message }
            );

            return true;
        }

        const choice = String(text || "").trim();

        if (!/^\d+$/.test(choice)) {
            return false;
        }

        const index = Number(choice) - 1;

        if (index < 0 || index >= item.heights.length) {
            await sock.sendMessage(
                message.key.remoteJid,
                {
                    text: `Please reply with a number from 1 to ${item.heights.length}.`
                },
                { quoted: message }
            );

            return true;
        }

        item.processing = true;
        pendingSelections.delete(key);

        await performDownload(
            sock,
            message,
            item.video,
            item.heights[index]
        );

        return true;
    },

    async execute(sock, message, args) {
        const jid = message.key.remoteJid;
        const input = Array.isArray(args)
            ? args.join(" ").trim()
            : String(args || "").trim();

        const sendText = text =>
            sock.sendMessage(
                jid,
                { text },
                { quoted: message }
            );

        if (!input) {
            return sendText(
                "Give a YouTube video URL or search query.\n\nExample:\n.ytv Alan Walker Faded"
            );
        }

        let status;

        try {
            status = await sendText("🔎 Searching YouTube...");

            const directUrl = extractYouTubeUrl(input);
            const searchResult = directUrl ? null : await searchYouTube(input);
            const videoUrl = directUrl || searchResult.url;
            const video = await getVideoInfo(videoUrl, searchResult);

            const menu = [
                `*YOUTUBE VIDEO*`,
                "",
                `*Title:* ${video.title}`,
                `*Duration:* ${video.duration}`,
                "",
                "*AVAILABLE QUALITIES*",
                "",
                ...video.heights.map(
                    (height, index) =>
                        `${index + 1}. ${height}p`
                ),
                "",
                "Reply to this message with a quality number.",
                `Selection expires in ${Math.round(PENDING_TIME / 60000)} minutes.`
            ].join("\n");

            const menuMessage = await sock.sendMessage(
                jid,
                { text: menu },
                { quoted: message }
            );

            if (!menuMessage?.key?.id) {
                throw new Error("Could not create the quality selection menu.");
            }

            const key = `${jid}:${menuMessage.key.id}`;

            pendingSelections.set(key, {
                video,
                heights: video.heights,
                sender: getSender(message),
                expires: Date.now() + PENDING_TIME,
                processing: false
            });

            console.log(
                `[SPIDER-MD] YTV selection created: ${video.title}`
            );

        } catch (error) {
            console.error("[SPIDER-MD] YTV error:", error);

            await sendText(
                `❌ YTV failed:\n${error.message || "Unknown error"}`
            );
        }
    }
};