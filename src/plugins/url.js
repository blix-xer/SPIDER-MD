import path from "node:path";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import {
    SPIDER_API_URL,
    SPIDER_API_KEY
} from "../spiderApiConfig.js";

function unwrapMessage(message) {
    let content = message;

    while (content) {
        if (content.ephemeralMessage?.message) {
            content = content.ephemeralMessage.message;
        } else if (content.viewOnceMessage?.message) {
            content = content.viewOnceMessage.message;
        } else if (content.viewOnceMessageV2?.message) {
            content = content.viewOnceMessageV2.message;
        } else if (content.viewOnceMessageV2Extension?.message) {
            content = content.viewOnceMessageV2Extension.message;
        } else if (content.documentWithCaptionMessage?.message) {
            content = content.documentWithCaptionMessage.message;
        } else {
            break;
        }
    }

    return content || {};
}


function getFileExtension(mime, filename, fallback = "bin") {
    const ext = path.extname(filename || "").toLowerCase();
    if (/^\.[a-z0-9]{1,8}$/.test(ext)) return ext.slice(1);

    const map = {
        "image/jpeg":"jpg", "image/png":"png", "image/webp":"webp", "image/gif":"gif",
        "video/mp4":"mp4", "video/webm":"webm", "video/quicktime":"mov", "video/x-matroska":"mkv",
        "audio/mpeg":"mp3", "audio/mp4":"m4a", "audio/aac":"aac", "audio/wav":"wav",
        "audio/x-wav":"wav", "audio/ogg":"ogg", "audio/webm":"weba", "audio/flac":"flac",
        "application/pdf":"pdf", "text/plain":"txt", "text/csv":"csv", "application/rtf":"rtf",
        "application/msword":"doc",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document":"docx",
        "application/vnd.ms-excel":"xls",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":"xlsx",
        "application/vnd.ms-powerpoint":"ppt",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation":"pptx",
        "application/zip":"zip", "application/json":"json",
        "application/vnd.oasis.opendocument.text":"odt",
        "application/vnd.oasis.opendocument.spreadsheet":"ods",
        "application/vnd.oasis.opendocument.presentation":"odp",
        "application/epub+zip":"epub", "application/x-7z-compressed":"7z",
        "application/x-rar-compressed":"rar", "application/gzip":"gz", "application/x-tar":"tar"
    };
    return map[mime] || fallback;
}

function safeFilename(value, fallback) {
    const base = path.basename(String(value || fallback || "file"));
    const cleaned = base.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 120);
    return cleaned || fallback || "file.bin";
}

function getMediaDetails(message) {
    const content = unwrapMessage(message);
    for (const [key, value] of Object.entries(content)) {
        if (!value || typeof value !== "object") continue;

        if (key === "imageMessage") {
            const mime = value.mimetype || "image/jpeg";
            return { mime, filename: `image.${getFileExtension(mime, "", "jpg")}` };
        }
        if (key === "videoMessage") {
            const mime = value.mimetype || "video/mp4";
            return { mime, filename: `video.${getFileExtension(mime, "", "mp4")}` };
        }
        if (key === "audioMessage") {
            const mime = value.mimetype || "audio/ogg";
            return { mime, filename: `audio.${getFileExtension(mime, "", "ogg")}` };
        }
        if (key === "stickerMessage") {
            return { mime: "image/webp", filename: "sticker.webp" };
        }
        if (key === "documentMessage") {
            const mime = value.mimetype || "application/octet-stream";
            const filename = safeFilename(value.fileName, `document.${getFileExtension(mime)}`);
            return {
                mime,
                filename: filename.includes(".")
                    ? filename
                    : `${filename}.${getFileExtension(mime)}`
            };
        }
    }
    return null;
}

export const urlPlugin = {
    name: "url",
    aliases: [],
    category: "TOOLS",
    description: "Upload replied media or documents without changing their original format and generate a public URL.",

    async execute(sock, message) {
        const jid = message.key.remoteJid;
        const context =
            message.message?.extendedTextMessage?.contextInfo;

        if (!context?.quotedMessage || !context?.stanzaId) {
            return sock.sendMessage(jid, {
                text: "Reply to an image, video, audio, sticker or document with .url"
            }, { quoted: message });
        }

        if (!SPIDER_API_KEY) {
            return sock.sendMessage(jid, {
                text: "SPIDER-API key is not configured."
            }, { quoted: message });
        }

        const details = getMediaDetails(context.quotedMessage);

        if (!details) {
            return sock.sendMessage(jid, {
                text: "Unsupported file. Reply to an image, video, audio, sticker or document with .url"
            }, { quoted: message });
        }

        const quotedKey = {
            remoteJid: jid,
            id: context.stanzaId,
            fromMe: !context.participant,
            ...(context.participant
                ? { participant: context.participant }
                : {})
        };

        try {
            const mediaBuffer = await downloadMediaMessage(
                {
                    key: quotedKey,
                    message: context.quotedMessage
                },
                "buffer",
                {},
                {
                    reuploadRequest: sock.updateMediaMessage
                }
            );

            if (!mediaBuffer?.length) {
                throw new Error("Could not download the quoted file.");
            }

            const form = new FormData();
            form.append(
                "media",
                new Blob([mediaBuffer], { type: details.mime }),
                details.filename
            );

            const response = await fetch(
                `${SPIDER_API_URL}/api/url/upload`,
                {
                    method: "POST",
                    headers: {
                        "x-api-key": SPIDER_API_KEY
                    },
                    body: form,
                    signal: AbortSignal.timeout(180000)
                }
            );

            let result;
            try {
                result = await response.json();
            } catch {
                throw new Error("SPIDER-API returned an invalid response.");
            }

            if (!response.ok || !result.status || !result.url) {
                throw new Error(
                    result.error || `Upload failed (${response.status}).`
                );
            }

            await sock.sendMessage(jid, {
                text: result.url
            }, { quoted: message });

        } catch (error) {
            console.error("[SPIDER-MD URL]", error);

            await sock.sendMessage(jid, {
                text: `URL upload failed: ${error.message}`
            }, { quoted: message });
        }
    }
};
