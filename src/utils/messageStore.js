import { reviveBuffers } from "./viewOnce.js";

export const memoryCache = new Map();

const MAX_MEMORY_CACHE = 3000;

export function storeIncomingMessage(message) {
    const key = message?.key;
    const id = key?.id;
    const jid = key?.remoteJid;

    if (!id || !jid || !message.message) return null;
    if (jid === "status@broadcast") return null;

    const entry = {
        key: reviveBuffers(key),
        message: reviveBuffers(message.message),
        sender:
            key.participantAlt ||
            key.participant ||
            jid,
        pushName: message.pushName || "",
        jid,
        messageTimestamp: message.messageTimestamp,
        timestamp: Date.now()
    };

    memoryCache.delete(id);
    memoryCache.set(id, entry);

    while (memoryCache.size > MAX_MEMORY_CACHE) {
        memoryCache.delete(
            memoryCache.keys().next().value
        );
    }

    return entry;
}

export function getStoredMessage(id) {
    return id ? memoryCache.get(id) || null : null;
}

export function getMemoryCachedMessage(id) {
    return getStoredMessage(id);
}

export function getRecentChatMessages(chatJid, limit = 10) {
    if (!chatJid) return [];

    const cap = Math.max(
        1,
        Math.min(50, Number(limit) || 10)
    );

    return [...memoryCache.values()]
        .filter(entry => entry.jid === chatJid)
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, cap)
        .reverse();
}

export function recoverViewOnceFromStore(id) {
    return getStoredMessage(id);
}
