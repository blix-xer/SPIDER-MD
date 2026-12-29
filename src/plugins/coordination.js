import { randomBytes } from "node:crypto";
import { getChatSetting, setChatSetting, getDocument, setDocument } from "../database/index.js";
import { config } from "../config.js";

const BRIDGE_KEY = "spider-bridge-v1";
const RECEIPT_KEY = "spider-receipts-v1";
const receiptLocks = new Map();
let bridgeQueue = Promise.resolve();

function normalizeJid(value) {
    return String(value || "").trim().toLowerCase().replace(/:\d+@/, "@");
}

function senderJid(message) {
    return normalizeJid(message?.key?.participant || message?.key?.participantAlt || message?.participant || message?.key?.remoteJid);
}

function groupJid(message) {
    const jid = String(message?.key?.remoteJid || "");
    return jid.endsWith("@g.us") ? jid : "";
}

async function requireGroupAdmin(sock, message) {
    const chat = groupJid(message);
    if (!chat) return { ok: false, reason: "This command works in group chats only." };
    try {
        const metadata = await sock.groupMetadata(chat);
        const sender = senderJid(message);
        const participant = (metadata.participants || []).find(item =>
            [item.id, item.jid, item.lid, item.phoneNumber].some(id => id && normalizeJid(id) === sender)
        );
        const admin = participant?.admin === "admin" || participant?.admin === "superadmin" || participant?.isAdmin === true;
        return admin || message?.key?.fromMe === true
            ? { ok: true, chat, subject: String(metadata.subject || chat) }
            : { ok: false, reason: "Only group admins can manage this feature." };
    } catch (error) {
        console.warn("[SPIDER-MD] Group admin verification failed:", error?.message || error);
        return { ok: false, reason: "Could not verify group admin permissions. No changes were made." };
    }
}

async function withBridgeLock(work) {
    const run = bridgeQueue.then(work, work);
    bridgeQueue = run.catch(() => {});
    return run;
}

async function readBridges() {
    const stored = await getDocument(BRIDGE_KEY);
    return stored && Array.isArray(stored.bridges) ? stored : { bridges: [] };
}

async function saveBridges(store) {
    if (!await setDocument(BRIDGE_KEY, store)) throw new Error("Persistent database is unavailable.");
}

