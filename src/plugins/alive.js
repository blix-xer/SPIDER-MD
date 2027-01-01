import fs from "node:fs/promises";
import path from "node:path";
import { isIP } from "node:net";
import pino from "pino";

import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { config } from "../config.js";
import { isOwnerMessage } from "../utils/identity.js";
import { getDatabaseStatus } from "../database/index.js";
import { readPersistentSetting, writePersistentSetting, removePersistentSetting } from "../utils/persistentSettings.js";

const DATA_DIR = path.join(process.cwd(), "data");
const DATA_FILE = path.join(DATA_DIR, "alive.json");
const MEDIA_DIR = path.join(DATA_DIR, "alive-media");
const MAX_MEDIA_SIZE = 25 * 1024 * 1024;
const MEDIA_URL_TIMEOUT = 15000;
const ALLOWED_MEDIA_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4"]);

const mediaLogger = pino({ level: "silent" });

const DEFAULT_TEMPLATE = [
    "SPIDER-MD is alive hello &owner !",
    "",
    "Ram : &ram",
    "Prefix : &prefix",
    "Mode : &mode",
    "Platform : &platform",
    "Date : &date",
    "Speed : &speed",
    "Runtime : &runtime",
    "Version : &version",
    "Sender : &sender",
    "",
    "&quote",
    "",
    "By : &author"
].join("\n");

function isOwner(sock, message) {
    return isOwnerMessage(sock, message, config.ownerNumber);
}

async function readData() {
    const data = await readPersistentSetting("plugin:alive", DATA_FILE, {});

    // Move legacy uploaded media into the database during the JSON-to-DB migration.
    if (getDatabaseStatus().enabled && data.media?.file && !data.media.data && !data.media.url) {
        try {
            const buffer = await fs.readFile(path.join(MEDIA_DIR, data.media.file));
            if (getDatabaseStatus().type === "mongodb" && buffer.length > 10 * 1024 * 1024) {
                console.warn("[SPIDER-MD] Legacy Alive media is over MongoDB's 10 MB persistence limit; re-upload a smaller file with .setalive.");
            } else {
                data.media = {
                    type: data.media.type,
                    data: buffer.toString("base64")
                };
                await writePersistentSetting("plugin:alive", DATA_FILE, data);
            }
        } catch (error) {
            if (error.code === "ENOENT") {
                delete data.media;
                await writePersistentSetting("plugin:alive", DATA_FILE, data);
            } else {
                throw error;
            }
        }
    }

    return data;
}

async function saveData(data) {
    await writePersistentSetting("plugin:alive", DATA_FILE, data);
}

function getMessageContent(message) {
    let content = message?.message;

    for (let i = 0; i < 10 && content; i++) {
        const next =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;

        if (!next) break;
        content = next;
    }

    return content || {};
}

function getContextInfo(message) {
    const content = getMessageContent(message);

    return (
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo ||
        null
    );
}

function getQuotedMessage(message) {
    const context = getContextInfo(message);

    if (!context?.quotedMessage || !context?.stanzaId) {
        return null;
    }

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

function getQuotedMediaType(quoted) {
    if (!quoted?.message) return null;

    let content = quoted.message;

    for (let i = 0; i < 10 && content; i++) {
        const next =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;

        if (!next) break;
        content = next;
    }

    if (content?.imageMessage) return "image";
    if (content?.videoMessage) return "video";

    return null;
}

function parseAliveMediaUrl(rawText) {
    const match = String(rawText).match(/https?:\/\/[^\s]+/i);
    if (!match) return null;
    const rawUrl = match[0].replace(/[),.!?]+$/, "");
    let url;
    try { url = new URL(rawUrl); } catch { throw new Error("Invalid alive media URL."); }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || isIP(host) || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
        throw new Error("Use a public HTTPS image or MP4 URL.");
    }
    const extension = path.extname(url.pathname).toLowerCase();
    const type = extension === ".mp4" ? "video" : [".jpg", ".jpeg", ".png", ".webp", ".gif"].includes(extension) ? "image" : null;
    if (!type) throw new Error("Alive URL must end in .jpg, .jpeg, .png, .webp, .gif, or .mp4.");
    return { url: url.toString(), type, rawUrl };
}

async function downloadAliveUrl(mediaUrl) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), MEDIA_URL_TIMEOUT);
    try {
        const response = await fetch(mediaUrl, { method: "GET", redirect: "error", signal: controller.signal, headers: { "User-Agent": "SPIDER-MD/AliveMedia" } });
        if (!response.ok) throw new Error("Alive media URL returned HTTP " + response.status + ".");
        const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (!ALLOWED_MEDIA_TYPES.has(contentType)) throw new Error("Alive URL must serve a supported image or MP4 video.");
        const declaredSize = Number(response.headers.get("content-length") || 0);
        if (declaredSize > MAX_MEDIA_SIZE) throw new Error("Alive media URL exceeds the 25 MB limit.");
        if (!response.body) throw new Error("Alive media URL returned an empty response.");
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        while (true) {
            const part = await reader.read();
            if (part.done) break;
            total += part.value.byteLength;
            if (total > MAX_MEDIA_SIZE) { await reader.cancel(); throw new Error("Alive media URL exceeds the 25 MB limit."); }
            chunks.push(Buffer.from(part.value));
        }
        return Buffer.concat(chunks, total);
    } catch (error) {
        if (error.name === "AbortError") throw new Error("Alive media URL timed out. Use a faster public HTTPS link.");
        throw error;
    } finally { clearTimeout(timeout); }
}

