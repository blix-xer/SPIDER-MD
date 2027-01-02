import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { teraboxDl, teraboxSave } = require("../utils/terabox.cjs");

const MAX_WHATSAPP_BYTES = 64 * 1024 * 1024;
const PLAYABLE_TYPES = new Set([
    "video/mp4",
    "image/jpeg",
    "image/png",
    "audio/mpeg",
    "audio/mp4",
    "audio/ogg"
]);
const MIME_BY_EXTENSION = {
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    mkv: "video/x-matroska",
    webm: "video/webm",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    aac: "audio/aac",
    ogg: "audio/ogg",
    opus: "audio/ogg",
    wav: "audio/wav",
    pdf: "application/pdf",
    zip: "application/zip",
    txt: "text/plain"
};

function unwrap(content) {
    let current = content || {};
    for (let i = 0; i < 10; i++) {
        const wrapped = current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message ||
            current.documentWithCaptionMessage?.message;
        if (!wrapped) break;
        current = wrapped;
    }
    return current;
}

function getQuotedText(message) {
    const content = unwrap(message?.message);
    const context = content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo;
    const quoted = unwrap(context?.quotedMessage);
    return String(
        quoted.conversation ||
        quoted.extendedTextMessage?.text ||
        quoted.imageMessage?.caption ||
        quoted.videoMessage?.caption ||
        quoted.documentMessage?.caption ||
        ""
    ).trim();
}

function extractTeraboxUrl(input) {
    const matches = String(input || "").match(/https?:\/\/[^\s]+/gi) || [];
    const allowedHosts = new Set([
        "terabox.com",
        "www.terabox.com",
        "1024tera.com",
        "www.1024tera.com",
        "teraboxapp.com",
        "www.teraboxapp.com",
        "terabox.app",
        "www.terabox.app",
        "4funbox.com",
        "www.4funbox.com",
        "freeterabox.com",
        "www.freeterabox.com"
    ]);

    for (const raw of matches) {
        const cleaned = raw.replace(/[)\]}>.,!?]+$/g, "");
        try {
            const url = new URL(cleaned);
            if (url.protocol !== "https:" && url.protocol !== "http:") continue;
            if (!allowedHosts.has(url.hostname.toLowerCase())) continue;
            return url.toString();
        } catch {}
    }
    throw new Error("Reply to a Terabox URL or provide one.");
}

function getMimeType(filename) {
    const extension = String(filename || "").split(".").pop().toLowerCase();
    return MIME_BY_EXTENSION[extension] || "application/octet-stream";
}

function getMediaType(mimetype, size) {
    if (!PLAYABLE_TYPES.has(mimetype) || size > MAX_WHATSAPP_BYTES) {
        return "document";
    }
    return mimetype.split("/")[0];
}

export const tbox = {
    name: "tbox",
    aliases: ["terabox"],
    category: "DOWNLOAD",
    description: "Download files from Terabox share links",

    async execute(sock, message, args = []) {
        const jid = message?.key?.remoteJid;
        if (!jid) return;

        const input = [
            Array.isArray(args) ? args.join(" ") : String(args || ""),
            getQuotedText(message)
        ].filter(Boolean).join(" ");
        const sendText = text => sock.sendMessage(jid, { text }, { quoted: message });

        try {
            const url = extractTeraboxUrl(input);
            await sendText("_Downloading Terabox files..._");

            const files = await teraboxDl(url);
            if (files instanceof Error) throw files;
            if (!Array.isArray(files) || files.length === 0) {
                throw new Error("No downloadable files were found in that Terabox link.");
            }

            for (const item of files) {
                let file;
                let stream;
                try {
                    file = await teraboxSave(item);
                    if (!file?.path) throw new Error("Terabox did not provide a saved file.");
                    const filename = String(file.filename || item?.filename || "Terabox-File")
                        .replace(/[\\/:*?"<>|\r\n]+/g, "_")
                        .slice(0, 120);
                    const size = Number(file.size || 0);
                    const mimetype = getMimeType(filename);
                    const type = getMediaType(mimetype, size);
                    stream = fs.createReadStream(file.path);

                    const payload = {
                        [type]: stream,
                        mimetype,
                        fileName: filename,
                        ...(type !== "audio" ? { caption: filename } : {})
                    };
                    if (type === "audio") payload.ptt = false;
                    await sock.sendMessage(jid, payload, { quoted: message });
                } catch (error) {
                    await sendText("Failed: " + String(item?.filename || "Terabox file") +
                        "\n" + String(error?.message || error).slice(0, 250));
                } finally {
                    stream?.destroy();
                    await file?.remove?.();
                }
            }
            console.log("[SPIDER-MD] Terabox download completed.");
        } catch (error) {
            console.error("[SPIDER-MD] Terabox downloader failed:", error?.message || error);
            await sendText("Terabox download failed: " +
                String(error?.message || error).slice(0, 500));
        }
    }
};
