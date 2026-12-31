import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { extractViewOnce, hasViewOnceContent } from "../utils/viewOnce.js";
import { getStoredMessage } from "./../utils/messageStore.js";

function unwrap(content) {
    let current = content || {};
    for (let i = 0; i < 10; i++) {
        const next = current.ephemeralMessage?.message || current.documentWithCaptionMessage?.message;
        if (!next) break;
        current = next;
    }
    return current;
}

function getQuoted(message) {
    const content = unwrap(message.message);
    const context = content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo || content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo;
    if (!context?.quotedMessage || !context.stanzaId) return null;
    const stored = getStoredMessage(context.stanzaId);
    return {
        key: {
            remoteJid: message.key.remoteJid,
            id: context.stanzaId,
            participant: context.participant || stored?.key?.participant,
            fromMe: stored?.key?.fromMe === true
        },
        message: context.quotedMessage
    };
}

export const vv = {
    name: "vv",
    category: "WHATSAPP",
    description: "Retrieve a replied view-once photo, video, or audio",
    async execute(sock, message) {
        const quoted = getQuoted(message);
        const extracted = extractViewOnce(quoted?.message);
        if (!quoted || !extracted || !hasViewOnceContent(extracted)) {
            return sock.sendMessage(message.key.remoteJid, {
                text: "Reply to a View Once photo, video, or audio with .vv"
            }, { quoted: message });
        }
        if (extracted.isText) {
            return sock.sendMessage(message.key.remoteJid, { text: extracted.text }, { quoted: message });
        }
        const mediaMessage = { ...quoted, message: extracted.message };
        const buffer = await downloadMediaMessage(mediaMessage, "buffer", {}, {
            reuploadRequest: sock.updateMediaMessage
        });
        if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Unable to retrieve the view-once media.");
        const node = extracted.message[extracted.type] || {};
        const caption = typeof node.caption === "string" ? node.caption : undefined;
        let payload;
        if (extracted.type === "imageMessage") payload = { image: buffer, mimetype: node.mimetype || "image/jpeg", ...(caption ? { caption } : {}) };
        else if (extracted.type === "videoMessage") payload = { video: buffer, mimetype: node.mimetype || "video/mp4", ...(caption ? { caption } : {}) };
        else if (extracted.type === "audioMessage") payload = { audio: buffer, mimetype: node.mimetype || "audio/ogg; codecs=opus", ptt: node.ptt === true };
        else if (extracted.type === "documentMessage") payload = { document: buffer, mimetype: node.mimetype || "application/octet-stream", fileName: node.fileName || "view-once-file" };
        else return sock.sendMessage(message.key.remoteJid, { text: "This View Once media type is not supported." }, { quoted: message });
        return sock.sendMessage(message.key.remoteJid, payload, { quoted: message });
    }
};
