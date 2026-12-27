import { downloadNoraVideo, downloadVideoUrl } from "../utils/musicProviderSupport.js";

const API = "https://cnv.cx/v2";
const HEADERS = {
    "user-agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36",
    origin: "https://iframe.y2meta-uk.com",
    referer: "https://iframe.y2meta-uk.com/"
};
const QUALITIES = ["1080", "720", "360", "240", "144"];
const MAX_VIDEO_SIZE = 64 * 1024 * 1024;
const PENDING_TIME = 3 * 60 * 1000;
const pendingSelections = new Map();

function getContextInfo(message) {
    let content = message?.message;
    if (!content) return null;
    for (let i = 0; i < 10; i++) {
        const wrapped = content.ephemeralMessage?.message || content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message || content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;
        if (!wrapped) break;
        content = wrapped;
    }
    return content.extendedTextMessage?.contextInfo || content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo || content.documentMessage?.contextInfo || null;
}

function getSender(message) {
    return message?.key?.participant || message?.key?.participantAlt || message?.key?.remoteJid || "";
}

function getSenderIds(message) {
    return [
        message?.key?.participant,
        message?.key?.participantAlt,
        message?.participant
    ].filter(Boolean).map(value => String(value).toLowerCase());
}

function getPendingKey(message) {
    const jid = message?.key?.remoteJid;
    const stanzaId = getContextInfo(message)?.stanzaId;
    return jid && stanzaId ? jid + ":" + stanzaId : null;
}

function cleanName(value) {
    return String(value || "SPIDER-MD").replace(/[^\w\s.-]/g, "").trim().slice(0, 90) || "SPIDER-MD";
}

function getVideoId(input) {
    const text = String(input || "").trim();
    if (/^[\w-]{11}$/.test(text)) return text;

    let url;
    try {
        url = new URL(text);
    } catch {
        throw new Error("Please provide a valid YouTube video URL.");
    }

    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (!["youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"].includes(host)) {
        throw new Error("Only YouTube video links are supported.");
    }

    let id = null;
    if (host === "youtu.be") {
        id = url.pathname.split("/").filter(Boolean)[0];
    } else if (url.pathname === "/watch") {
        id = url.searchParams.get("v");
    } else {
        id = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/)?.[1];
    }

    if (!/^[\w-]{11}$/.test(id || "")) throw new Error("Invalid YouTube video URL.");
    return id;
}

async function getJson(url, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: { ...HEADERS, ...options.headers },
        signal: AbortSignal.timeout(90000)
    });
    const body = await response.text();
    let data;

    try {
        data = JSON.parse(body);
    } catch {
        throw new Error("HTTP " + response.status + ": non-JSON response from " + new URL(url).host);
    }

    if (!response.ok || data.error) {
        throw new Error(data.errorMsg || data.message || ("HTTP " + response.status));
    }
    return data;
}

async function getTitle(id) {
    try {
        const videoUrl = "https://www.youtube.com/watch?v=" + id;
        const url = "https://www.youtube.com/oembed?url=" + encodeURIComponent(videoUrl) + "&format=json";
        const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!response.ok) return id;
        const data = await response.json();
        return data.title || id;
    } catch {
        return id;
    }
}

async function y2mate(input, quality = "360") {
    const q = String(quality || "360");
    if (!QUALITIES.includes(q)) {
        throw new Error("MP4 quality must be one of: " + QUALITIES.join(", "));
    }

    const id = getVideoId(input);
    const keyData = await getJson(API + "/sanity/key?id=" + encodeURIComponent(id));
    const key = keyData.key;
    if (!key) throw new Error("Y2meta did not return a conversion key.");

    const results = await Promise.all([
        getJson(API + "/converter", {
            method: "POST",
            headers: { key, "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                link: "https://youtu.be/" + id,
                format: "mp4",
                audioBitrate: "128",
                videoQuality: q,
                filenameStyle: "pretty",
                vCodec: "h264"
            }).toString()
        }),
        getTitle(id)
    ]);

    const data = results[0];
    const title = results[1];
    if (!data.url) throw new Error("Y2meta did not return a video download URL.");

    return {
        id,
        title,
        format: "mp4",
        quality: q,
        filename: data.filename || (cleanName(title || id) + ".mp4"),
        url: data.url
    };
}

async function download(url) {
    return downloadVideoUrl(url, MAX_VIDEO_SIZE);
}

