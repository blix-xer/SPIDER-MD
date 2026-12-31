import { downloadMediaMessage } from "@whiskeysockets/baileys";
import {
    extractViewOnce,
    hasViewOnceContent
} from "../utils/viewOnce.js";
import {
    getLatestViewOnce,
    forgetViewOnce
} from "../utils/viewOnceCache.js";

const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;

function findQuotedContext(content) {
    const pending = [content];
    const seen = new Set();

    while (pending.length) {
        const current = pending.shift();
        if (!current || typeof current !== "object" || seen.has(current)) continue;
        seen.add(current);

        const contexts = [current.contextInfo, current.messageContextInfo];
        for (const context of contexts) {
            if (context?.quotedMessage && context?.stanzaId) return context;
        }

        for (const [key, value] of Object.entries(current)) {
            if (key === "contextInfo" || key === "quotedMessage") continue;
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

    return {
        id: context.stanzaId,
        message: context.quotedMessage,
        participant: context.participant || context.participantAlt || null
    };
}

const MEDIA_LABELS = {
    imageMessage: "image",
    videoMessage: "video",
    audioMessage: "audio",
    documentMessage: "document"
};

function reply(sock, message, text) {
    return sock.sendMessage(
        message.key.remoteJid,
        { text },
        { quoted: message }
    );
}

async function downloadFromQuoted(sock, jid, quoted) {
    const extracted = extractViewOnce(quoted.message);

    if (!extracted || !hasViewOnceContent(extracted)) return null;

    const kind = MEDIA_LABELS[extracted.type];
    if (!kind) return null;

    const key = {
        remoteJid: jid,
        id: quoted.id,
        fromMe: false
    };

    if (quoted.participant) key.participant = quoted.participant;

    const buffer = await downloadMediaMessage(
        { key, message: extracted.message },
        "buffer",
        {},
        { reuploadRequest: sock.updateMediaMessage }
    );

    if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
    if (buffer.length > MAX_DOWNLOAD_BYTES) return null;

    const node = extracted.message[extracted.type];

    return {
        id: quoted.id,
        kind,
        buffer,
        mimetype: node?.mimetype || "application/octet-stream",
        caption: node?.caption || "",
        fileName: node?.fileName || `viewonce.${kind}`,
        sender: quoted.participant || jid,
        gifPlayback: node?.gifPlayback === true
    };
}

export const vv = {
    name: "vv",
    category: "WHATSAPP",
    description: "Reveal a replied View Once photo, video, audio, or document",

    async execute(sock, message) {
        const jid = message.key.remoteJid;
        const quoted = getQuoted(message);

        let entry = null;

        if (quoted) {
            entry = getLatestViewOnce(jid, quoted.id);

            if (!entry) {
                const extracted = extractViewOnce(quoted.message);

                if (extracted?.isText && extracted.text) {
                    return reply(sock, message, extracted.text);
                }

                if (!extracted || !hasViewOnceContent(extracted)) {
                    return reply(
                        sock,
                        message,
                        "That reply isn't a View Once message. Reply directly to a View Once image, video, audio, or document."
                    );
                }

                if (!MEDIA_LABELS[extracted.type]) {
                    return reply(
                        sock,
                        message,
                        "A View Once message was detected, but its content type isn't supported."
                    );
                }

                try {
                    entry = await downloadFromQuoted(sock, jid, quoted);
                } catch (error) {
                    console.error(
                        "[SPIDER-MD] VV download error:",
                        error?.message || error
                    );
                }

                if (!entry) {
                    return reply(
                        sock,
                        message,
                        "The View Once media could not be downloaded. It may have expired."
                    );
                }
            }
        } else {
            entry = getLatestViewOnce(jid);
        }

        if (!entry) {
            return reply(
                sock,
                message,
                "*No View Once media found.*\nReply to a View Once message with _.vv*"
            );
        }

        const payload = { mimetype: entry.mimetype };

        if (entry.caption && entry.kind !== "audio") payload.caption = entry.caption;

        if (entry.kind === "image") {
            payload.image = entry.buffer;
        } else if (entry.kind === "video") {
            payload.video = entry.buffer;
            if (entry.gifPlayback) payload.gifPlayback = true;
        } else if (entry.kind === "audio") {
            payload.audio = entry.buffer;
            payload.ptt = false;
        } else {
            payload.document = entry.buffer;
            payload.fileName = entry.fileName;
        }

        try {
            await sock.sendMessage(jid, payload, { quoted: message });
        } catch (error) {
            console.error("[SPIDER-MD] VV send error:", error?.message || error);

            return reply(sock, message, "Failed to resend the View Once media.");
        }

        forgetViewOnce(jid, entry.id);
    }
};
