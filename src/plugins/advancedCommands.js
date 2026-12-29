import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { getDatabaseStatus } from "../database/index.js";

const DATA_DIR = path.join(process.cwd(), "data");
const SLOWMODE_FILE = path.join(DATA_DIR, "slowmode.json");
const slowmodeSettings = new Map();
const lastMessageAt = new Map();
const lastWarningAt = new Map();
const metadataCache = new Map();
const metadataPending = new Map();
let settingsLoaded = false;
let saveChain = Promise.resolve();

function unwrap(content) {
    let current = content || {};
    for (let i = 0; i < 10; i++) {
        const next = current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message ||
            current.documentWithCaptionMessage?.message;
        if (!next) break;
        current = next;
    }
    return current;
}

function reply(sock, message, text) {
    return sock.sendMessage(message.key.remoteJid, { text }, { quoted: message });
}

function quotedMessage(message) {
    const content = unwrap(message?.message);
    const context = content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo;
    if (!context?.quotedMessage || !context?.stanzaId) return null;
    return {
        key: {
            remoteJid: message.key.remoteJid,
            id: context.stanzaId,
            participant: context.participant,
            fromMe: false
        },
        message: context.quotedMessage
    };
}

function mediaTarget(message) {
    const direct = unwrap(message?.message);
    if (direct.videoMessage) return message;
    const quoted = quotedMessage(message);
    if (quoted && unwrap(quoted.message).videoMessage) return quoted;
    return null;
}

function isAdmin(participant) {
    return participant?.admin === "admin" ||
        participant?.admin === "superadmin" ||
        participant?.isAdmin === true;
}

function normalizeJid(value) {
    return String(value || "").replace(/:\d+@/, "@").toLowerCase();
}

function participantMatches(participant, ids) {
    const candidates = [
        participant?.id, participant?.jid, participant?.lid,
        participant?.phoneNumber, participant?.phone_number
    ].filter(Boolean).map(normalizeJid);
    return ids.some(id => candidates.includes(normalizeJid(id)));
}

async function getMetadata(sock, groupJid) {
    const cached = metadataCache.get(groupJid);
    if (cached && Date.now() - cached.at < 30000) return cached.value;
    if (metadataPending.has(groupJid)) return metadataPending.get(groupJid);
    const pending = sock.groupMetadata(groupJid).then(value => {
        metadataCache.set(groupJid, { value, at: Date.now() });
        return value;
    }).finally(() => metadataPending.delete(groupJid));
    metadataPending.set(groupJid, pending);
    return pending;
}

async function loadSlowmode() {
    if (settingsLoaded) return;
    settingsLoaded = true;
    try {
        const value = JSON.parse(await fs.readFile(SLOWMODE_FILE, "utf8"));
        if (value && typeof value === "object" && !Array.isArray(value)) {
            for (const [jid, seconds] of Object.entries(value)) {
                if (Number.isInteger(seconds) && seconds >= 3 && seconds <= 3600) {
                    slowmodeSettings.set(jid, seconds);
                }
            }
        }
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.error("[SPIDER-MD] Slowmode settings could not be loaded:", error.message);
        }
    }
}

function persistSlowmode() {
    const operation = saveChain.catch(() => {}).then(async () => {
        await fs.mkdir(DATA_DIR, { recursive: true });
        const temp = SLOWMODE_FILE + ".tmp";
        await fs.writeFile(temp, JSON.stringify(Object.fromEntries(slowmodeSettings), null, 2), { mode: 0o600 });
        await fs.rename(temp, SLOWMODE_FILE);
    });
    saveChain = operation;
    return operation;
}

export function parseSlowmodeSeconds(value) {
    const raw = String(value ?? "").trim();
    if (!/^\\d+$/.test(raw)) return null;
    const seconds = Number(raw);
    if (!Number.isSafeInteger(seconds) || seconds < 3 || seconds > 3600) return null;
    return seconds;
}

export function normalizeLanguageCode(value) {
    const code = String(value || "").trim().toLowerCase();
    return /^[a-z]{2}(?:-[a-z]{2})?$/.test(code) ? code : null;
}

