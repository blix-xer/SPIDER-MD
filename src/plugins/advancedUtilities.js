import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { isOwnerMessage } from "../utils/identity.js";
import { getDocument, setDocument } from "../database/index.js";

const DATA_DIR = path.join(process.cwd(), "data");
const SCHEDULE_FILE = path.join(DATA_DIR, "scheduled-messages.json");
const FILTER_FILE = path.join(DATA_DIR, "message-filters.json");
const MAX_SCHEDULES = 100;
const MAX_FILTERS = 100;

async function readStore(file, fallback) {
    const key = path.basename(file);

    try {
        const stored = await getDocument(key);
        if (stored && typeof stored === "object" && !Array.isArray(stored)) {
            return stored;
        }
    } catch (error) {
        console.error("[SPIDER-MD] Automation database read failed:", error.message);
    }

    try {
        const value = JSON.parse(await fs.readFile(file, "utf8"));
        const valid = value && typeof value === "object" && !Array.isArray(value)
            ? value
            : fallback;

        // Import existing JSON data on first use; keep the original file as a backup.
        if (valid !== fallback) {
            try {
                await setDocument(key, valid);
            } catch (error) {
                console.error("[SPIDER-MD] Automation database import failed:", error.message);
            }
        }

        return valid;
    } catch (error) {
        if (error.code === "ENOENT") return fallback;
        console.error("[SPIDER-MD] Automation store read failed:", error.message);
        return fallback;
    }
}