async function performDownload(sock, message, video, quality) {
    const jid = message.key.remoteJid;
    const reply = text => sock.sendMessage(jid, { text }, { quoted: message });

    try {
        await reply("⬇️ Converting and downloading " + video.title + " (" + quality + "p) via Y2meta...");
        let buffer;

        let primaryError;
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                const converted = await y2mate(video.id, quality);
                buffer = await download(converted.url);
                break;
            } catch (error) {
                primaryError = error;
                if (attempt < 3) {
                    console.warn("[SPIDER-MD] YTV Y2meta attempt " + attempt + " failed:", error?.message || error);
                    await new Promise(resolve => setTimeout(resolve, attempt * 1200));
                }
            }
        }

        if (!buffer) {
            try {
                const videoUrl = "https://www.youtube.com/watch?v=" + video.id;
                buffer = await downloadNoraVideo(videoUrl, quality, MAX_VIDEO_SIZE);
                console.log("[SPIDER-MD] YTV completed via Nora provider fallback: " + video.title);
            } catch (fallbackError) {
                console.warn("[SPIDER-MD] YTV provider fallback failed:", fallbackError?.message || fallbackError);
                throw new Error(
                    "All video providers failed. Y2meta: " +
                    String(primaryError?.message || primaryError) +
                    "; Nora fallback: " +
                    String(fallbackError?.message || fallbackError)
                );
            }
        }

        await sock.sendMessage(jid, {
            video: buffer,
            mimetype: "video/mp4",
            fileName: cleanName(video.title) + ".mp4",
            caption: "*_MADE BY SPIDER-MD_*"
        }, { quoted: message });

        console.log("[SPIDER-MD] YTV completed via Y2meta: " + video.title + " | " + quality + "p | " + buffer.length + " bytes");
    } catch (error) {
        console.error("[SPIDER-MD] YTV conversion/download error:", error);
        await reply("❌ YTV failed:\n" + String(error?.message || error).slice(0, 700));
    }
}

export const ytv = {
    name: "ytv",
    aliases: ["ytvideo"],
    category: "DOWNLOAD",
    description: "Download YouTube videos as MP4 using Y2meta",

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
        if (item.senderIds?.length && !item.senderIds.some(id => getSenderIds(message).includes(id))) return false;

        if (Date.now() > item.expires) {
            pendingSelections.delete(key);
            await sock.sendMessage(message.key.remoteJid, {
                text: "This YTV quality selection has expired. Please send the video link again."
            }, { quoted: message });
            return true;
        }

        const choice = String(text || "").trim();
        if (!/^\d+$/.test(choice)) return false;

        const index = Number(choice) - 1;
        if (index < 0 || index >= item.qualities.length) {
            await sock.sendMessage(message.key.remoteJid, {
                text: "Please reply with a number from 1 to " + item.qualities.length + "."
            }, { quoted: message });
            return true;
        }

        item.processing = true;
        pendingSelections.delete(key);
        await performDownload(sock, message, item.video, item.qualities[index]);
        return true;
    },

    async execute(sock, message, args) {
        const jid = message.key.remoteJid;
        const input = Array.isArray(args) ? args.join(" ").trim() : String(args || "").trim();
        const sendText = text => sock.sendMessage(jid, { text }, { quoted: message });

        if (!input) {
            return sendText("Send a YouTube video URL or 11-character video ID.\n\nExample:\n.ytv https://youtu.be/k9Tdx6ddOPQ");
        }

        try {
            const id = getVideoId(input);
            const title = await getTitle(id);
            const qualities = QUALITIES;

            const menu = [
                "*YOUTUBE VIDEO*",
                "",
                "*Title:* " + title,
                "",
                "*AVAILABLE MP4 QUALITIES*",
                "",
                ...qualities.map((quality, index) => (index + 1) + ". " + quality + "p"),
                "",
                "Reply to this message with a quality number.",
                "Selection expires in " + Math.round(PENDING_TIME / 60000) + " minutes."
            ].join("\n");

            const menuMessage = await sock.sendMessage(jid, { text: menu }, { quoted: message });
            if (!menuMessage?.key?.id) throw new Error("Could not create the quality selection menu.");

            pendingSelections.set(jid + ":" + menuMessage.key.id, {
                video: { id, title },
                qualities,
                senderIds: getSenderIds(message),
                expires: Date.now() + PENDING_TIME,
                processing: false
            });

            console.log("[SPIDER-MD] YTV Y2meta selection created: " + title);
        } catch (error) {
            console.error("[SPIDER-MD] YTV error:", error);
            await sendText("❌ YTV failed:\n" + String(error?.message || error).slice(0, 700));
        }
    }
};
