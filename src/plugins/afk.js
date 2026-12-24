const AFK_COOLDOWN_MS = 15 * 60 * 1000;

const state = {
    active: false,
    reason: "",
    since: 0,
    lastReplies: new Map()
};

function normalizeJid(value) {
    const jid = String(value || "").trim().toLowerCase();
    if (!jid) return "";
    if (!jid.includes("@")) return jid.replace(/\D/g, "");
    const [user, server] = jid.split("@");
    return `${user.split(":")[0]}@${server}`;
}

function unwrapContent(message) {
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
    return content || {};
}

function getContexts(message) {
    const content = unwrapContent(message);
    return [
        content.extendedTextMessage?.contextInfo,
        content.imageMessage?.contextInfo,
        content.videoMessage?.contextInfo,
        content.documentMessage?.contextInfo,
        content.audioMessage?.contextInfo,
        content.buttonsResponseMessage?.contextInfo,
        content.listResponseMessage?.contextInfo
    ].filter(Boolean);
}

export function isAfkCommand(text, prefix = ".") {
    const value = String(text || "").trim();
    const escaped = String(prefix).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${escaped}(?:afk|back|unafk)(?:\\s|$)`, "i").test(value);
}

export function isBotMentioned(message, sock) {
    const botIds = new Set(
        [sock?.user?.id, sock?.user?.lid]
            .filter(Boolean)
            .map(normalizeJid)
    );

    for (const context of getContexts(message)) {
        for (const mentioned of context.mentionedJid || []) {
            if (botIds.has(normalizeJid(mentioned))) return true;
        }

        const participant = normalizeJid(context.participant);
        if (context.stanzaId && botIds.has(participant)) return true;
    }

    return false;
}

export function formatAfkReply(reason, since, now = Date.now()) {
    const start = Number(since);
    const elapsed = Math.max(0, now - (Number.isFinite(start) && start > 0 ? start : now));
    const minutes = Math.floor(elapsed / 60000);
    const duration = minutes < 1
        ? "less than a minute"
        : minutes < 60
            ? `${minutes} minute${minutes === 1 ? "" : "s"}`
            : `${Math.floor(minutes / 60)} hour${Math.floor(minutes / 60) === 1 ? "" : "s"} ${minutes % 60} minute${minutes % 60 === 1 ? "" : "s"}`;

    return `I'm currently away.${reason ? `\\n*Reason:* ${reason}` : ""}\\n*Away for:* ${duration}`;
}

async function sendReply(sock, message, text) {
    return sock.sendMessage(
        message.key.remoteJid,
        { text },
        { quoted: message }
    );
}

export async function handleAfkMessage(sock, message, options = {}) {
    const text = String(options.text || "");
    const prefix = options.prefix || ".";

    if (options.ownerMessage && message?.key?.fromMe === true) {
        if (!state.active || isAfkCommand(text, prefix)) return false;

        state.active = false;
        state.reason = "";
        state.since = 0;
        state.lastReplies.clear();
        await sendReply(sock, message, "_Welcome back! AFK mode is now off._");
        return true;
    }

    if (
        !state.active ||
        options.eventType !== "notify" ||
        message?.key?.fromMe === true ||
        isAfkCommand(text, prefix)
    ) {
        return false;
    }

    const chat = String(message?.key?.remoteJid || "");
    const isGroup = chat.endsWith("@g.us");
    const isPrivate = chat.endsWith("@s.whatsapp.net") ||
        chat.endsWith("@c.us") || chat.endsWith("@lid");

    if (!isGroup && !isPrivate) return false;
    if (isGroup && !isBotMentioned(message, sock)) return false;

    const now = Date.now();
    const lastReply = state.lastReplies.get(chat) || 0;
    if (now - lastReply < AFK_COOLDOWN_MS) return false;

    state.lastReplies.set(chat, now);
    if (state.lastReplies.size > 200) {
        for (const [jid, timestamp] of state.lastReplies) {
            if (now - timestamp > 24 * 60 * 60 * 1000) {
                state.lastReplies.delete(jid);
            }
        }
        while (state.lastReplies.size > 200) {
            state.lastReplies.delete(state.lastReplies.keys().next().value);
        }
    }

    await sendReply(sock, message, formatAfkReply(state.reason, state.since, now));
    return true;
}

export const afkPlugins = [
    {
        name: "afk",
        category: "OWNER",
        ownerOnly: true,
        description: "Enable AFK auto-replies with an optional reason.",
        async execute(sock, message, args) {
            if (state.active) {
                return sendReply(sock, message, "_AFK mode is already enabled. Use .back to turn it off._");
            }

            state.active = true;
            state.reason = args.join(" ").trim().slice(0, 300);
            state.since = Date.now();
            state.lastReplies.clear();

            return sendReply(
                sock,
                message,
                state.reason
                    ? `_AFK mode enabled._\\n*Reason:* ${state.reason}`
                    : "_AFK mode enabled._"
            );
        }
    },
    {
        name: "back",
        aliases: ["unafk"],
        category: "OWNER",
        ownerOnly: true,
        description: "Disable AFK mode and stop automatic replies.",
        async execute(sock, message) {
            if (!state.active) {
                return sendReply(sock, message, "_AFK mode is already off._");
            }

            state.active = false;
            state.reason = "";
            state.since = 0;
            state.lastReplies.clear();
            return sendReply(sock, message, "_AFK mode disabled. Welcome back!_");
        }
    }
];
