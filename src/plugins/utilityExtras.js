import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { getDocument, setDocument } from "../database/index.js";
import { config } from "../config.js";
import { memoryCache } from "../utils/messageStore.js";

const STORE_KEY = "utility-command-data";
const MAX_MEDIA = 32 * 1024 * 1024;
const MAX_VOICEMAIL = 2 * 1024 * 1024;
const editHistory = new Map();
const MAX_EDIT_HISTORY = 500;

function unwrap(value) {
    let current = value || {};
    for (let i = 0; i < 10; i++) {
        const next = current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.documentWithCaptionMessage?.message;
        if (!next) break;
        current = next;
    }
    return current;
}
function contextOf(message) {
    const m = unwrap(message?.message);
    return m.extendedTextMessage?.contextInfo || m.imageMessage?.contextInfo ||
        m.videoMessage?.contextInfo || m.audioMessage?.contextInfo ||
        m.documentMessage?.contextInfo || null;
}
function quoted(message) {
    const c = contextOf(message);
    if (!c?.quotedMessage || !c.stanzaId) return null;
    return { key: { remoteJid: message.key.remoteJid, id: c.stanzaId,
        participant: c.participant || c.participantAlt, fromMe: Boolean(c.participant && String(c.participant).split("@")[0].split(":")[0] === String(message.key.remoteJid).split("@")[0].split(":")[0]) || (!String(message.key.remoteJid).endsWith("@g.us") && !c.participant) },
        message: c.quotedMessage };
}
function reply(sock, message, text) {
    return sock.sendMessage(message.key.remoteJid, { text }, { quoted: message });
}
async function readStore() {
    try {
        const value = await getDocument(STORE_KEY);
        return value && typeof value === "object" ? value : { voicemail: {} };
    } catch { return { voicemail: {} }; }
}
async function writeStore(value) { await setDocument(STORE_KEY, value); }
async function download(sock, target, limit = MAX_MEDIA) {
    const buffer = await downloadMediaMessage(target, "buffer", {}, {
        reuploadRequest: sock.updateMediaMessage
    });
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Media download failed.");
    if (buffer.length > limit) throw new Error(`Media exceeds the ${Math.round(limit / 1024 / 1024)} MB limit.`);
    return buffer;
}
function runFFmpeg(args) {
    return new Promise((resolve, reject) => {
        const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("FFmpeg timed out.")); }, 120000);
        child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString()).slice(-6000); });
        child.once("error", error => { clearTimeout(timer); reject(new Error(error.code === "ENOENT" ? "FFmpeg is not installed." : error.message)); });
        child.once("close", code => {
            clearTimeout(timer);
            code === 0 ? resolve() : reject(new Error(stderr.trim() || `FFmpeg exited with ${code}`));
        });
    });
}
async function compress(sock, message, args) {
    const target = quoted(message);
    if (!target) return reply(sock, message, "Reply to an image, video or audio file with .compress [quality 1-100].");
    const media = unwrap(target.message);
    const type = media.imageMessage ? "image" : media.videoMessage ? "video" :
        media.audioMessage ? "audio" : media.documentMessage?.mimetype?.startsWith("image/") ? "image" :
        media.documentMessage?.mimetype?.startsWith("video/") ? "video" :
        media.documentMessage?.mimetype?.startsWith("audio/") ? "audio" : "";
    if (!type) return reply(sock, message, "Supported formats: image, video and audio. PDF/archive compression is not supported.");
    const quality = Number(args[0] || 60);
    if (!Number.isInteger(quality) || quality < 1 || quality > 100) return reply(sock, message, "Quality must be a whole number from 1 to 100.");
    let dir;
    try {
        const inputBuffer = await download(sock, target);
        dir = await fs.mkdtemp(path.join(os.tmpdir(), "spider-compress-"));
        const input = path.join(dir, type === "image" ? "in.jpg" : type === "video" ? "in.mp4" : "in.m4a");
        const output = path.join(dir, type === "image" ? "out.jpg" : type === "video" ? "out.mp4" : "out.m4a");
        await fs.writeFile(input, inputBuffer);
        const argsFF = ["-hide_banner", "-loglevel", "error", "-y", "-i", input];
        if (type === "image") argsFF.push("-frames:v", "1", "-q:v", String(Math.max(2, Math.round(31 - quality * 0.29))), output);
        else if (type === "video") argsFF.push("-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast",
            "-crf", String(Math.max(18, Math.min(35, Math.round(42 - quality * 0.24)))),
            "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", output);
        else argsFF.push("-vn", "-c:a", "aac", "-b:a", `${Math.max(32, Math.round(quality * 1.28))}k`, output);
        await runFFmpeg(argsFF);
        const result = await fs.readFile(output);
        if (!result.length || result.length >= inputBuffer.length) return reply(sock, message, "The converted file was not smaller; original kept unchanged.");
        const caption = `Compressed: ${(inputBuffer.length / 1048576).toFixed(2)} MB → ${(result.length / 1048576).toFixed(2)} MB`;
        if (type === "image") return sock.sendMessage(message.key.remoteJid, { image: result, mimetype: "image/jpeg", caption }, { quoted: message });
        if (type === "video") return sock.sendMessage(message.key.remoteJid, { video: result, mimetype: "video/mp4", caption }, { quoted: message });
        return sock.sendMessage(message.key.remoteJid, { audio: result, mimetype: "audio/mp4", ptt: false, caption }, { quoted: message });
    } catch (error) {
        console.error("[SPIDER-MD] Compress failed:", error?.message || error);
        return reply(sock, message, `Compression failed: ${String(error.message || "Unknown error").slice(0, 180)}`);
    } finally { if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
async function edit(sock, message, args) {
    const target = quoted(message);
    const text = args.join(" ").trim();
    if (!target || !text) return reply(sock, message, "Reply to one of the bot's messages: .edit new text");
    const participant = String(target.key.participant || "").split("@")[0].split(":")[0];
    const self = String(sock.user?.id || "").split("@")[0].split(":")[0];
    const isPrivate = !String(message.key.remoteJid).endsWith("@g.us");
    const isBotMessage = target.key.fromMe === true ||
        (participant && self && participant === self) ||
        (!participant && isPrivate);
    if (!isBotMessage) return reply(sock, message, "I can only edit a message sent by this bot.");
    try {
        await sock.sendMessage(message.key.remoteJid, { text, edit: { ...target.key, fromMe: true } });
        return;
    } catch (error) {
        console.error("[SPIDER-MD] Edit failed:", error?.message || error);
        return reply(sock, message, "WhatsApp did not allow this message to be edited.");
    }
}
function unedit(sock, message) {
    const target = quoted(message);
    if (!target) return reply(sock, message, "Reply to an edited message with .unedit.");
    const key = `${message.key.remoteJid}:${target.key.id}`;
    const versions = editHistory.get(key) || [];
    if (!versions.length) return reply(sock, message, "No previous edit version is available in this bot's recent session history.");
    const list = versions.slice(-5).map((item, i) => `${i + 1}. ${item.text.slice(0, 900)}`).join("\n\n");
    return reply(sock, message, `Previous versions (newest first):\n\n${list}`);
}
export function trackEditedMessages(updates) {
    for (const item of updates || []) {
        const key = item?.key;
        const edited = item?.update?.message?.protocolMessage?.editedMessage ||
            item?.update?.message?.editedMessage;
        if (!key?.remoteJid || !key?.id || !edited) continue;
        const content = unwrap(edited);
        const text = String(content.conversation || content.extendedTextMessage?.text ||
            content.imageMessage?.caption || content.videoMessage?.caption || "").trim();
        if (!text) continue;
        const id = `${key.remoteJid}:${key.id}`;
        const list = editHistory.get(id) || [];
        const cached = memoryCache.get(key.id);
        const previousContent = unwrap({ message: cached?.message });
        const previousText = String(previousContent.conversation || previousContent.extendedTextMessage?.text ||
            previousContent.imageMessage?.caption || previousContent.videoMessage?.caption || "").trim();
        if (previousText && previousText !== text && !list.some(item => item.text === previousText)) {
            list.push({ text: previousText, at: Date.now() });
        }
        editHistory.set(id, list.slice(-5));
        if (cached) memoryCache.set(key.id, { ...cached, message: edited });
        while (editHistory.size > MAX_EDIT_HISTORY) editHistory.delete(editHistory.keys().next().value);
    }
}
async function news(sock, message, args) {
    const topic = args.join(" ").trim() || "India";
    if (topic.length > 80) return reply(sock, message, "News topic must be 80 characters or fewer.");
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&hl=en-IN&gl=IN&ceid=IN:en`;
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { "user-agent": "SPIDER-MD/1.1 news-reader" } });
        if (!response.ok) throw new Error(`News feed returned HTTP ${response.status}`);
        const xml = await response.text();
        const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].slice(0, 7);
        const decode = value => value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/<!\[CDATA\[|\]\]>/g, "");
        if (!items.length) return reply(sock, message, "No recent headlines were found for that topic.");
        const lines = items.map((match, index) => {
            const block = match[1];
            const title = decode(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "Untitled").trim();
            const link = decode(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || "").trim();
            const source = decode(block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || "").trim();
            return `${index + 1}. ${title}${source ? ` — ${source}` : ""}\n${link}`;
        });
        return reply(sock, message, `Latest headlines: ${topic}\nSource: Google News RSS\n\n${lines.join("\n\n")}`);
    } catch (error) {
        console.error("[SPIDER-MD] News lookup failed:", error?.message || error);
        return reply(sock, message, "News is temporarily unavailable. Please try again later.");
    }
}
async function voicemail(sock, message, args) {
    const sender = message.key.participant || message.key.remoteJid;
    if (!sender || sender.endsWith("@g.us")) return reply(sock, message, "Use voicemail in a private chat.");
    const action = String(args[0] || "help").toLowerCase();
    const store = await readStore();
    store.voicemail ||= {};
    const current = store.voicemail[sender] || { enabled: false, audio: null };
    if (action === "on" || action === "off") {
        current.enabled = action === "on" && Boolean(current.audio);
        store.voicemail[sender] = current;
        await writeStore(store);
        return reply(sock, message, current.enabled ? "Voicemail is on." : action === "on" ? "Set an audio message first by replying to it with .voicemail set." : "Voicemail is off.");
    }
    if (action === "reset" || action === "delete") {
        delete store.voicemail[sender];
        await writeStore(store);
        return reply(sock, message, "Your voicemail message and setting were removed.");
    }
    if (action === "set") {
        const target = quoted(message);
        const media = target && unwrap(target.message).audioMessage;
        if (!target || !media) return reply(sock, message, "Reply to an audio or voice message with .voicemail set.");
        try {
            const buffer = await download(sock, target, MAX_VOICEMAIL);
            current.audio = buffer.toString("base64");
            current.mimetype = media.mimetype || "audio/ogg; codecs=opus";
            current.enabled = true;
            store.voicemail[sender] = current;
            await writeStore(store);
            return reply(sock, message, "Voicemail saved and enabled. It will send your audio message when an incoming call is rejected.");
        } catch (error) { return reply(sock, message, `Could not save voicemail: ${String(error.message || "").slice(0, 120)}`); }
    }
    return reply(sock, message, "Voicemail commands:\n.voicemail set — reply to an audio/voice message\n.voicemail on\n.voicemail off\n.voicemail reset");
}
export async function handleVoicemailCall(sock, call) {
    if (!call?.from || !call?.id || call.status !== "offer" || call.isGroup || call.groupJid) return false;
    try {
        const store = await readStore();
        const entry = store.voicemail?.[call.from];
        if (!entry?.enabled || !entry.audio) return false;
        const buffer = Buffer.from(entry.audio, "base64");
        if (!buffer.length || buffer.length > MAX_VOICEMAIL) return false;
        await sock.rejectCall(call.id, call.from);
        await sock.sendMessage(call.from, {
            audio: buffer,
            mimetype: entry.mimetype || "audio/ogg; codecs=opus",
            ptt: true
        });
        return true;
    } catch (error) {
        console.error("[SPIDER-MD] Voicemail delivery failed:", error?.message || error);
        return false;
    }
}
async function apk(sock, message, args) {
    const query = args.join(" ").trim();
    if (!query) return reply(sock, message, "Usage: .apk app name — searches official Google Play app listings; no APK files are downloaded.");
    const url = `https://play.google.com/store/search?q=${encodeURIComponent(query)}&c=apps`;
    return reply(sock, message, `Official Google Play search for: ${query}\n${url}\n\nSPIDER-MD does not download or sideload APK files.`);
}
export const utilityExtraPlugins = [
    { name: "compress", category: "CONVERTER", description: "Compress replied image, video or audio.", execute: compress },
    { name: "edit", category: "MESSAGE", description: "Edit a message sent by the bot.", execute: edit },
    { name: "unedit", category: "MESSAGE", description: "Show a previous version captured during this session.", execute: unedit },
    { name: "news", category: "SEARCH", description: "Search recent news headlines.", execute: news },
    { name: "voicemail", category: "CALL", description: "Configure an audio reply for rejected incoming calls.", execute: voicemail },
    { name: "apk", category: "SEARCH", description: "Find apps through the official Google Play store.", execute: apk }
];