async function translateText(targetLanguage, text) {
    const query = new URL("https://api.mymemory.translated.net/get");
    query.searchParams.set("q", text.slice(0, 450));
    query.searchParams.set("langpair", "en|" + targetLanguage);
    const response = await fetch(query, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("Translation service returned HTTP " + response.status + ".");
    const data = await response.json();
    const translated = String(data?.responseData?.translatedText || "").trim();
    if (!translated) throw new Error("The translation service returned no translated text.");
    return translated;
}

async function defineWord(word) {
    const response = await fetch(
        "https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(word),
        { signal: AbortSignal.timeout(12000) }
    );
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Dictionary service returned HTTP " + response.status + ".");
    const data = await response.json();
    const entry = Array.isArray(data) ? data[0] : null;
    const meanings = (entry?.meanings || []).slice(0, 3).map(meaning => {
        const definitions = (meaning.definitions || []).slice(0, 2)
            .map(item => item.definition).filter(Boolean);
        return definitions.map(definition => "• " + definition).join("\n");
    }).filter(Boolean);
    return {
        word: entry?.word || word,
        phonetic: entry?.phonetic || entry?.phonetics?.find(item => item.text)?.text || "",
        meanings
    };
}

function runFFmpeg(args) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.env.FFMPEG_PATH || "ffmpeg", args, {
            stdio: ["ignore", "ignore", "pipe"]
        });
        let stderr = "";
        let settled = false;
        const finish = (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (error) reject(error);
            else resolve();
        };
        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            finish(new Error("FFmpeg processing timed out after 20 seconds."));
        }, 20000);
        child.stderr.on("data", chunk => {
            stderr += chunk.toString();
            if (stderr.length > 8000) stderr = stderr.slice(-8000);
        });
        child.on("error", error => finish(new Error(
            error.code === "ENOENT" ? "FFmpeg is not installed on this host." : error.message
        )));
        child.on("close", code => code === 0
            ? finish()
            : finish(new Error(stderr.trim() || "FFmpeg exited with code " + code + ".")));
    });
}

async function createThumbnail(sock, message, requestedTime = "1") {
    const target = mediaTarget(message);
    if (!target) throw new Error("Reply to a video with .thumbnail [time].");
    const video = unwrap(target.message).videoMessage;
    const duration = Number(video?.seconds || 0);
    const seconds = Number(String(requestedTime || "1").trim());
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) {
        throw new Error("Use a timestamp in seconds between 0 and 3600.");
    }
    if (duration > 0 && seconds >= duration) {
        throw new Error("The requested timestamp is outside the video duration.");
    }
    const buffer = await downloadMediaMessage(target, "buffer", {}, {
        logger: console,
        reuploadRequest: sock.updateMediaMessage
    });
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > 64 * 1024 * 1024) {
        throw new Error("Video download failed or exceeds the 64 MB processing limit.");
    }
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "spider-thumbnail-"));
    try {
        const input = path.join(directory, "input-video");
        const output = path.join(directory, "thumbnail.jpg");
        await fs.writeFile(input, buffer);
        await runFFmpeg([
            "-hide_banner", "-loglevel", "error", "-y",
            "-ss", String(seconds), "-i", input,
            "-frames:v", "1", "-vf", "scale=1280:1280:force_original_aspect_ratio=decrease",
            "-q:v", "3", output
        ]);
        const image = await fs.readFile(output);
        if (!image.length) throw new Error("FFmpeg produced an empty thumbnail.");
        return image;
    } finally {
        await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
}

