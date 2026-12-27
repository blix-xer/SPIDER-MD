const API_BASE = "https://lokixer.koyeb.app/";
const MAX_VIDEO_SIZE = 128 * 1024 * 1024;
const SELECTION_TTL = 3 * 60 * 1000;
const pendingSelections = new Map();

function getTextFromMessage(content) {
    if (!content) return "";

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
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption ||
        ""
    ).trim();
}

function getContextInfo(message) {
    let content = message?.message;
    for (let i = 0; i < 10 && content; i++) {
        const wrapped =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;
        if (!wrapped) break;
        content = wrapped;
    }
    return content?.extendedTextMessage?.contextInfo ||
        content?.imageMessage?.contextInfo ||
        content?.videoMessage?.contextInfo ||
        content?.documentMessage?.contextInfo ||
        null;
}

function getSenderIds(message) {
    return [
        message?.key?.participant,
        message?.key?.participantAlt,
        message?.key?.remoteJid,
        message?.key?.remoteJidAlt
    ].filter(Boolean).map(value => String(value).toLowerCase());
}

function sameSender(left = [], right = []) {
    return left.some(value => right.includes(value));
}

function getFacebookUrl(text) {
    const matches = String(text || "").match(/https?:\\/\\/[^\\s]+/gi) || [];

    return matches
        .map(url => url.replace(/[)\\]}>,.!?]+$/g, ""))
        .find(url => {
            try {
                const hostname = new URL(url).hostname
                    .toLowerCase()
                    .replace(/^www\\./, "");

                return (
                    hostname === "facebook.com" ||
                    hostname.endsWith(".facebook.com") ||
                    hostname === "fb.watch" ||
                    hostname.endsWith(".fb.watch")
                );
            } catch {
                return false;
            }
        }) || "";
}

async function react(sock, message, emoji) {
    try {
        await sock.sendMessage(message.key.remoteJid, {
            react: { text: emoji, key: message.key }
        });
    } catch {}
}

async function sendFacebookVideo(sock, message, videoUrl) {
    const jid = message.key.remoteJid;
    const apiResponse = await fetch(videoUrl, {
        signal: AbortSignal.timeout(120000)
    });

    if (!apiResponse.ok) {
        throw new Error(`Video download failed with HTTP ${apiResponse.status}`);
    }

    const contentType = (apiResponse.headers.get("content-type") || "video/mp4").toLowerCase();
    if (!contentType.startsWith("video/") && !contentType.includes("octet-stream")) {
        throw new Error(`Unsupported video content type: ${contentType}`);
    }

    const declaredSize = Number(apiResponse.headers.get("content-length") || 0);
    if (declaredSize > MAX_VIDEO_SIZE) {
        throw new Error("The video is too large to send.");
    }

    const videoBuffer = Buffer.from(await apiResponse.arrayBuffer());
    if (!videoBuffer.length) throw new Error("Downloaded video is empty.");
    if (videoBuffer.length > MAX_VIDEO_SIZE) throw new Error("The video is too large to send.");

    await sock.sendMessage(jid, {
        video: videoBuffer,
        mimetype: contentType.startsWith("video/") ? contentType.split(";")[0] : "video/mp4",
        caption: "Facebook video downloaded successfully."
    }, { quoted: message });
}

