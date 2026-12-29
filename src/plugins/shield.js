import { getChatSetting, setChatSetting } from "../database/index.js";
import { config } from "../config.js";

const KEY = "spider-shield-v1";
const recentMessages = new Map();
const WINDOW_MS = 20_000;
const MAX_TRACKED = 500;

export function normalizeShieldText(value) {
    return String(value || "").toLocaleLowerCase().replace(/https?:\/\/\S+/gi, "<url>").replace(/\s+/g, " ").trim();
}

export function countMentions(message) {
    const content = unwrap(message);
    const context = content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo || {};
    return Array.isArray(context.mentionedJid) ? context.mentionedJid.length : 0;
}

export function detectShieldViolation({ text, mentions = 0, options = {}, duplicateCount = 0 }) {
    if (options.links && /(?:https?:\/\/|www\.)\S+/i.test(text)) return "link";
    if (options.mentionSpam && mentions >= 6) return "mention-spam";
    if (options.duplicates && duplicateCount >= 3) return "duplicate";
    return null;
}

function unwrap(message) {
    let content = message?.message || {};
    for (let i = 0; i < 8; i++) {
        const next = content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.documentWithCaptionMessage?.message;
        if (!next) break;
        content = next;
    }
    return content;
}

export function getShieldText(message) {
    const content = unwrap(message);
    return String(content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption || "").trim();
}

function isAdmin(participant) {
    return participant?.admin === "admin" ||
        participant?.admin === "superadmin" ||
        participant?.isAdmin === true;
}

function sameJid(a, b) {
    const normalize = value => String(value || "").toLowerCase().replace(/:\d+@/, "@");
    return normalize(a) === normalize(b);
}

async function groupRoles(sock, message) {
    const metadata = await sock.groupMetadata(message.key.remoteJid);
    const senderIds = message.key.fromMe
        ? [sock.user?.id, sock.user?.lid, sock.user?.phoneNumber]
        : [message.key.participant, message.key.participantAlt, message.participant];
    const botIds = [sock.user?.id, sock.user?.lid, sock.user?.phoneNumber];
    const senderParticipant = (metadata.participants || []).find(p =>
        [p.id, p.jid, p.lid, p.phoneNumber].some(jid => senderIds.some(id => id && sameJid(jid, id)))
    );
    const botParticipant = (metadata.participants || []).find(p =>
        [p.id, p.jid, p.lid, p.phoneNumber].some(jid => botIds.some(id => id && sameJid(jid, id)))
    );
    return { senderAdmin: isAdmin(senderParticipant), botAdmin: isAdmin(botParticipant) };
}

async function getSettings(chat) {
    const stored = await getChatSetting(chat, KEY);
    return {
        enabled: stored?.enabled === true,
        options: {
            links: stored?.options?.links === true,
            duplicates: stored?.options?.duplicates !== false,
            mentionSpam: stored?.options?.mentionSpam !== false
        },
        audit: Array.isArray(stored?.audit) ? stored.audit.slice(-50) : []
    };
}

async function saveSettings(chat, settings) {
    const saved = await setChatSetting(chat, KEY, settings);
    if (!saved) throw new Error("Persistent database is unavailable.");
}

