import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { extractViewOnce, hasViewOnceContent } from "../utils/viewOnce.js";
import { getStoredMessage } from "../utils/messageStore.js";

function findQuotedContext(content) {
    const pending = [content];
    const seen = new Set();

    while (pending.length) {
        const current = pending.shift();
        if (!current || typeof current !== "object" || seen.has(current)) continue;
        seen.add(current);

        if (current.contextInfo?.quotedMessage && current.contextInfo?.stanzaId) {
            return current.contextInfo;
        }

        for (const [key, value] of Object.entries(current)) {
            if (key === "contextInfo" || key === "messageContextInfo") continue;
            if (value && typeof value === "object" && !Buffer.isBuffer(value)) {
                pending.push(value);
            }
        }
    }

    return null;
}

function getQuoted(message) {
    const context = findQuotedContext(message?.message);
    if (!context?.quotedMessage || !context.stanzaId) return null;

    const stored = getStoredMessage(context.stanzaId);
    const storedKey = stored?.key || {};

    return {
        key: {
            remoteJid: message.key.remoteJid,
            id: context.stanzaId,
            participant:
                context.participant ||
                storedKey.participant ||
                storedKey.participantAlt,
            fromMe: storedKey.fromMe === true
        },
        message: context.quotedMessage
    };
}

export const vv = {
    name: "vv",
    category: "WHATSAPP",
    description: "Retrieve a replied View Once photo, video, audio, or document",

    async execute(sock, message) {
        const jid = message.key.remoteJid;
        const quoted = getQuoted(message);
        const extracted = extractViewOnce(quoted?.message);

        if (!quoted || !extracted || !hasViewOnceContent(extracted)) {
            return sock.sendMessage(jid, {
                text: "Reply to a View Once photo, video, audio, or document with .vv"
            }, { quoted: message });
        }

        if (extracted.isText) {
            return sock.sendMessage(jid, {
                text: extracted.text
            }, { quoted: message });
        }

        const mediaMessage = {
            ...quoted,
            message: extracted.message
        };

        const buffer = await downloadMediaMessage(
            mediaMessage,
            "buffer",
            {},
            { reuploadRequest: sock.updateMediaMessage }
        );

        if (!Buffer.isBuffer(buffer) || !buffer.length) {
            throw new Error("Unable to retrieve the View Once media.");
        }

        const node = extracted.message[extracted.type] || {};
        const caption = typeof node.caption === "string" ? node.caption : undefined;
        let payload;

        switch (extracted.type) {
            case "imageMessage":
                payload = {
                    image: buffer,
                    mimetype: node.mimetype || "image/jpeg",
                    ...(caption ? { caption } : {})
                };
                break;
            case "videoMessage":
                payload = {
                    video: buffer,
                    mimetype: node.mimetype || "video/mp4",
                    ...(caption ? { caption } : {})
                };
                break;
            case "audioMessage":
                payload = {
                    audio: buffer,
                    mimetype: node.mimetype || "audio/ogg; codecs=opus",
                    ptt: node.ptt === true
                };
                break;
            case "documentMessage":
                payload = {
                    document: buffer,
                    mimetype: node.mimetype || "application/octet-stream",
                    fileName: node.fileName || "view-once-file"
                };
                break;
            default:
                return sock.sendMessage(jid, {
                    text: "This View Once media type is not supported."
                }, { quoted: message });
        }

        return sock.sendMessage(jid, payload, { quoted: message });
    }
};
