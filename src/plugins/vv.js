import { extractViewOnce, hasViewOnceContent } from "../utils/viewOnce.js";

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
        message: context.quotedMessage
    };
}

const MEDIA_LABELS = {
    imageMessage: "image",
    videoMessage: "video",
    audioMessage: "audio",
    documentMessage: "document"
};

export const vv = {
    name: "vv",
    category: "WHATSAPP",
    description: "Identify a replied View Once photo, video, audio, or document",

    async execute(sock, message) {
        const jid = message.key.remoteJid;
        const quoted = getQuoted(message);
        const extracted = extractViewOnce(quoted?.message);

        if (!quoted || !extracted || !hasViewOnceContent(extracted)) {
            return sock.sendMessage(jid, {
                text: "I couldn't identify a supported View Once message. Reply directly to a View Once image, video, audio, or document."
            }, { quoted: message });
        }

        const label = MEDIA_LABELS[extracted.type];
        if (!label) {
            return sock.sendMessage(jid, {
                text: "A View Once message was detected, but its content type isn't supported."
            }, { quoted: message });
        }

        return sock.sendMessage(jid, {
            text: `View Once ${label} detected. The original media remains protected.`
        }, { quoted: message });
    }
};