export function normalizeBridgeCode(value) {
    return String(value || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
}

async function bridgeCommand(sock, message, args) {
    const permission = await requireGroupAdmin(sock, message);
    if (!permission.ok) return sock.sendMessage(message.key.remoteJid, { text: permission.reason }, { quoted: message });
    const { chat, subject } = permission;
    const action = String(args[0] || "status").toLowerCase();

    try {
        return await withBridgeLock(async () => {
            const store = await readBridges();
            const own = store.bridges.find(item => item.groups?.includes(chat));
            if (action === "create") {
                if (own) return sock.sendMessage(chat, { text: `This group is already linked. Code: ${own.code}\nUse ${config.prefix}bridge status.` }, { quoted: message });
                let code;
                do { code = randomBytes(6).toString("hex").toUpperCase(); }
                while (store.bridges.some(item => item.code === code));
                store.bridges.push({ code, groups: [chat], names: { [chat]: subject }, active: false, createdAt: Date.now(), lastPostAt: 0 });
                await saveBridges(store);
                return sock.sendMessage(chat, { text: `SPIDER Bridge created.\n\nConnection code: ${code}\nA group admin in the other group must run:\n${config.prefix}bridge connect ${code}\n\nOnly admin-posted announcements are relayed. Ordinary group messages are never copied.` }, { quoted: message });
            }
            if (action === "connect") {
                const code = normalizeBridgeCode(args[1]);
                if (!code) return sock.sendMessage(chat, { text: `Usage: ${config.prefix}bridge connect CODE` }, { quoted: message });
                if (own) return sock.sendMessage(chat, { text: "This group is already connected to a bridge. Disconnect it first." }, { quoted: message });
                const bridge = store.bridges.find(item => item.code === code);
                if (!bridge) return sock.sendMessage(chat, { text: "Bridge code not found. Ask the source group admin for a current code." }, { quoted: message });
                if (bridge.active || bridge.groups.length !== 1) return sock.sendMessage(chat, { text: "This bridge code has already been used." }, { quoted: message });
                if (bridge.groups[0] === chat) return sock.sendMessage(chat, { text: "A group cannot connect to its own bridge." }, { quoted: message });
                bridge.groups.push(chat);
                bridge.names[chat] = subject;
                bridge.active = true;
                bridge.connectedAt = Date.now();
                await saveBridges(store);
                return sock.sendMessage(chat, { text: `Connected to SPIDER Bridge ${code}.\nAnnouncements posted by admins in either linked group can now be shared with the other group.` }, { quoted: message });
            }
            if (action === "post") {
                const body = args.slice(1).join(" ").trim();
                if (!body || body.length > 1500) return sock.sendMessage(chat, { text: `Usage: ${config.prefix}bridge post your announcement\nMaximum 1500 characters.` }, { quoted: message });
                if (!own?.active || own.groups.length !== 2) return sock.sendMessage(chat, { text: "This group has no active bridge. Use .bridge create or .bridge connect CODE first." }, { quoted: message });
                const now = Date.now();
                if (now - Number(own.lastPostAt || 0) < 20_000) return sock.sendMessage(chat, { text: "Bridge posting is limited to one announcement every 20 seconds." }, { quoted: message });
                const target = own.groups.find(id => id !== chat);
                const origin = own.names?.[chat] || subject;
                const payload = `[SPIDER BRIDGE ANNOUNCEMENT]\nFrom: ${origin}\n\n${body}\n\n— Shared by SPIDER-MD`;
                await sock.sendMessage(target, { text: payload });
                own.lastPostAt = now;
                await saveBridges(store);
                return sock.sendMessage(chat, { text: "Announcement delivered to the connected group." }, { quoted: message });
            }
            if (action === "disconnect") {
                const code = normalizeBridgeCode(args[1]) || own?.code;
                const bridge = store.bridges.find(item => item.code === code && item.groups?.includes(chat));
                if (!bridge) return sock.sendMessage(chat, { text: `No matching bridge found. Usage: ${config.prefix}bridge disconnect [CODE]` }, { quoted: message });
                store.bridges = store.bridges.filter(item => item.code !== bridge.code);
                await saveBridges(store);
                return sock.sendMessage(chat, { text: `SPIDER Bridge ${bridge.code} disconnected. No further announcements will be relayed.` }, { quoted: message });
            }
            if (action === "status") {
                if (!own) return sock.sendMessage(chat, { text: `No bridge connected.\n${config.prefix}bridge create` }, { quoted: message });
                const partner = own.groups.find(id => id !== chat);
                return sock.sendMessage(chat, { text: `SPIDER Bridge ${own.code}\nStatus: ${own.active ? "ACTIVE" : "WAITING FOR ANOTHER GROUP"}\nConnected groups: ${own.groups.length}/2\nPartner: ${partner ? (own.names?.[partner] || partner) : "Not connected"}\n\n${config.prefix}bridge post message\n${config.prefix}bridge disconnect` }, { quoted: message });
            }
            return sock.sendMessage(chat, { text: `SPIDER Bridge — controlled group announcements\n\n${config.prefix}bridge create\n${config.prefix}bridge connect CODE\n${config.prefix}bridge status\n${config.prefix}bridge post message\n${config.prefix}bridge disconnect\n\nBoth setup actions require a group admin. Only explicit admin posts are shared; regular chat is never relayed. One post per 20 seconds, maximum 1500 characters.` }, { quoted: message });
        });
    } catch (error) {
        console.error("[SPIDER-MD] Bridge command failed:", error?.message || error);
        return sock.sendMessage(chat, { text: "SPIDER Bridge could not complete that action. Check the database connection and try again." }, { quoted: message });
    }
}

function withReceiptLock(chat, work) {
    const previous = receiptLocks.get(chat) || Promise.resolve();
    const next = previous.then(work, work);
    const tracked = next.catch(() => {});
    receiptLocks.set(chat, tracked);
    return next.finally(() => {
        if (receiptLocks.get(chat) === tracked) receiptLocks.delete(chat);
    });
}

async function readReceipts(chat) {
    const stored = await getChatSetting(chat, RECEIPT_KEY);
    return Array.isArray(stored?.items) ? stored.items : [];
}

async function saveReceipts(chat, items) {
    if (!await setChatSetting(chat, RECEIPT_KEY, { items: items.slice(-50) })) {
        throw new Error("Persistent database is unavailable.");
    }
}

function unwrap(content) {
    let value = content || {};
    for (let i = 0; i < 8; i++) {
        const nested = value.ephemeralMessage?.message || value.viewOnceMessage?.message ||
            value.viewOnceMessageV2?.message || value.documentWithCaptionMessage?.message;
        if (!nested) break;
        value = nested;
    }
    return value;
}

export function getReceiptText(content) {
    const value = unwrap(content);
    return String(value.conversation || value.extendedTextMessage?.text ||
        value.imageMessage?.caption || value.videoMessage?.caption ||
        value.documentMessage?.caption || value.audioMessage?.caption || "").trim();
}

function getQuotedMessage(message) {
    const content = unwrap(message?.message);
    const context = content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo || content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo || content.audioMessage?.contextInfo;
    return context?.quotedMessage ? {
        message: context.quotedMessage,
        id: String(context.stanzaId || ""),
        participant: String(context.participant || "")
    } : null;
}

function makeReceiptId() {
    return `R${randomBytes(3).toString("hex").toUpperCase()}`;
}

async function receiptCommand(sock, message, args) {
    const chat = groupJid(message);
    if (!chat) return sock.sendMessage(message.key.remoteJid, { text: "SPIDER Receipt works in group chats only." }, { quoted: message });
    const action = String(args[0] || "help").toLowerCase();
    const id = String(args[1] || "").toUpperCase();

    try {
        return await withReceiptLock(chat, async () => {
            const items = await readReceipts(chat);
            if (action === "start") {
                const permission = await requireGroupAdmin(sock, message);
                if (!permission.ok) return sock.sendMessage(chat, { text: permission.reason }, { quoted: message });
                const quoted = getQuotedMessage(message);
                if (!quoted) return sock.sendMessage(chat, { text: `Reply to the message that needs acknowledgement, then use ${config.prefix}receipt start.` }, { quoted: message });
                const originalText = getReceiptText(quoted.message) || "[Media or attachment]";
                const item = {
                    id: makeReceiptId(),
                    text: originalText.slice(0, 1200),
                    sourceMessageId: quoted.id,
                    sourceSender: quoted.participant || "unknown",
                    createdBy: senderJid(message),
                    createdAt: Date.now(),
                    acknowledgements: [],
                    closed: false
                };
                items.push(item);
                await saveReceipts(chat, items);
                return sock.sendMessage(chat, { text: `SPIDER Receipt opened: ${item.id}\n\n${item.text}\n\nPlease acknowledge with:\n${config.prefix}ack ${item.id}\n\nStatus: 0 acknowledgements.\nAdmins: ${config.prefix}receipt status ${item.id}` }, { quoted: message });
            }
            if (action === "status") {
                const item = id ? items.find(entry => entry.id === id) : [...items].reverse().find(entry => !entry.closed);
                if (!item) return sock.sendMessage(chat, { text: "No matching open receipt was found." }, { quoted: message });
                const acknowledgements = item.acknowledgements || [];
                const lines = acknowledgements.map(entry => `• ${entry.jid.split("@")[0]}${entry.note ? ` — ${entry.note}` : ""}`);
                return sock.sendMessage(chat, { text: `SPIDER Receipt ${item.id} — ${item.closed ? "CLOSED" : "OPEN"}\nAcknowledged: ${acknowledgements.length}\nCreated: ${new Date(item.createdAt).toLocaleString("en-IN", { timeZone: config.timezone || "Asia/Kolkata" })}\n\n${lines.length ? lines.join("\n") : "No acknowledgements yet."}` }, { quoted: message });
            }
            if (action === "remind" || action === "close") {
                const permission = await requireGroupAdmin(sock, message);
                if (!permission.ok) return sock.sendMessage(chat, { text: permission.reason }, { quoted: message });
                const item = items.find(entry => entry.id === id);
                if (!item) return sock.sendMessage(chat, { text: `Receipt not found. Usage: ${config.prefix}receipt ${action} RECEIPT_ID` }, { quoted: message });
                if (action === "close") {
                    item.closed = true;
                    item.closedAt = Date.now();
                    await saveReceipts(chat, items);
                    return sock.sendMessage(chat, { text: `Receipt ${item.id} is now closed. Final acknowledgements: ${(item.acknowledgements || []).length}.` }, { quoted: message });
                }
                if (item.closed) return sock.sendMessage(chat, { text: "This receipt is already closed." }, { quoted: message });
                const acknowledged = new Set((item.acknowledgements || []).map(entry => entry.jid));
                const metadata = await sock.groupMetadata(chat);
                const pending = (metadata.participants || []).map(participant =>
                    [participant.id, participant.jid, participant.lid, participant.phoneNumber].find(Boolean)
                ).map(normalizeJid).filter(jid => jid && !acknowledged.has(jid)).slice(0, 20);
                if (!pending.length) return sock.sendMessage(chat, { text: "Everyone in the group has acknowledged this receipt." }, { quoted: message });
                return sock.sendMessage(chat, { text: `Reminder: ${pending.length} member(s) have not acknowledged receipt ${item.id}.\nUse ${config.prefix}ack ${item.id}.`, mentions: pending }, { quoted: message });
            }
            return sock.sendMessage(chat, { text: `SPIDER Receipt — explicit group acknowledgements\n\nReply to a message and use ${config.prefix}receipt start\n${config.prefix}ack RECEIPT_ID\n${config.prefix}receipt status [RECEIPT_ID]\n${config.prefix}receipt remind RECEIPT_ID\n${config.prefix}receipt close RECEIPT_ID\n\nMembers can acknowledge. Group admins can open, remind, and close receipts. Records are stored per group.` }, { quoted: message });
        });
    } catch (error) {
        console.error("[SPIDER-MD] Receipt command failed:", error?.message || error);
        return sock.sendMessage(chat, { text: "SPIDER Receipt could not complete that action. Check the database connection and try again." }, { quoted: message });
    }
}

async function acknowledgeCommand(sock, message, args) {
    const chat = groupJid(message);
    if (!chat) return sock.sendMessage(message.key.remoteJid, { text: "Acknowledgements are available in group chats only." }, { quoted: message });
    const id = String(args[0] || "").toUpperCase();
    const note = args.slice(1).join(" ").trim().slice(0, 100);
    if (!id) return sock.sendMessage(chat, { text: `Usage: ${config.prefix}ack RECEIPT_ID [short note]` }, { quoted: message });
    try {
        return await withReceiptLock(chat, async () => {
            const items = await readReceipts(chat);
            const item = items.find(entry => entry.id === id);
            if (!item) return sock.sendMessage(chat, { text: "Receipt not found in this group." }, { quoted: message });
            if (item.closed) return sock.sendMessage(chat, { text: "This receipt is closed; new acknowledgements are no longer accepted." }, { quoted: message });
            const jid = senderJid(message);
            if ((item.acknowledgements || []).some(entry => entry.jid === jid)) {
                return sock.sendMessage(chat, { text: `Your acknowledgement for ${id} is already recorded.` }, { quoted: message });
            }
            item.acknowledgements ||= [];
            item.acknowledgements.push({ jid, note, at: Date.now() });
            await saveReceipts(chat, items);
            return sock.sendMessage(chat, { text: `Acknowledgement recorded for ${id}. Total: ${item.acknowledgements.length}.` }, { quoted: message });
        });
    } catch (error) {
        console.error("[SPIDER-MD] Acknowledgement failed:", error?.message || error);
        return sock.sendMessage(chat, { text: "Could not record your acknowledgement. Please try again." }, { quoted: message });
    }
}

export const bridgePlugin = {
    name: "bridge",
    category: "GROUP",
    description: "Connect two groups for admin-approved announcements only.",
    execute: bridgeCommand
};

export const receiptPlugin = {
    name: "receipt",
    category: "GROUP",
    description: "Create and manage explicit group message acknowledgements.",
    execute: receiptCommand
};

export const acknowledgePlugin = {
    name: "ack",
    category: "GROUP",
    description: "Acknowledge an open SPIDER Receipt.",
    execute: acknowledgeCommand
};