function formatDuration(seconds) {
    const total = Math.floor(seconds);

    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;

    const clock = [hours, minutes, secs]
        .map(value => String(value).padStart(2, "0"))
        .join(":");

    return days > 0 ? `${days}d ${clock}` : clock;
}

function formatBytes(bytes) {
    if (bytes >= 1024 ** 3) {
        return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    }

    if (bytes >= 1024 ** 2) {
        return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    }

    return `${(bytes / 1024).toFixed(1)} KB`;
}

function getSender(message) {
    const jid =
        message?.key?.participant ||
        message?.key?.remoteJid ||
        "";

    const number = jid.split("@")[0].split(":")[0];

    return message?.pushName ||
        config.ownerName ||
        number ||
        "Owner";
}

async function fetchRandomQuote() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    try {
        const response = await fetch("https://favqs.com/api/qotd", {
            headers: { Accept: "application/json" },
            signal: controller.signal
        });

        if (!response.ok) {
            throw new Error(`Quote service returned HTTP ${response.status}.`);
        }

        const payload = await response.json();
        const quote = payload?.quote?.body;

        if (typeof quote !== "string" || !quote.trim()) {
            throw new Error("Quote service returned an invalid quote.");
        }

        return quote.trim();
    } finally {
        clearTimeout(timeout);
    }
}

async function renderTemplate(template, message) {
    const needsQuote = /&quote\b/i.test(String(template));
    let quote = "SPIDER-MD is online and ready.";

    if (needsQuote) {
        try {
            quote = await fetchRandomQuote();
        } catch (error) {
            console.warn("[SPIDER-MD] Random alive quote unavailable:", error.message);
        }
    }

    const now = new Date();

    const date = new Intl.DateTimeFormat("en-IN", {
        timeZone: config.timezone,
        dateStyle: "long"
    }).format(now);

    const time = new Intl.DateTimeFormat("en-IN", {
        timeZone: config.timezone,
        timeStyle: "medium"
    }).format(now);

    const sender = getSender(message);
    const user = message?.pushName || sender;

    const values = {
        "&botname": String(config.botName || "SPIDER-MD"),
        "&owner": String(config.ownerName || "BLIX-XER"),
        "&user": String(user),
        "&ram": formatBytes(process.memoryUsage().rss),
        "&prefix": String(config.prefix || "."),
        "&mode": String(config.mode || "private"),
        "&platform": String(config.platform || process.platform),
        "&date": date,
        "&time": time,
        "&runtime": formatDuration(process.uptime()),
        "&speed": (() => {
            const timestamp = Number(message?.messageTimestamp);
            if (!Number.isFinite(timestamp) || timestamp <= 0) return "N/A";
            return `${Math.max(0, Date.now() - timestamp * 1000)} ms`;
        })(),
        "&version": String(config.version || "1.0.0"),
        "&sender": sender,
        "&quote": quote,
        "&author": String(config.ownerName || "BLIX-XER")
    };

    return String(template).replace(
        /&(?:botname|owner|user|ram|prefix|mode|platform|date|time|runtime|speed|version|sender|quote|author)\b/gi,
        match => values[match.toLowerCase()] ?? match
    );
}

async function saveQuotedMedia(sock, message, data) {
    const quoted = getQuotedMessage(message);

    if (!quoted) return false;

    const mediaType = getQuotedMediaType(quoted);

    if (!mediaType) return false;

    const buffer = await downloadMediaMessage(
        quoted,
        "buffer",
        {},
        {
            logger: mediaLogger,
            reuploadRequest: sock.updateMediaMessage
        }
    );

    if (!buffer || !buffer.length) {
        throw new Error("The replied media could not be downloaded.");
    }

    if (buffer.length > MAX_MEDIA_SIZE) {
        throw new Error("Media is too large. Maximum supported size is 25 MB.");
    }

    if (getDatabaseStatus().enabled) {
        if (getDatabaseStatus().type === "mongodb" && buffer.length > 10 * 1024 * 1024) {
            throw new Error("MongoDB-backed alive media must be 10 MB or smaller.");
        }
        data.media = {
            type: mediaType,
            data: buffer.toString("base64")
        };
        return true;
    }

    await fs.mkdir(MEDIA_DIR, { recursive: true });

    const extension = mediaType === "video" ? "mp4" : "jpg";
    const fileName = `alive.${extension}`;
    const filePath = path.join(MEDIA_DIR, fileName);
    const temporary = `${filePath}.tmp`;

    await fs.writeFile(temporary, buffer);
    await fs.rename(temporary, filePath);

    data.media = {
        type: mediaType,
        file: fileName
    };

    return true;
}