export const fb = {
    name: "fb",
    aliases: ["facebook"],
    category: "DOWNLOAD",
    description: "Download Facebook videos",

    hasPendingReply(message) {
        const stanzaId = getContextInfo(message)?.stanzaId;
        const jid = message?.key?.remoteJid;
        if (!jid || !stanzaId) return false;

        const key = `${jid}:${stanzaId}`;
        const item = pendingSelections.get(key);
        if (!item) return false;
        if (Date.now() > item.expires) {
            pendingSelections.delete(key);
            return false;
        }
        return true;
    },

    async handleReply(sock, message, text) {
        const context = getContextInfo(message);
        const jid = message?.key?.remoteJid;
        if (!jid || !context?.stanzaId || !context?.quotedMessage) return false;

        const key = `${jid}:${context.stanzaId}`;
        const item = pendingSelections.get(key);
        if (!item) return false;

        if (Date.now() > item.expires) {
            pendingSelections.delete(key);
            await sock.sendMessage(jid, {
                text: "This Facebook quality selection has expired. Please send the link again."
            }, { quoted: message });
            return true;
        }

        if (item.processing || !sameSender(item.senderIds, getSenderIds(message))) return false;

        const choice = String(text || "").trim();
        if (!/^\\d+$/.test(choice)) return false;

        const selected = item.options[Number(choice) - 1];
        if (!selected) {
            await sock.sendMessage(jid, {
                text: "Please reply with 1 for HD or 2 for SD."
            }, { quoted: message });
            return true;
        }

        item.processing = true;
        pendingSelections.delete(key);

        try {
            await react(sock, message, "⬇️");
            await sendFacebookVideo(sock, message, selected.url);
            await react(sock, message, "✅");
        } catch (error) {
            console.error("[SPIDER-MD] Facebook downloader error:", error);
            await react(sock, message, "❌");
            await sock.sendMessage(jid, {
                text: "Could not download the Facebook video.\\nPlease check that the link is public and try again."
            }, { quoted: message });
        }

        return true;
    },

    async execute(sock, message, args) {
        const jid = message.key.remoteJid;
        const quotedMessage =
            message.message?.extendedTextMessage?.contextInfo?.quotedMessage ||
            message.message?.ephemeralMessage?.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const quotedText = getTextFromMessage(quotedMessage);
        const input = [...(args || []), quotedText].filter(Boolean).join(" ");
        const url = getFacebookUrl(input);

        if (!url) {
            return sock.sendMessage(jid, {
                text:
                    "*Need a Facebook public video link*\\n\\n" +
                    "Example: fb https://www.facebook.com/watch/?v=123456\\n\\n" +
                    "Only public Facebook video links are supported."
            }, { quoted: message });
        }

        try {
            await react(sock, message, "⬇️");

            const apiUrl = new URL("download/facebook", API_BASE);
            apiUrl.searchParams.set("url", url);

            const apiResponse = await fetch(apiUrl, {
                signal: AbortSignal.timeout(60000)
            });

            if (!apiResponse.ok) {
                throw new Error(`Facebook API returned HTTP ${apiResponse.status}`);
            }

            const response = await apiResponse.json();
            const result = response?.result;
            if (!result || (!result.hd && !result.sd)) {
                throw new Error("Facebook API did not return a downloadable video.");
            }

            const options = [
                result.hd ? { label: "HD", url: result.hd } : null,
                result.sd ? { label: "SD", url: result.sd } : null
            ].filter(Boolean);

            if (jid.endsWith("@g.us") && options.length > 1) {
                const menu = await sock.sendMessage(jid, {
                    text: "*Choose Facebook video quality*\\n\\n1. HD\\n2. SD\\n\\nReply to this message with 1 or 2."
                }, { quoted: message });

                if (!menu?.key?.id) throw new Error("Could not create the quality selection menu.");

                pendingSelections.set(`${jid}:${menu.key.id}`, {
                    options,
                    senderIds: getSenderIds(message),
                    expires: Date.now() + SELECTION_TTL,
                    processing: false
                });
                return;
            }

            const selected = jid.endsWith("@g.us")
                ? (options[0] || options[options.length - 1])
                : (options.find(item => item.label === "SD") || options[0]);

            await sendFacebookVideo(sock, message, selected.url);
            await react(sock, message, "✅");
        } catch (error) {
            console.error("[SPIDER-MD] Facebook downloader error:", error);
            await react(sock, message, "❌");
            await sock.sendMessage(jid, {
                text:
                    "Could not download the Facebook video.\\n" +
                    "Please check that the link is public and try again."
            }, { quoted: message });
        }
    }
};
