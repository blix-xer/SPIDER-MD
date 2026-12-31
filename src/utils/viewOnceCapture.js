import { downloadMediaMessage } from "@whiskeysockets/baileys";
import {
    VV_WRAPPERS,
    extractViewOnce,
    hasViewOnceContent
} from "./viewOnce.js";
import { rememberViewOnce } from "./viewOnceCache.js";

const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;

const CACHEABLE_TYPES = {
    imageMessage: "image",
    videoMessage: "video",
    audioMessage: "audio",
    documentMessage: "document"
};

export function isViewOnceMessage(content) {
    if (!content || typeof content !== "object") return false;

    return VV_WRAPPERS.some(key => content[key]?.message);
}

export async function captureViewOnce(sock, message) {
    const jid = message?.key?.remoteJid;
    const id = message?.key?.id;

    if (!jid || !id || !isViewOnceMessage(message?.message)) return false;

    const extracted = extractViewOnce(message.message);
    if (!extracted || extracted.isText) return false;
    if (!hasViewOnceContent(extracted)) return false;

    const kind = CACHEABLE_TYPES[extracted.type];
    if (!kind) return false;

    const node = extracted.message[extracted.type];

    if (Number(node?.fileLength || 0) > MAX_DOWNLOAD_BYTES) return false;

    const buffer = await downloadMediaMessage(
        message,
        "buffer",
        {},
        { reuploadRequest: sock.updateMediaMessage }
    );

    if (!Buffer.isBuffer(buffer) || !buffer.length) return false;
    if (buffer.length > MAX_DOWNLOAD_BYTES) return false;

    rememberViewOnce(jid, {
        id,
        kind,
        buffer,
        mimetype: node?.mimetype || "application/octet-stream",
        caption: node?.caption || "",
        fileName: node?.fileName || `viewonce.${kind}`,
        sender: message.key.participant || jid,
        gifPlayback: node?.gifPlayback === true
    });

    return true;
}
