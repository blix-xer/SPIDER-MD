import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const execFileAsync = promisify(execFile);

const MAX_VIDEO_SIZE = 64 * 1024 * 1024;
const PENDING_TIME = 3 * 60 * 1000;
const pendingSelections = new Map();

function getContextInfo(message) {
    let content = message?.message;

    if (!content) return null;

    for (let i = 0; i < 10; i++) {
        const wrapped =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;

        if (!wrapped) break;
        content = wrapped;
    }

    return (
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo ||
        null
    );
}

function getSender(message) {
    return (
        message?.key?.participant ||
        message?.key?.remoteJid ||
        ""
    );
}

function getPendingKey(message) {
    const jid = message?.key?.remoteJid;
    const stanzaId = getContextInfo(message)?.stanzaId;

    if (!jid || !stanzaId) return null;

    return `${jid}:${stanzaId}`;
}

function cleanName(value) {
    return String(value || "SPIDER-MD")
        .replace(/[^\w\s.-]/g, "")
        .trim()
        .slice(0, 90) || "SPIDER-MD";
}

function extractYouTubeUrl(input) {
    const match = String(input || "").match(
        /https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\/[^\s]+/i
    );

    if (!match) return null;

    try {
        const url = new URL(match[0]);
        const host = url.hostname.toLowerCase();

        if (
            ![
                "youtube.com",
                "www.youtube.com",
                "m.youtube.com",
                "music.youtube.com",
                "youtu.be",
                "www.youtu.be"
            ].includes(host)
        ) {
            return null;
        }

        let id = null;

        if (host.endsWith("youtu.be")) {
            id = url.pathname.split("/").filter(Boolean)[0];
        } else if (url.pathname === "/watch") {
            id = url.searchParams.get("v");
        } else {
            id = url.pathname.match(
                /^\/(?:shorts|live|embed|v)\/([\w-]{11})/
            )?.[1];
        }

        if (!/^[\w-]{11}$/.test(id || "")) return null;

        return `https://www.youtube.com/watch?v=${id}`;
    } catch {
        return null;
    }
}

async function runYtDlp(args, timeout = 60000) {
    return execFileAsync(
        "yt-dlp",
        [
            "--no-warnings",
            "--no-playlist",
            "--js-runtimes",
            "node",
            ...args
        ],
        {
            timeout,
            maxBuffer: 16 * 1024 * 1024
        }
    );
}

function formatYtDlpError(error) {
    const detail = String(
        error?.stderr || error?.message || "Unknown error"
    ).trim();

    if (/sign in to confirm.*not a bot|LOGIN_REQUIRED/i.test(detail)) {
        return "YouTube is rejecting requests from the bot's hosting IP with its anti-bot check. SPIDER-MD now uses a newer yt-dlp release, but this can still happen if the hosting IP is restricted. Please try again later.";
    }

    return detail.split("\n").slice(-5).join(" ");
}

async function searchYouTube(query) {
    const { stdout } = await runYtDlp(
        [
            "--dump-single-json",
            "--flat-playlist",
            "--playlist-end",
            "1",
            `ytsearch1:${query}`
        ],
        60000
    );

    const data = JSON.parse(stdout);
    const video = data.entries?.[0] || data;

    if (!video) {
        throw new Error("No YouTube video found.");
    }

    const id =
        video.id ||
        video.videoId ||
        video.url?.match(/(?:v=|youtu\.be\/)([\w-]{11})/)?.[1];

    if (!/^[\w-]{11}$/.test(id || "")) {
        throw new Error("YouTube search returned an invalid video.");
    }

    return `https://www.youtube.com/watch?v=${id}`;
}

async function getVideoInfo(url) {
    const { stdout } = await runYtDlp(
        [
            "--dump-single-json",
            url
        ],
        90000
    );

    const info = JSON.parse(stdout);

    if (!info?.id || !Array.isArray(info.formats)) {
        throw new Error("YouTube did not provide video format information.");
    }

    const heights = [
        ...new Set(
            info.formats
                .filter(format =>
                    format.vcodec &&
                    format.vcodec !== "none" &&
                    Number.isFinite(Number(format.height))
                )
                .map(format => Number(format.height))
                .filter(height => height > 0 && height <= 1080)
        )
    ]
        .sort((a, b) => b - a)
        .slice(0, 5);

    if (!heights.length) {
        throw new Error("No supported video qualities were found.");
    }

    return {
        id: info.id,
        title: info.title || "YouTube Video",
        duration: info.duration_string || "Unknown",
        url,
        heights
    };
}

async function downloadVideo(video, height, directory) {
    const output = path.join(directory, "video.%(ext)s");

    const format =
        `bestvideo[height<=${height}]+bestaudio/` +
        `best[height<=${height}]`;

    try {
        await runYtDlp(
            [
                "--format",
                format,
                "--merge-output-format",
                "mp4",
                "--remux-video",
                "mp4",
                "--max-filesize",
                "64M",
                "--no-part",
                "--output",
                output,
                video.url
            ],
            240000
        );
    } catch (error) {
        throw new Error(`Video download failed: ${formatYtDlpError(error)}`);
    }

    const files = await fs.readdir(directory);

    const videoFile = files.find(file =>
        file.toLowerCase().endsWith(".mp4")
    );

    if (!videoFile) {
        throw new Error("yt-dlp did not produce an MP4 video.");
    }

    const videoPath = path.join(directory, videoFile);
    const stat = await fs.stat(videoPath);

    if (!stat.size) {
        throw new Error("Downloaded video is empty.");
    }

    if (stat.size > MAX_VIDEO_SIZE) {
        throw new Error("Video exceeds the 64 MB WhatsApp limit.");
    }

    return {
        path: videoPath,
        size: stat.size
    };
}

