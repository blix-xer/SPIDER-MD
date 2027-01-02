import { downloadNoraVideo } from "../utils/musicProviderSupport.js";
import { downloadYouTubeVideoLocal } from "../utils/localYouTube.js";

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

async function performDownload(sock, message, video, quality) {
    const jid = message.key.remoteJid;
    const reply = text => sock.sendMessage(jid, { text }, { quoted: message });

    try {
        await reply("Downloading " + video.title + " (" + quality + "p) as MP4...");
        const videoUrl = "https://www.youtube.com/watch?v=" + video.id;
        let buffer;
        try {
            buffer = await downloadNoraVideo(videoUrl, quality, MAX_VIDEO_SIZE);
            if (!buffer?.length) throw new Error("Nora/Kira provider returned an empty video.");
        } catch (providerError) {
            console.warn("[SPIDER-MD] YTV provider failed; trying local yt-dlp:", providerError?.message || providerError);
            try {
                buffer = await downloadYouTubeVideoLocal(videoUrl, quality, MAX_VIDEO_SIZE);
            } catch (localError) {
                throw new Error(
                    "Both video download methods failed. Provider: " +
                    String(providerError?.message || providerError).slice(0, 250) +
                    "; yt-dlp: " +
                    String(localError?.message || localError).slice(0, 500)
                );
            }
        }
        if (!buffer?.length) throw new Error("The video download returned an empty file.");

        await sock.sendMessage(jid, {
            video: buffer,
            mimetype: "video/mp4",
            fileName: cleanName(video.title) + ".mp4",
            caption: "*_MADE BY SPIDER-MD_*"
        }, { quoted: message });

        console.log("[SPIDER-MD] YTV completed via Nora/Kira provider: " + video.title + " | " + quality + "p | " + buffer.length + " bytes");
    } catch (error) {
        console.error("[SPIDER-MD] YTV provider download error:", error);
        await reply("YTV failed:\n" + String(error?.message || error).slice(0, 700));
    }
}

export const ytv = {
    name: "ytv",
    aliases: ["ytvideo"],
    category: "DOWNLOAD",
    description: "Download YouTube videos as MP4",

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
            let id;
            let title;

            try {
                id = getVideoId(input);
                title = await getTitle(id);
            } catch {
                let results = [];
                try {
                    results = await searchNoraYouTube(input);
                } catch (providerError) {
                    console.warn("[SPIDER-MD] YTV search provider failed:", providerError?.message || providerError);
                }

                if (!results.length) {
                    try {
                        results = await searchYouTubeLocal(input, 8);
                    } catch (localError) {
                        throw new Error("YouTube search failed: " + String(localError?.message || localError).slice(0, 500));
                    }
                }

                const selected = results[0];
                id = selected?.videoId || selected?.id;
                if (!/^[\\w-]{11}$/.test(String(id || ""))) {
                    throw new Error("No valid YouTube video was found for that search.");
                }
                title = selected.title || await getTitle(id);
            }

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

            console.log("[SPIDER-MD] YTV quality selection created: " + title);
        } catch (error) {
            console.error("[SPIDER-MD] YTV error:", error);
            await sendText("❌ YTV failed:\n" + String(error?.message || error).slice(0, 700));
        }
    }
};