export async function handleSlowmodeMessage(sock, message) {
    const groupJid = message?.key?.remoteJid || "";
    if (!groupJid.endsWith("@g.us") || message?.key?.fromMe || !message?.message) return false;
    await loadSlowmode();
    const seconds = slowmodeSettings.get(groupJid);
    if (!seconds) return false;
    const senderIds = [
        message.key.participant, message.key.participantAlt, message.participant
    ].filter(Boolean);
    if (!senderIds.length) return false;

    try {
        const metadata = await getMetadata(sock, groupJid);
        const botIds = [sock.user?.id, sock.user?.lid, sock.user?.phoneNumber].filter(Boolean);
        const bot = metadata.participants?.find(participant => participantMatches(participant, botIds));
        if (!isAdmin(bot)) return false;
        const senderParticipant = metadata.participants?.find(participant => participantMatches(participant, senderIds));
        if (isAdmin(senderParticipant)) return false;

        const senderId = normalizeJid(senderIds[0]);
        const key = groupJid + ":" + senderId;
        const now = Date.now();
        const previous = lastMessageAt.get(key) || 0;
        lastMessageAt.set(key, now);
        if (lastMessageAt.size > 50000) {
            for (const [entry, timestamp] of lastMessageAt) {
                if (now - timestamp > 60 * 60 * 1000) lastMessageAt.delete(entry);
            }
        }
        if (now - previous >= seconds * 1000) return false;

        await sock.sendMessage(groupJid, { delete: message.key });
        const warnedAt = lastWarningAt.get(key) || 0;
        if (now - warnedAt > 60000) {
            lastWarningAt.set(key, now);
            await sock.sendMessage(groupJid, {
                text: "Slowmode is active. Please wait " + seconds + " seconds between messages."
            });
        }
        return true;
    } catch (error) {
        console.error("[SPIDER-MD] Slowmode enforcement failed:", error?.message || error);
        return false;
    }
}

async function checkExecutable(command, args) {
    return new Promise(resolve => {
        let settled = false;
        const finish = value => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
        };
        const child = spawn(command, args, { stdio: ["ignore", "ignore", "ignore"] });
        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            finish(false);
        }, 5000);
        child.once("error", () => finish(false));
        child.once("close", code => finish(code === 0));
    });
}

