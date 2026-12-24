import { config } from "../config.js";

const COOLDOWN_MS = 5000;
const MAX_TRACKED_SENDERS = 2000;
const lastReactionAt = new Map();

export async function handleAutoReaction(sock, message, eventType) {
    if (!config.autoReaction || eventType !== "notify") return false;

    const key = message?.key;
    const jid = key?.remoteJid;

    if (
        !jid ||
        key.fromMe === true ||
        jid === "status@broadcast" ||
        jid.endsWith("@newsletter") ||
        (!jid.endsWith("@g.us") && !jid.endsWith("@s.whatsapp.net"))
    ) {
        return false;
    }

    const sender = key.participantAlt || key.participant || jid;
    const trackingKey = `${jid}:${sender}`;
    const now = Date.now();
    const previous = lastReactionAt.get(trackingKey) || 0;

    if (now - previous < COOLDOWN_MS) return false;

    const emojis = config.autoReactionEmojis;
    if (!emojis.length) return false;

    const emoji = emojis[Math.floor(Math.random() * emojis.length)];
    lastReactionAt.set(trackingKey, now);

    if (lastReactionAt.size > MAX_TRACKED_SENDERS) {
        const oldestKey = lastReactionAt.keys().next().value;
        if (oldestKey) lastReactionAt.delete(oldestKey);
    }

    try {
        await sock.sendMessage(jid, {
            react: {
                text: emoji,
                key
            }
        });
        return true;
    } catch (error) {
        if (lastReactionAt.get(trackingKey) === now) {
            lastReactionAt.delete(trackingKey);
        }
        throw error;
    }
}
