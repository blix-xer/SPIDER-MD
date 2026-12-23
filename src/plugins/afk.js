import path from "node:path";
import { readRuntimeJson, writeRuntimeJson } from "../utils/runtimeStore.js";

const DATA_FILE = path.join(process.cwd(), "data", "social-tools.json");
const DEFAULT_AFK = { enabled: false, reason: "", since: 0, lastReplyAt: {} };

function unwrap(message) {
    let content = message?.message || {};
    for (let i = 0; i < 10; i++) {
        const wrapped = content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;
        if (!wrapped) break;
        content = wrapped;
    }
    return content;
}

function getText(message) {
    const content = unwrap(message);
    return String(content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption || "").trim();
}

function getContextInfo(message) {
    const content = unwrap(message);
    return content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo || {};
}

function canonicalJid(value) {
    return String(value || "").replace(/:\d+@/, "@").toLowerCase();
}

function formatDuration(milliseconds) {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const parts = [];
    if (days) parts.push(days + "d");
    if (hours) parts.push(hours + "h");
    if (minutes || !parts.length) parts.push(minutes + "m");
    return parts.join(" ");
}

async function readAfk() {
    const saved = await readRuntimeJson("afk", DATA_FILE, DEFAULT_AFK);
    return {
        enabled: saved?.enabled === true,
        reason: String(saved?.reason || ""),
        since: Number(saved?.since || 0),
        lastReplyAt: saved?.lastReplyAt && typeof saved.lastReplyAt === "object"
            ? saved.lastReplyAt : {}
    };
}

async function writeAfk(data) {
    await writeRuntimeJson("afk", DATA_FILE, data);
}

async function reply(sock, message, text) {
    return sock.sendMessage(message.key.remoteJid, { text }, { quoted: message });
}

export const afkPlugin = {
    name: "afk",
    aliases: [],
    category: "OWNER",
    ownerOnly: true,
    description: "Set an away status and automatically reply to incoming chats.",
    async execute(sock, message, args) {
        const input = args.join(" ").trim();
        const action = input.toLowerCase();
        const saved = await readAfk();

        if (action === "get" || action === "status") {
            if (!saved.enabled) return reply(sock, message, "_AFK mode is currently OFF._");
            const elapsed = saved.since ? formatDuration(Date.now() - saved.since) : "unknown";
            return reply(sock, message,
                "*AFK mode is ON*\n*Reason:* " + (saved.reason || "Unavailable") +
                "\n*Away for:* " + elapsed);
        }

        if (action === "off" || action === "disable") {
            if (!saved.enabled) return reply(sock, message, "_AFK mode is already OFF._");
            await writeAfk({ ...DEFAULT_AFK });
            return reply(sock, message, "_AFK mode is now OFF._");
        }

        saved.enabled = true;
        saved.reason = input && action !== "on" ? input.slice(0, 300) : (saved.reason || "Unavailable");
        saved.since = Date.now();
        saved.lastReplyAt = {};
        await writeAfk(saved);
        return reply(sock, message,
            "*AFK mode enabled.*\n*Reason:* " + saved.reason +
            "\n\nUse *.afk off* when you're back.");
    }
};

function isBotMentioned(sock, message) {
    const context = getContextInfo(message);
    const botJids = [sock?.user?.id, sock?.user?.lid, sock?.user?.phoneNumber]
        .filter(Boolean).map(canonicalJid);
    return (Array.isArray(context.mentionedJid) ? context.mentionedJid : [])
        .some(jid => botJids.includes(canonicalJid(jid)));
}

function isReplyToBot(sock, message) {
    const quotedSender = canonicalJid(getContextInfo(message).participant || "");
    const botJids = [sock?.user?.id, sock?.user?.lid, sock?.user?.phoneNumber]
        .filter(Boolean).map(canonicalJid);
    return Boolean(quotedSender && botJids.includes(quotedSender));
}

export async function handleAfkAuto(sock, message) {
    try {
        const jid = message?.key?.remoteJid || "";
        if (!jid || !message?.message || message.key.fromMe === true ||
            jid === "status@broadcast" || jid.endsWith("@broadcast")) return;

        const saved = await readAfk();
        if (!saved.enabled) return;

        const isGroup = jid.endsWith("@g.us");
        const shouldReply = isGroup
            ? (isBotMentioned(sock, message) || isReplyToBot(sock, message))
            : true;
        if (!shouldReply) return;

        // One automatic reply per chat every two minutes.
        const now = Date.now();
        if (now - Number(saved.lastReplyAt[jid] || 0) < 120000) return;
        saved.lastReplyAt[jid] = now;
        saved.lastReplyAt = Object.fromEntries(
            Object.entries(saved.lastReplyAt)
                .sort((a, b) => Number(b[1]) - Number(a[1]))
                .slice(0, 100)
        );
        await writeAfk(saved);

        const elapsed = saved.since ? formatDuration(now - saved.since) : "a while";
        await sock.sendMessage(jid, {
            text: "*I'm currently away.*\n" +
                (saved.reason ? "*Reason:* " + saved.reason + "\n" : "") +
                "*Away for:* " + elapsed
        }, { quoted: message });
    } catch (error) {
        console.error("[SPIDER-MD] AFK auto-reply failed:", error);
    }
}