async function sendAlive(sock, message) {
    const jid = message.key.remoteJid;
    const data = await readData();

    const template =
        typeof data.template === "string"
            ? data.template
            : (config.aliveData || DEFAULT_TEMPLATE);

    const caption = await renderTemplate(template, message);

    if (data.media && ["image", "video"].includes(data.media.type) && (data.media.url || data.media.data || data.media.file)) {
        try {
            const buffer = data.media.url
                ? await downloadAliveUrl(data.media.url)
                : data.media.data
                    ? Buffer.from(data.media.data, "base64")
                    : await fs.readFile(path.join(MEDIA_DIR, data.media.file));

            if (data.media.type === "video") {
                return await sock.sendMessage(
                    jid,
                    {
                        video: buffer,
                        caption,
                        gifPlayback: true,
                        mimetype: "video/mp4"
                    },
                    { quoted: message }
                );
            }

            return await sock.sendMessage(
                jid,
                {
                    image: buffer,
                    caption
                },
                { quoted: message }
            );
        } catch (error) {
            if (error.code !== "ENOENT") throw error;

            delete data.media;
            await saveData(data);
        }
    }

    return sock.sendMessage(
        jid,
        { text: caption },
        { quoted: message }
    );
}

export const alivePlugins = [
    {
        name: "alive",
        category: "GENERAL",
        description: "Show bot alive status",

        async execute(sock, message) {
            await sendAlive(sock, message);
        }
    },

    {
        name: "setalive",
        category: "GENERAL",
        description: "Customize alive message and media",

        async execute(sock, message, args, context = {}) {
            if (!isOwner(sock, message)) return;

            const data = await readData();

            // commandHandler.rawArgs includes the command name; alive templates must contain only user-supplied arguments.
            const rawArgs = context.rawArgs
                ? String(context.rawArgs).replace(/^\S+\s*/, "")
                : args.join(" ");

            let mediaSaved = false;
            let mediaUrl = null;
            let templateInput = rawArgs;
            const parsedUrl = parseAliveMediaUrl(rawArgs);

            if (parsedUrl) {
                mediaUrl = parsedUrl;
                templateInput = rawArgs.replace(parsedUrl.rawUrl, "").trim();
                data.media = { type: parsedUrl.type, url: parsedUrl.url };
                mediaSaved = true;
            } else if (getQuotedMessage(message)) {
                mediaSaved = await saveQuotedMedia(sock, message, data);
                if (mediaSaved) delete data.media.url;
            }

            const template = templateInput.replace(/\\n/g, "\n").trim();

            if (template) {
                data.template = template;
            }

            if (mediaSaved || template) {
                data.updatedAt = new Date().toISOString();
                await saveData(data);
            }

            let response = "";

            if (mediaSaved) {
                response += mediaUrl
                    ? `Alive ${data.media.type} URL saved successfully.\n`
                    : `Alive ${data.media.type} saved successfully.\n`;
            }

            if (template) {
                response +=
                    "Alive message template updated successfully.\n";
            }

            if (!response) {
                response =
                    "Reply to a photo/video with .setalive to save media.\n\n" +
                    "Or use:\n" +
                    ".setalive Hy &sender I am alive now\\nRuntime: &runtime\\n" +
                    "Or set media using a public HTTPS URL:\\n" +
                    ".setalive https://example.com/alive.jpg";
            }

            return sock.sendMessage(
                message.key.remoteJid,
                { text: response.trim() },
                { quoted: message }
            );
        }
    },

    {
        name: "getalive",
        category: "GENERAL",
        description: "View alive message settings",

        async execute(sock, message) {
            if (!isOwner(sock, message)) return;

            const data = await readData();

            const template =
                typeof data.template === "string"
                    ? data.template
                    : (config.aliveData || DEFAULT_TEMPLATE);

            const mediaStatus = data.media
                ? (data.media.url
                    ? `${data.media.type} URL: ${data.media.url}`
                    : data.media.data
                        ? `${data.media.type} stored in hosting database`
                        : `${data.media.type} upload (${data.media.file})`)
                : "No media configured";

            return sock.sendMessage(
                message.key.remoteJid,
                {
                    text:
                        "ALIVE SETTINGS\n\n" +
                        "Template:\n" + template +
                        "\n\nMedia: " + mediaStatus +
                        "\n\nPlaceholders:\n" +
                        "&botname, &owner, &user, &ram, &prefix, " +
                        "&mode, &platform, &date, &time, " +
                        "&runtime, &version, &sender, &quote (random daily quote), &author"
                },
                { quoted: message }
            );
        }
    },

    {
        name: "resetalive",
        category: "GENERAL",
        description: "Reset alive message settings",

        async execute(sock, message) {
            if (!isOwner(sock, message)) return;

            await removePersistentSetting("plugin:alive", DATA_FILE);
            await fs.rm(MEDIA_DIR, {
                recursive: true,
                force: true
            });

            return sock.sendMessage(
                message.key.remoteJid,
                {
                    text: "Alive settings and media have been reset."
                },
                { quoted: message }
            );
        }
    }
];

export { DEFAULT_TEMPLATE };