export const advancedCommandPlugins = [
    {
        name: "doctor",
        aliases: ["diagnostics"],
        category: "SERVER",
        description: "Check the bot runtime, database and media dependencies.",
        async execute(sock, message) {
            const database = getDatabaseStatus();
            const [ffmpeg, ytDlp] = await Promise.all([
                checkExecutable(process.env.FFMPEG_PATH || "ffmpeg", ["-version"]),
                checkExecutable("yt-dlp", ["--version"])
            ]);
            const memory = process.memoryUsage();
            const formatMb = value => (value / 1024 / 1024).toFixed(1) + " MB";
            const checks = [
                ["WhatsApp session", sock.user ? "READY" : "NOT CONNECTED"],
                ["Database", database.enabled ? database.type.toUpperCase() + " READY" : "JSON FALLBACK"],
                ["FFmpeg", ffmpeg ? "AVAILABLE" : "MISSING"],
                ["yt-dlp", ytDlp ? "AVAILABLE" : "MISSING"],
                ["Memory", formatMb(memory.rss) + " RSS / " + formatMb(memory.heapUsed) + " heap"],
                ["Runtime", Math.floor(process.uptime()) + " seconds"]
            ];
            const lines = checks.map(([name, status]) => name + ": " + status);
            lines.push("", "This is a local runtime check; it does not test external API availability or guarantee WhatsApp delivery.");
            return reply(sock, message, "*SPIDER-MD DIAGNOSTICS*\n\n" + lines.join("\n"));
        }
    },
    {
        name: "translate",
        category: "TOOLS",
        description: "Translate text into another language.",
        async execute(sock, message, args = []) {
            const language = normalizeLanguageCode(args[0]);
            const content = unwrap(message.message);
            const context = content.extendedTextMessage?.contextInfo ||
                content.imageMessage?.contextInfo || content.videoMessage?.contextInfo;
            const quoted = unwrap(context?.quotedMessage);
            const quotedText = quoted.conversation || quoted.extendedTextMessage?.text ||
                quoted.imageMessage?.caption || quoted.videoMessage?.caption || "";
            const supplied = args.slice(1).join(" ").trim();
            const text = (supplied || quotedText).trim();
            if (!language || !text) {
                return reply(sock, message,
                    "Usage: .translate <language-code> <text>\nExample: .translate hi Good morning\nYou can also reply to a text message.");
            }
            if (text.length > 450) {
                return reply(sock, message, "Please keep translation text under 450 characters.");
            }
            try {
                const translated = await translateText(language, text);
                return reply(sock, message, "Translation (" + language + "):\n" + translated);
            } catch (error) {
                console.error("[SPIDER-MD] Translation failed:", error?.message || error);
                return reply(sock, message, "Translation is temporarily unavailable. Please try again later.");
            }
        }
    },
    {
        name: "define",
        category: "TOOLS",
        description: "Look up an English word's definition.",
        async execute(sock, message, args = []) {
            const word = args.join(" ").trim();
            if (!word || word.length > 80 || !/^[a-zA-Z][a-zA-Z' -]*$/.test(word)) {
                return reply(sock, message, "Usage: .define <English word>");
            }
            try {
                const result = await defineWord(word);
                if (!result) return reply(sock, message, "No dictionary entry found for: " + word);
                const lines = ["*" + result.word + "*" + (result.phonetic ? " " + result.phonetic : "")];
                lines.push(...result.meanings);
                return reply(sock, message, lines.join("\n\n") || "No definition available.");
            } catch (error) {
                console.error("[SPIDER-MD] Dictionary lookup failed:", error?.message || error);
                return reply(sock, message, "Dictionary service is temporarily unavailable.");
            }
        }
    },
    {
        name: "thumbnail",
        aliases: ["thumb"],
        category: "CONVERTER",
        description: "Create a thumbnail from a replied video.",
        async execute(sock, message, args = []) {
            const request = args.join(" ").trim() || "1";
            try {
                const image = await createThumbnail(sock, message, request);
                return sock.sendMessage(message.key.remoteJid, {
                    image,
                    mimetype: "image/jpeg",
                    caption: "Video thumbnail"
                }, { quoted: message });
            } catch (error) {
                console.error("[SPIDER-MD] Thumbnail failed:", error?.message || error);
                return reply(sock, message, "Thumbnail failed: " + (error.message || "Unknown error."));
            }
        }
    },
    {
        name: "slowmode",
        adminOnly: true,
        category: "GROUP",
        description: "Set a per-member group message interval.",
        async execute(sock, message, args = []) {
            const groupJid = message?.key?.remoteJid || "";
            if (!groupJid.endsWith("@g.us")) return reply(sock, message, "This command only works in groups.");
            const action = String(args[0] || "").toLowerCase();
            await loadSlowmode();
            if (action === "status" || !action) {
                const seconds = slowmodeSettings.get(groupJid);
                return reply(sock, message, seconds
                    ? "Slowmode is enabled: one message every " + seconds + " seconds. Admins are exempt."
                    : "Slowmode is currently disabled. Use .slowmode <3-3600> or .slowmode off.");
            }
            if (action === "off" || action === "disable") {
                slowmodeSettings.delete(groupJid);
                await persistSlowmode();
                lastMessageAt.forEach((_, key) => { if (key.startsWith(groupJid + ":")) lastMessageAt.delete(key); });
                return reply(sock, message, "Slowmode disabled for this group.");
            }
            const seconds = parseSlowmodeSeconds(action);
            if (!seconds) return reply(sock, message, "Use .slowmode <3-3600>, .slowmode status or .slowmode off.");
            const metadata = await getMetadata(sock, groupJid);
            const senderIds = [message.key.participant, message.key.participantAlt, message.participant].filter(Boolean);
            const senderParticipant = metadata.participants?.find(participant => participantMatches(participant, senderIds));
            const botIds = [sock.user?.id, sock.user?.lid, sock.user?.phoneNumber].filter(Boolean);
            const bot = metadata.participants?.find(participant => participantMatches(participant, botIds));
            if (!isAdmin(senderParticipant) && !isAdmin(bot)) {
                return reply(sock, message, "Only a group admin can enable slowmode, and the bot must also be a group admin.");
            }
            if (!isAdmin(bot)) return reply(sock, message, "Make the bot a group admin before enabling slowmode.");
            slowmodeSettings.set(groupJid, seconds);
            await persistSlowmode();
            metadataCache.delete(groupJid);
            return reply(sock, message, "Slowmode enabled: one message every " + seconds + " seconds. Group admins are exempt.");
        }
    }
];
