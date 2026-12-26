import { config } from "../config.js";

const API_BASE = "https://kiraxmd-api.onrender.com";
const MAX_VIDEO_BYTES = 64 * 1024 * 1024;
const MAX_RETRIES = 3;

function unwrapMessage(content) {
    for (let depth = 0; content && depth < 10; depth++) {
        const wrapped =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;

        if (!wrapped) break;
        content = wrapped;
    }

    return content || {};
}

function getText(content) {
    const message = unwrapMessage(content);

    return String(
        message.conversation ||
        message.extendedTextMessage?.text ||
        message.imageMessage?.caption ||
        message.videoMessage?.caption ||
        message.documentMessage?.caption ||
        ""
    ).trim();
}

function getQuotedText(message) {
    const content = unwrapMessage(message?.message);
    const context =
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo;

    return getText(context?.quotedMessage);
}

function extractTikTokUrl(text) {
    const candidates = String(text || "").match(/https?:\/\/[^\s]+/gi) || [];

    for (const candidate of candidates) {
        const cleaned = candidate.replace(/[)\]}>.,!?]+$/g, "");

        try {
            const url = new URL(cleaned);
            const host = url.hostname.toLowerCase().replace(/^www\./, "");

            if (
                host === "tiktok.com" ||
                host.endsWith(".tiktok.com")
            ) {
                return url.toString();
            }
        } catch {
            // Ignore malformed URLs and continue checking.
        }
    }

    return "";
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function getTikTokVideoUrl(input) {
    const endpoint = new URL("/api/tiktok", API_BASE);
    endpoint.searchParams.set("url", input);

    let lastError;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
            const response = await fetch(endpoint, {
                headers: { "User-Agent": "Mozilla/5.0" },
                signal: AbortSignal.timeout(35000)
            });

            if (!response.ok) {
                throw new Error("TikTok provider returned HTTP " + response.status);
            }

            const data = await response.json();
            const statusOk =
                data?.status === true ||
                data?.status === "success";

            const videoUrl = data?.result?.video_url;

            if (!statusOk || typeof videoUrl !== "string" || !videoUrl.trim()) {
                throw new Error("The TikTok provider did not return a video link.");
            }

            const parsed = new URL(videoUrl);
            if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
                throw new Error("The provider returned an invalid video link.");
            }

            return parsed.toString();
        } catch (error) {
            lastError = error;
            if (attempt < MAX_RETRIES) await sleep(attempt * 1000);
        }
    }

    throw lastError || new Error("TikTok video lookup failed.");
}

async function downloadVideo(videoUrl) {
    const response = await fetch(videoUrl, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(90000)
    });

    if (!response.ok) {
        throw new Error("TikTok video download returned HTTP " + response.status);
    }

    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > MAX_VIDEO_BYTES) {
        throw new Error("This video is too large to send as a WhatsApp video.");
    }

    const contentType = String(
        response.headers.get("content-type") || ""
    ).split(";")[0].toLowerCase();

    if (
        contentType &&
        !contentType.startsWith("video/") &&
        contentType !== "application/octet-stream"
    ) {
        throw new Error("The TikTok provider returned an unsupported media type.");
    }

    const chunks = [];
    let totalBytes = 0;

    if (response.body) {
        const reader = response.body.getReader();

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                totalBytes += value.byteLength;
                if (totalBytes > MAX_VIDEO_BYTES) {
                    await reader.cancel();
                    throw new Error("This video is too large to send as a WhatsApp video.");
                }

                chunks.push(Buffer.from(value));
            }
        } finally {
            reader.releaseLock();
        }
    }

    const buffer = Buffer.concat(chunks);

    if (!buffer.length) {
        throw new Error("The downloaded TikTok video was empty.");
    }

    const isMp4 = buffer.length > 12 &&
        buffer.subarray(4, 8).toString("ascii") === "ftyp";

    if (
        !contentType.startsWith("video/") &&
        !isMp4
    ) {
        throw new Error("The downloaded file does not appear to be a video.");
    }

    return buffer;
}

export const tiktok = {
    name: "tiktok",
    aliases: ["tk"],
    category: "DOWNLOAD",
    description: "Download TikTok videos",

    async execute(sock, message, args = []) {
        const jid = message?.key?.remoteJid;
        if (!jid) return;

        const inputText = [
            Array.isArray(args) ? args.join(" ") : String(args || ""),
            getQuotedText(message)
        ].filter(Boolean).join(" ");

        const url = extractTikTokUrl(inputText);

        if (!url) {
            return sock.sendMessage(
                jid,
                {
                    text: "Please provide a valid TikTok video link.\n\nExample: " +
                        (String(config.prefix || ".") + "tiktok https://www.tiktok.com/@user/video/123456789")
                },
                { quoted: message }
            );
        }

        const sendText = text => sock.sendMessage(
            jid,
            { text },
            { quoted: message }
        );

        try {
            await sendText("*_DOWNLOADING VIDEO....._*");

            const videoUrl = await getTikTokVideoUrl(url);
            const videoBuffer = await downloadVideo(videoUrl);

            await sock.sendMessage(
                jid,
                {
                    video: videoBuffer,
                    mimetype: "video/mp4",
                    fileName: "TikTok_Video.mp4",
                    caption: "DOWNLOAD COMPLETED 🤍"
                },
                { quoted: message }
            );

            console.log(
                "[SPIDER-MD] TikTok video sent | " +
                videoBuffer.length + " bytes"
            );
        } catch (error) {
            console.error(
                "[SPIDER-MD] TikTok downloader failed:",
                error?.message || error
            );

            await sendText(
                "Could not download this TikTok video. Please check the link and try again."
            );
        }
    }
};