async function performDownload(sock, message, item, height) {
    const jid = message.key.remoteJid;
    let directory;

    const reply = text =>
        sock.sendMessage(
            jid,
            { text },
            { quoted: message }
        );

    try {
        await reply(
            `⬇️ Downloading ${item.title} (${height}p)...`
        );

        directory = await fs.mkdtemp(
            path.join(os.tmpdir(), "spider-ytv-")
        );

        const downloaded = await downloadVideo(
            item,
            height,
            directory
        );

        const buffer = await fs.readFile(downloaded.path);

        await sock.sendMessage(
            jid,
            {
                video: buffer,
                mimetype: "video/mp4",
                fileName: `${cleanName(item.title)}.mp4`,
                caption: "*_MADE BY SPIDER-MD_*�"
            },
            { quoted: message }
        );

        console.log(
            `[SPIDER-MD] YTV completed: ${item.title} | ${height}p | ${downloaded.size} bytes`
        );

    } catch (error) {
        console.error("[SPIDER-MD] YTV download error:", error);

        await reply(
            `❌ YTV failed:\n${formatYtDlpError(error)}`
        );

    } finally {
        if (directory) {
            await fs.rm(directory, {
                recursive: true,
                force: true
            }).catch(() => {});
        }
    }
}

export const ytv = {
    name: "ytv",
    aliases: ["ytvideo"],
    category: "DOWNLOAD",
    description: "Download YouTube videos from links or search",

    hasPendingReply(message) {
        const key = getPendingKey(message);
        const item = key ? pendingSelections.get(key) : null;

        if (!item) return false;

        if (Date.now() > item.expires) {
            pendingSelections.delete(key);
            return false;
        }

        return true;
    },

    async handleReply(sock, message, text) {
        const context = getContextInfo(message);

        if (!context?.stanzaId || !context?.quotedMessage) {
            return false;
        }

        const key = getPendingKey(message);
        if (!key) return false;

        const item = pendingSelections.get(key);
        if (!item || item.processing) return false;

        if (getSender(message) !== item.sender) {
            return false;
        }

        if (Date.now() > item.expires) {
            pendingSelections.delete(key);

            await sock.sendMessage(
                message.key.remoteJid,
                {
                    text: "This YTV quality selection has expired. Please search again."
                },
                { quoted: message }
            );

            return true;
        }

        const choice = String(text || "").trim();

        if (!/^\d+$/.test(choice)) {
            return false;
        }

        const index = Number(choice) - 1;

        if (index < 0 || index >= item.heights.length) {
            await sock.sendMessage(
                message.key.remoteJid,
                {
                    text: `Please reply with a number from 1 to ${item.heights.length}.`
                },
                { quoted: message }
            );

            return true;
        }

        item.processing = true;
        pendingSelections.delete(key);

        await performDownload(
            sock,
            message,
            item.video,
            item.heights[index]
        );

        return true;
    },

    async execute(sock, message, args) {
        const jid = message.key.remoteJid;
        const input = Array.isArray(args)
            ? args.join(" ").trim()
            : String(args || "").trim();

        const sendText = text =>
            sock.sendMessage(
                jid,
                { text },
                { quoted: message }
            );

        if (!input) {
            return sendText(
                "Give a YouTube video URL or search query.\n\nExample:\n.ytv Alan Walker Faded"
            );
        }

        let status;

        try {
            status = await sendText("🔎 Searching YouTube...");

            let videoUrl = extractYouTubeUrl(input);

            if (!videoUrl) {
                videoUrl = await searchYouTube(input);
            }

            const video = await getVideoInfo(videoUrl);

            const menu = [
                `*YOUTUBE VIDEO*`,
                "",
                `*Title:* ${video.title}`,
                `*Duration:* ${video.duration}`,
                "",
                "*AVAILABLE QUALITIES*",
                "",
                ...video.heights.map(
                    (height, index) =>
                        `${index + 1}. ${height}p`
                ),
                "",
                "Reply to this message with a quality number.",
                `Selection expires in ${Math.round(PENDING_TIME / 60000)} minutes.`
            ].join("\n");

            const menuMessage = await sock.sendMessage(
                jid,
                { text: menu },
                { quoted: message }
            );

            if (!menuMessage?.key?.id) {
                throw new Error("Could not create the quality selection menu.");
            }

            const key = `${jid}:${menuMessage.key.id}`;

            pendingSelections.set(key, {
                video,
                heights: video.heights,
                sender: getSender(message),
                expires: Date.now() + PENDING_TIME,
                processing: false
            });

            console.log(
                `[SPIDER-MD] YTV selection created: ${video.title}`
            );

        } catch (error) {
            console.error("[SPIDER-MD] YTV error:", error);

            await sendText(
                `❌ YTV failed:\n${formatYtDlpError(error)}`
            );
        }
    }
};