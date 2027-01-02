import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_ITEMS = 10;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const VIDEO_TYPES = new Map([
    [".mp4", "video/mp4"],
    [".mov", "video/quicktime"],
    [".webm", "video/webm"]
]);
const IMAGE_TYPES = new Map([
    [".jpg", "image/jpeg"],
    [".jpeg", "image/jpeg"],
    [".png", "image/png"],
    [".webp", "image/webp"]
]);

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

function extractText(content) {
    const current = unwrap(content);
    return (
        current.conversation ||
        current.extendedTextMessage?.text ||
        current.imageMessage?.caption ||
        current.videoMessage?.caption ||
        current.documentMessage?.caption ||
        ""
    ).trim();
}

function getQuotedText(message) {
    const current = unwrap(message?.message);
    const context =
        current.extendedTextMessage?.contextInfo ||
        current.imageMessage?.contextInfo ||
        current.videoMessage?.contextInfo ||
        current.documentMessage?.contextInfo;
    return extractText(context?.quotedMessage);
}

function normalizeInstagramUrl(value) {
    const match = String(value || "").match(
        /https?:\\/\\/(?:www\\.|m\\.)?(?:instagram\\.com|instagr\\.am)\\/[^\\s<>'"]+/i
    );
    if (!match) return null;

    const cleaned = match[0].replace(/[)\\]\\.,!?>]+$/, "");
    try {
        const url = new URL(cleaned);
        const host = url.hostname.toLowerCase().replace(/^www\\./, "");
        if (!["instagram.com", "m.instagram.com", "instagr.am"].includes(host)) return null;
        if (!/^\\/(?:p|reel|reels|tv)\\//i.test(url.pathname)) return null;
        return cleaned;
    } catch {
        return null;
    }
}

async function react(sock, message, emoji) {
    await sock.sendMessage(message.key.remoteJid, {
        react: { text: emoji, key: message.key }
    }).catch(() => {});
}

export const insta = {
    name: "insta",
    aliases: ["instagram", "ig", "igdl", "reel", "reels"],
    category: "DOWNLOAD",
    description: "Download public Instagram posts and reels",

    async execute(sock, message, args) {
        const jid = message?.key?.remoteJid;
        if (!jid) return;

        const raw = args.join(" ").trim() || getQuotedText(message);
        const url = normalizeInstagramUrl(raw);
        if (!url) {
            return sock.sendMessage(jid, {
                text: "Please provide a public Instagram post, reel, or carousel URL."
            }, { quoted: message });
        }

        let directory;
        try {
            await react(sock, message, "⬇️");
            directory = await fs.mkdtemp(path.join(os.tmpdir(), "spider-instagram-"));
            const output = path.join(directory, "media_%(autonumber)03d.%(ext)s");

            await execFileAsync("yt-dlp", [
                "--no-warnings",
                "--no-progress",
                "--js-runtimes", "deno",
                "--yes-playlist",
                "--playlist-end", String(MAX_ITEMS),
                "--output", output,
                url
            ], {
                timeout: 180000,
                maxBuffer: 8 * 1024 * 1024,
                windowsHide: true
            });

            const names = (await fs.readdir(directory))
                .filter(name => !name.endsWith(".part") && !name.endsWith(".json"))
                .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

            let sent = 0;
            for (const name of names) {
                if (sent >= MAX_ITEMS) break;
                const filePath = path.join(directory, name);
                const extension = path.extname(name).toLowerCase();
                const videoMime = VIDEO_TYPES.get(extension);
                const imageMime = IMAGE_TYPES.get(extension);
                if (!videoMime && !imageMime) continue;

                const info = await fs.stat(filePath);
                if (!info.isFile() || info.size <= 0) continue;
                if (info.size > MAX_FILE_BYTES) {
                    console.warn("[SPIDER-MD] Skipping oversized Instagram item:", name, info.size);
                    continue;
                }

                const buffer = await fs.readFile(filePath);
                if (videoMime) {
                    await sock.sendMessage(jid, {
                        video: buffer,
                        mimetype: videoMime,
                        fileName: name,
                        caption: sent === 0 ? "*Downloaded by SPIDER-MD*" : undefined
                    }, { quoted: message });
                } else {
                    await sock.sendMessage(jid, {
                        image: buffer,
                        mimetype: imageMime,
                        caption: sent === 0 ? "*Downloaded by SPIDER-MD*" : undefined
                    }, { quoted: message });
                }
                sent++;
            }

            if (!sent) throw new Error("No supported media was downloaded. The post may be private, restricted, or unavailable.");
            await react(sock, message, "✅");
            console.log("[SPIDER-MD] Instagram download completed:", sent, "item(s)");
        } catch (error) {
            console.error("[SPIDER-MD] Instagram download error:", error);
            await react(sock, message, "❌");
            await sock.sendMessage(jid, {
                text: "Instagram download failed: " + String(error?.stderr || error?.message || error).slice(0, 700)
            }, { quoted: message });
        } finally {
            if (directory) await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
        }
    }
};