async function shieldCommand(sock, message, args) {
    const chat = String(message?.key?.remoteJid || "");
    if (!chat.endsWith("@g.us")) {
        return sock.sendMessage(chat, { text: "SPIDER Shield works in group chats only." }, { quoted: message });
    }

    let roles;
    try { roles = await groupRoles(sock, message); }
    catch (error) {
        console.error("[SPIDER-MD] Shield permission check failed:", error?.message || error);
        return sock.sendMessage(chat, { text: "Unable to verify group permissions. No settings were changed." }, { quoted: message });
    }
    if (!roles.senderAdmin && !message.key.fromMe) {
        return sock.sendMessage(chat, { text: "Only group admins can configure SPIDER Shield." }, { quoted: message });
    }

    const settings = await getSettings(chat);
    const action = String(args[0] || "status").toLowerCase();
    const option = String(args[1] || "").toLowerCase();
    const value = String(args[2] || "").toLowerCase();

    if (action === "on" || action === "enable") {
        settings.enabled = true;
        settings.options ||= {};
        settings.options.duplicates = true;
        settings.options.mentionSpam = true;
        settings.options.links = false;
        await saveSettings(chat, settings);
        return sock.sendMessage(chat, { text: "SPIDER Shield is ON. Duplicate-message and mention-spam protection are enabled. Link blocking remains OFF until an admin enables it." }, { quoted: message });
    }
    if (action === "off" || action === "disable") {
        settings.enabled = false;
        await saveSettings(chat, settings);
        return sock.sendMessage(chat, { text: "SPIDER Shield is OFF. No messages will be automatically moderated." }, { quoted: message });
    }
    if (action === "log" || action === "stats") {
        const entries = settings.audit.slice(-10).reverse();
        if (!entries.length) return sock.sendMessage(chat, { text: "SPIDER Shield has no moderation events recorded yet." }, { quoted: message });
        const lines = entries.map(entry => {
            const when = new Date(entry.at).toLocaleString("en-IN", { timeZone: config.timezone || "Asia/Kolkata" });
            return `${when} | ${entry.violation} | ${entry.sender || "unknown"}`;
        });
        return sock.sendMessage(chat, { text: `SPIDER Shield audit log (latest ${entries.length})\\n\\n${lines.join("\\n")}` }, { quoted: message });
    }
    if (action === "config") {
        const aliases = { link: "links", links: "links", duplicate: "duplicates", duplicates: "duplicates", mentions: "mentionSpam", mention: "mentionSpam" };
        const key = aliases[option];
        if (!key || !["on", "off"].includes(value)) {
            return sock.sendMessage(chat, { text: `Usage: ${config.prefix}shield config links on|off\nOptions: links, duplicates, mentions` }, { quoted: message });
        }
        settings.options ||= {};
        settings.options[key] = value === "on";
        await saveSettings(chat, settings);
        return sock.sendMessage(chat, { text: `Shield ${option} protection: ${value.toUpperCase()}.` }, { quoted: message });
    }
    const o = settings.options || {};
    return sock.sendMessage(chat, {
        text: `SPIDER Shield — ${settings.enabled ? "ON" : "OFF"}\nLinks: ${o.links ? "ON" : "OFF"}\nDuplicates: ${o.duplicates ? "ON" : "OFF"}\nMention spam: ${o.mentionSpam ? "ON" : "OFF"}\n\n${config.prefix}shield on\n${config.prefix}shield off\n${config.prefix}shield config links on|off\n${config.prefix}shield config duplicates on|off\n${config.prefix}shield config mentions on|off\n${config.prefix}shield log`
    }, { quoted: message });
}

export async function handleShieldMessage(sock, message) {
    const chat = String(message?.key?.remoteJid || "");
    if (!chat.endsWith("@g.us") || message?.key?.fromMe) return false;
    const text = getShieldText(message);
    if (!text || text.startsWith(config.prefix || ".")) return false;

    let settings;
    try { settings = await getSettings(chat); }
    catch (error) {
        console.error("[SPIDER-MD] Shield settings read failed:", error?.message || error);
        return false;
    }
    if (!settings.enabled) return false;

    let roles;
    try { roles = await groupRoles(sock, message); }
    catch (error) {
        console.warn("[SPIDER-MD] Shield could not verify admin exemptions:", error?.message || error);
        return false;
    }
    if (roles.senderAdmin || !roles.botAdmin) return false;

    const normalized = normalizeShieldText(text);
    const sender = String(message.key.participant || message.key.participantAlt || message.participant || "");
    const now = Date.now();
    const key = `${chat}:${sender}:${normalized}`;
    const entries = (recentMessages.get(key) || []).filter(time => now - time <= WINDOW_MS);
    entries.push(now);
    recentMessages.set(key, entries);
    if (recentMessages.size > MAX_TRACKED) {
        for (const [entryKey, times] of recentMessages) {
            if (!times.length || now - times[times.length - 1] > WINDOW_MS) recentMessages.delete(entryKey);
            if (recentMessages.size <= MAX_TRACKED) break;
        }
    }

    const violation = detectShieldViolation({
        text,
        mentions: countMentions(message),
        options: settings.options || {},
        duplicateCount: entries.length
    });
    if (!violation) return false;

    settings.audit.push({
        at: now,
        violation,
        sender: sender.split("@")[0],
        messageId: String(message.key.id || "")
    });
    settings.audit = settings.audit.slice(-50);
    try { await saveSettings(chat, settings); }
    catch (error) { console.warn("[SPIDER-MD] Shield audit write failed:", error?.message || error); }

    try {
        await sock.sendMessage(chat, { delete: message.key });
        const labels = {
            link: "Links are not allowed by this group's SPIDER Shield settings.",
            "mention-spam": "Mass mentions are blocked by SPIDER Shield.",
            duplicate: "Repeated messages are blocked by SPIDER Shield."
        };
        await sock.sendMessage(chat, { text: labels[violation] || "Message removed by SPIDER Shield." });
        console.log("[SPIDER-MD] Shield moderated a message:", { violation, chat });
        return true;
    } catch (error) {
        console.error("[SPIDER-MD] Shield moderation failed:", error?.message || error);
        return false;
    }
}

export const shieldPlugin = {
    name: "shield",
    category: "GROUP",
    chatAdminOnly: true,
    description: "Configure group anti-spam and link protection.",
    execute: shieldCommand
};
