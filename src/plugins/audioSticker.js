import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { config } from "../config.js";

const MAX_VIDEO_SECONDS = 30;
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;

function runFFmpeg(args) {
    return new Promise((resolve, reject) => {
        const child = spawn(config.ffmpegPath, args, {
            stdio: ["ignore", "ignore", "pipe"]
        });

        let stderr = "";

        child.stderr.on("data", (chunk) => {
            stderr += chunk.toString();
            if (stderr.length > 12000) stderr = stderr.slice(-12000);
        });

        child.on("error", (error) => {
            reject(new Error(
                error.code === "ENOENT"
                    ? "FFmpeg is missing. Install it using: pkg install ffmpeg"
                    : error.message
            ));
        });

        child.on("close", (code) => {
            if (code === 0) return resolve();
            reject(new Error(stderr.trim() || `FFmpeg exited with code ${code}.`));
        });
    });
}

export function buildVideoMessageArgs(inputPath, outputPath) {
    return [
        "-y",
        "-i", inputPath,
        "-map", "0:v:0",
        "-map", "0:a:0",
        "-t", String(MAX_VIDEO_SECONDS),
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "23",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "128k",
        "-ar", "48000",
        "-movflags", "+faststart",
        "-max_muxing_queue_size", "1024",
        outputPath
    ];
}

function unwrapMedia(content) {
    let current = content;

    for (let i = 0; i < 10 && current; i++) {
        if (
            current.viewOnceMessage ||
            current.viewOnceMessageV2 ||
            current.viewOnceMessageV2Extension
        ) {
            return { content: current, viewOnce: true };
        }

        const wrapped =
            current.ephemeralMessage?.message ||
            current.documentWithCaptionMessage?.message;

        if (!wrapped) break;
        current = wrapped;
    }

    return { content: current || {}, viewOnce: false };
}

function getVideoDetails(content) {
    const { content: current, viewOnce } = unwrapMedia(content);
    if (viewOnce) return { viewOnce: true };

    if (current.videoMessage) return { type: "video" };

    const mime = String(current.documentMessage?.mimetype || "").toLowerCase();
    if (mime.startsWith("video/")) return { type: "video" };

    return null;
}

async function downloadVideo(sock, message, content, key) {
    const { content: unwrapped } = unwrapMedia(content);

    return downloadMediaMessage(
        { key, message: unwrapped },
        "buffer",
        {},
        { reuploadRequest: sock.updateMediaMessage }
    );
}

async function react(sock, message, text) {
    try {
        await sock.sendMessage(message.key.remoteJid, {
            react: { text, key: message.key }
        });
    } catch (error) {
        console.error("[SPIDER-MD] Video clip reaction error:", error.message);
    }
}

async function sendText(sock, jid, message, text) {
    return sock.sendMessage(jid, { text }, { quoted: message });
}

export const audioSticker = {
    name: "as",
    aliases: ["asticker"],
    category: "CONVERTER",
    description: "Create a video clip with audio (up to 30 seconds)",

    async execute(sock, message) {
        const jid = message?.key?.remoteJid;
        if (!jid) return;

        const direct = unwrapMedia(message.message || {});
        const context =
            direct.content?.extendedTextMessage?.contextInfo ||
            direct.content?.videoMessage?.contextInfo ||
            direct.content?.documentMessage?.contextInfo;

        const quoted = context?.quotedMessage;
        const source = quoted || direct.content;
        const details = getVideoDetails(source);

        if (details?.viewOnce) {
            return sendText(
                sock,
                jid,
                message,
                "_View-once media is not supported. Please share a normal video._"
            );
        }

        if (!details?.type || (quoted && !context?.stanzaId)) {
            return sendText(
                sock,
                jid,
                message,
                "_Reply to a video that contains audio, or send a video with .as as its caption._"
            );
        }

        const mediaKey = quoted
            ? {
                remoteJid: jid,
                id: context.stanzaId,
                fromMe: !context.participant,
                ...(context.participant ? { participant: context.participant } : {})
            }
            : message.key;

        let tempDirectory;

        try {
            await react(sock, message, "⏫");

            const sourceBuffer = await downloadVideo(
                sock,
                message,
                source,
                mediaKey
            );

            if (!Buffer.isBuffer(sourceBuffer) || sourceBuffer.length === 0) {
                throw new Error("The video could not be downloaded.");
            }

            if (sourceBuffer.length > MAX_SOURCE_BYTES) {
                throw new Error("The video is too large to process.");
            }

            tempDirectory = await fs.mkdtemp(
                path.join(os.tmpdir(), "spider-video-clip-")
            );

            const inputPath = path.join(tempDirectory, "input-video");
            const outputPath = path.join(tempDirectory, "video-with-audio.mp4");

            await fs.writeFile(inputPath, sourceBuffer);
            await runFFmpeg(buildVideoMessageArgs(inputPath, outputPath));

            const videoBuffer = await fs.readFile(outputPath);
            if (!videoBuffer.length) {
                throw new Error("The converted video is empty.");
            }

            await sock.sendMessage(
                jid,
                {
                    video: videoBuffer,
                    mimetype: "video/mp4"
                },
                { quoted: message }
            );

            await react(sock, message, "✅");

            console.log(
                `[SPIDER-MD] Video clip created | video and audio: up to ${MAX_VIDEO_SECONDS}s`
            );
        } catch (error) {
            console.error("[SPIDER-MD] Video clip error:", error);
            await react(sock, message, "❌");
            await sendText(
                sock,
                jid,
                message,
                "_Could not create the video clip. Make sure the video contains an audio track and try again._"
            );
        } finally {
            if (tempDirectory) {
                await fs.rm(tempDirectory, {
                    recursive: true,
                    force: true
                }).catch(() => {});
            }
        }
    }
};
