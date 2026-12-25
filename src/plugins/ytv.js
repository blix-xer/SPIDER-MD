import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const execFileAsync = promisify(execFile);

const MAX_VIDEO_SIZE = 64 * 1024 * 1024;
const PENDING_TIME = 3 * 60 * 1000;
const pendingSelections = new Map();

const Y2MATE_API = "https://cnv.cx/v2";
const Y2MATE_HEADERS = {
    "user-agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36",
    origin: "https://iframe.y2meta-uk.com",
    referer: "https://iframe.y2meta-uk.com/"
};
const MP3_QUALITIES = ["320", "256", "128"];
const MAX_AUDIO_SIZE = 50 * 1024 * 1024;

function getVideoId(input) {
    const value = String(input || "").trim();
    if (/^[\w-]{11}$/.test(value)) return value;

    const match = value.match(
        /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:\S*&)?v=|shorts\/|embed\/|live\/|v\/))([\w-]{11})/
    );

    if (!match) throw new Error("Invalid YouTube URL.");
    return match[1];
}

async function getY2mateJson(url, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: { ...Y2MATE_HEADERS, ...(options.headers || {}) },
        signal: AbortSignal.timeout(90000)
    });

    const body = await response.text();
    let data;

    try {
        data = JSON.parse(body);
    } catch {
        throw new Error(`HTTP ${response.status}: converter returned an invalid response.`);
    }

    if (!response.ok || data.error) {
        throw new Error(
            data.errorMsg || data.message || `Converter HTTP ${response.status}`
        );
    }

    return data;
}

async function getYouTubeTitle(id) {
    try {
        const url =
            `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`;
        const response = await fetch(url, {
            signal: AbortSignal.timeout(15000)
        });

        if (!response.ok) return id;

        const data = await response.json();
        return data.title || id;
    } catch {
        return id;
    }
}

async function convertYouTubeToMp3(input, quality = "128") {
    const selectedQuality = String(quality);

    if (!MP3_QUALITIES.includes(selectedQuality)) {
        throw new Error(
            `MP3 quality must be one of: ${MP3_QUALITIES.join(", ")}.`
        );
    }

    const id = getVideoId(input);
    const keyData = await getY2mateJson(
        `${Y2MATE_API}/sanity/key?id=${encodeURIComponent(id)}`
    );

    if (!keyData.key) {
        throw new Error("The converter did not return an access key.");
    }

    const [converted, title] = await Promise.all([
        getY2mateJson(`${Y2MATE_API}/converter`, {
            method: "POST",
            headers: {
                key: keyData.key,
                "content-type": "application/x-www-form-urlencoded"
            },
            body: new URLSearchParams({
                link: `https://youtu.be/${id}`,
                format: "mp3",
                audioBitrate: selectedQuality,
                videoQuality: "720",
                filenameStyle: "pretty",
                vCodec: "h264"
            }).toString()
        }),
        getYouTubeTitle(id)
    ]);

    if (typeof converted.url !== "string" || !converted.url) {
        throw new Error("The converter did not return an audio URL.");
    }

    const downloadUrl = new URL(converted.url);

    if (downloadUrl.protocol !== "https:") {
        throw new Error("The converter returned an unsafe download URL.");
    }

    return {
        id,
        title,
        url: downloadUrl.href,
        filename: converted.filename || `${cleanName(title)}.mp3`,
        quality: selectedQuality
    };
}

async function downloadConvertedAudio(url) {
    const response = await fetch(url, {
        headers: { "user-agent": Y2MATE_HEADERS["user-agent"] },
        signal: AbortSignal.timeout(120000)
    });

    if (!response.ok || !response.body) {
        throw new Error(`Audio download failed: HTTP ${response.status}.`);
    }

    const declaredSize = Number(response.headers.get("content-length") || 0);

    if (declaredSize > MAX_AUDIO_SIZE) {
        throw new Error("Audio exceeds the 50 MB WhatsApp limit.");
    }

    const chunks = [];
    let total = 0;

    for await (const chunk of response.body) {
        const part = Buffer.from(chunk);
        total += part.length;

        if (total > MAX_AUDIO_SIZE) {
            throw new Error("Audio exceeds the 50 MB WhatsApp limit.");
        }

        chunks.push(part);
    }

    if (!total) throw new Error("The converter returned an empty audio file.");

    return Buffer.concat(chunks, total);
}

async function sendYouTubeMp3(sock, message, input, quality) {
    const jid = message.key.remoteJid;
    const reply = text =>
        sock.sendMessage(jid, { text }, { quoted: message });

    try {
        await reply("🎵 Preparing YouTube audio...");

        const converted = await convertYouTubeToMp3(input, quality);
        const audio = await downloadConvertedAudio(converted.url);

        await sock.sendMessage(
            jid,
            {
                audio,
                mimetype: "audio/mpeg",
                fileName: `${cleanName(converted.title)}.mp3`,
                ptt: false
            },
            { quoted: message }
        );

        console.log(
            `[SPIDER-MD] YTV MP3 completed: ${converted.title} | ${converted.quality} kbps | ${audio.length} bytes`
        );
    } catch (error) {
        console.error("[SPIDER-MD] YTV MP3 error:", error);
        await reply(`❌ YTV MP3 failed:\n${error.message || "Unknown error"}`);
    }
}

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
        const detail = String(
            error.stderr || error.message || "Unknown error"
        )
            .trim()
            .split("\n")
            .slice(-5)
            .join(" ");

        throw new Error(`Video download failed: ${detail}`);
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
            `❌ YTV failed:\n${error.message || "Unknown error"}`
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
    description: "Download YouTube videos or convert YouTube links to MP3",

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

        // Audio mode: .ytv mp3 <YouTube URL> [128|256|320]
        // Also accepts: .ytv <YouTube URL> mp3 [128|256|320]
        const audioMode = String(args?.[0] || "").toLowerCase() === "mp3"
            ? { input: args.slice(1, 2).join(" ").trim(), quality: args[2] || "128" }
            : String(args?.[1] || "").toLowerCase() === "mp3"
                ? { input: args[0] || "", quality: args[2] || "128" }
                : null;

        if (audioMode) {
            if (!audioMode.input) {
                return sendText(
                    "Give a YouTube URL for MP3 conversion.\\n\\nExample:\\n.ytv mp3 https://youtu.be/VIDEO_ID 128"
                );
            }

            return sendYouTubeMp3(
                sock,
                message,
                audioMode.input,
                audioMode.quality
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
                `❌ YTV failed:\n${error.message || "Unknown error"}`
            );
        }
    }
};