async function writeStore(file, value) {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const temporary = `${file}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(temporary, file);

    // Keep JSON backups for compatibility while the database becomes the primary store.
    await setDocument(path.basename(file), value);
}

export function parseScheduleInput(input, now = Date.now()) {
    const match = String(input || "").match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?:\s*\|\s*|\s+)([\s\S]+)$/);
    if (!match) return null;
    const dueAt = Date.parse(match[1]);
    const message = match[2].trim();
    if (!Number.isFinite(dueAt) || dueAt <= now || !message || message.length > 4000) return null;
    return { dueAt, message };
}

export function matchFilter(pattern, text, regex = false) {
    if (!pattern || !text) return false;
    if (!regex) return String(text).toLocaleLowerCase().includes(String(pattern).toLocaleLowerCase());
    try {
        return new RegExp(pattern, "i").test(text);
    } catch {
        return false;
    }
}

function unwrap(content) {
    let current = content || {};
    for (let i = 0; i < 8; i++) {
        const next = current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.documentWithCaptionMessage?.message;
        if (!next) break;
        current = next;
    }
    return current;
}

function messageText(message) {
    const content = unwrap(message?.message);
    return String(
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption ||
        ""
    ).trim();
}

async function reply(sock, message, text) {
    return sock.sendMessage(message.key.remoteJid, { text }, { quoted: message });
}

function owner(sock, message) {
    return isOwnerMessage(sock, message, config.ownerNumber);
}

async function scheduleCommand(sock, message, args) {
    if (!owner(sock, message)) return reply(sock, message, "Owner only.");
    const parsed = parseScheduleInput(args.join(" "));
    if (!parsed) {
        return reply(sock, message,
            `Usage: ${config.prefix}schedule YYYY-MM-DDTHH:MM | message\nExample: ${config.prefix}schedule 2026-12-25T10:30 | Good morning!`);
    }
    const store = await readStore(SCHEDULE_FILE, { items: [] });
    if (!Array.isArray(store.items)) store.items = [];
    if (store.items.length >= MAX_SCHEDULES) {
        return reply(sock, message, `Schedule limit reached (${MAX_SCHEDULES}).`);
    }
    const id = `S${Date.now().toString(36)}`;
    store.items.push({
        id,
        chat: message.key.remoteJid,
        message: parsed.message,
        dueAt: parsed.dueAt,
        createdBy: message.key.participant || sock.user?.id || ""
    });
    await writeStore(SCHEDULE_FILE, store);
    return reply(sock, message, `Scheduled ${id} for ${new Date(parsed.dueAt).toISOString()}.`);
}

async function scheduleList(sock, message) {
    if (!owner(sock, message)) return reply(sock, message, "Owner only.");
    const store = await readStore(SCHEDULE_FILE, { items: [] });
    const items = (store.items || []).filter(item => item.chat === message.key.remoteJid);
    if (!items.length) return reply(sock, message, "No scheduled messages in this chat.");
    return reply(sock, message, items.map(item =>
        `${item.id} — ${new Date(item.dueAt).toISOString()} — ${item.message.slice(0, 70)}`
    ).join("\n"));
}

async function scheduleDelete(sock, message, args) {
    if (!owner(sock, message)) return reply(sock, message, "Owner only.");
    const id = String(args[0] || "").trim();
    if (!id) return reply(sock, message, `Usage: ${config.prefix}delschedule ID`);
    const store = await readStore(SCHEDULE_FILE, { items: [] });
    const before = (store.items || []).length;
    store.items = (store.items || []).filter(item =>
        !(item.id === id && item.chat === message.key.remoteJid)
    );
    if (store.items.length === before) return reply(sock, message, "Schedule ID not found in this chat.");
    await writeStore(SCHEDULE_FILE, store);
    return reply(sock, message, `Deleted ${id}.`);
}

function parseQuotedPair(input) {
    const matches = [...String(input || "").matchAll(/(["'])(.*?)\1/g)];
    if (matches.length < 2) return null;
    const pattern = matches[0][2].trim();
    const response = matches[1][2].replace(/#/g, "\n").trim();
    if (!pattern || !response || pattern.length > 100 || response.length > 1500) return null;
    return { pattern, response };
}

async function filterCommand(sock, message, args) {
    if (!owner(sock, message)) return reply(sock, message, "Owner only.");
    const action = String(args[0] || "help").toLowerCase();
    const store = await readStore(FILTER_FILE, { chats: {} });
    store.chats ||= {};
    const chat = message.key.remoteJid;
    store.chats[chat] ||= [];
    if (action === "list") {
        const list = store.chats[chat];
        return reply(sock, message, list.length
            ? list.map((item, i) => `${i + 1}. ${item.pattern} → ${item.response}`).join("\n")
            : "No filters configured in this chat.");
    }
    if (action === "del" || action === "delete" || action === "remove") {
        const pattern = args.slice(1).join(" ").replace(/^["']|["']$/g, "").trim();
        if (!pattern) return reply(sock, message, `Usage: ${config.prefix}filter del "pattern"`);
        const before = store.chats[chat].length;
        store.chats[chat] = store.chats[chat].filter(item => item.pattern.toLowerCase() !== pattern.toLowerCase());
        if (before === store.chats[chat].length) return reply(sock, message, "Filter not found.");
        await writeStore(FILTER_FILE, store);
        return reply(sock, message, "Filter deleted.");
    }
    if (action === "add") {
        const pair = parseQuotedPair(args.slice(1).join(" "));
        if (!pair) return reply(sock, message, `Usage: ${config.prefix}filter add "trigger" "reply"`);
        const existing = store.chats[chat].findIndex(item => item.pattern.toLowerCase() === pair.pattern.toLowerCase());
        if (existing < 0 && store.chats[chat].length >= MAX_FILTERS) return reply(sock, message, "Filter limit reached.");
        const entry = { ...pair, regex: false };
        if (existing < 0) store.chats[chat].push(entry);
        else store.chats[chat][existing] = entry;
        await writeStore(FILTER_FILE, store);
        return reply(sock, message, `Filter saved: ${pair.pattern}`);
    }
    return reply(sock, message,
        `Custom auto-replies (owner only):\n${config.prefix}filter add "trigger" "reply"\n${config.prefix}filter list\n${config.prefix}filter del "trigger"\nFilters apply only in the chat where they are configured.`);
}

async function createTextPdf(text) {
    const escape = value => String(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/[^\x20-\x7E]/g, "?");
    const lines = String(text).split(/\r?\n/).flatMap(line => {
        const chunks = [];
        for (let i = 0; i < line.length; i += 85) chunks.push(line.slice(i, i + 85));
        return chunks.length ? chunks : [""];
    }).slice(0, 55);
    const stream = ["BT", "/F1 11 Tf", "50 790 Td", "14 TL"];
    lines.forEach((line, index) => {
        if (index) stream.push("T*");
        stream.push(`(${escape(line)}) Tj`);
    });
    stream.push("ET");
    const body = stream.join("\n");
    const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        `<< /Length ${Buffer.byteLength(body, "ascii")} >>\nstream\n${body}\nendstream`
    ];
    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    for (let i = 0; i < objects.length; i++) {
        offsets.push(Buffer.byteLength(pdf, "ascii"));
        pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    }
    const xref = Buffer.byteLength(pdf, "ascii");
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return Buffer.from(pdf, "ascii");
}

async function pdfCommand(sock, message, args) {
    if (!owner(sock, message)) return reply(sock, message, "Owner only.");
    const content = args.join(" ").trim() || messageText({ message: unwrap(message.message).extendedTextMessage?.contextInfo?.quotedMessage });
    if (!content) return reply(sock, message, `Usage: ${config.prefix}pdf Your text here`);
    const buffer = await createTextPdf(content);
    return sock.sendMessage(message.key.remoteJid, {
        document: buffer,
        mimetype: "application/pdf",
        fileName: "spider-md.pdf"
    }, { quoted: message });
}

export async function handleMessageFilters(sock, message) {
    if (!message?.message || message.key?.fromMe || message.key?.remoteJid?.endsWith("@status")) return false;
    const text = messageText(message);
    if (!text || text.startsWith(config.prefix) || text.startsWith(">")) return false;
    if (config.mode !== "public" && !owner(sock, message)) return false;
    const store = await readStore(FILTER_FILE, { chats: {} });
    const filters = store.chats?.[message.key.remoteJid] || [];
    const match = filters.find(item => matchFilter(item.pattern, text, item.regex));
    if (!match) return false;
    await sock.sendMessage(message.key.remoteJid, { text: match.response }, { quoted: message });
    return true;
}

export function startScheduledMessages(sock) {
    const timer = setInterval(async () => {
        try {
            const store = await readStore(SCHEDULE_FILE, { items: [] });
            const now = Date.now();
            const due = (store.items || []).filter(item => item.dueAt <= now);
            if (!due.length) return;
            const dueIds = new Set(due.map(item => item.id));
            store.items = store.items.filter(item => !dueIds.has(item.id));
            await writeStore(SCHEDULE_FILE, store);
            for (const item of due) {
                try {
                    await sock.sendMessage(item.chat, { text: item.message });
                } catch (error) {
                    console.error("[SPIDER-MD] Scheduled message failed:", item.id, error.message);
                }
            }
        } catch (error) {
            console.error("[SPIDER-MD] Scheduler tick failed:", error.message);
        }
    }, 15000);
    timer.unref?.();
    return () => clearInterval(timer);
}

export const advancedUtilityPlugins = [
    { name: "schedule", category: "UTILITY", ownerOnly: true, description: "Schedule a text message in this chat.", execute: scheduleCommand },
    { name: "filter", category: "UTILITY", ownerOnly: true, description: "Configure chat-specific automatic replies.", execute: filterCommand },
    { name: "pdf", category: "UTILITY", ownerOnly: true, description: "Create a PDF from text.", execute: pdfCommand }
];
