import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import webpmux from "node-webpmux";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { config } from "../config.js";

const AUDIO_STICKER_DURATION_SECONDS = 30;
const MAX_STICKER_BYTES = 1024 * 1024;
const MAX_AUDIO_BYTES = 1_000_000;
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
export const VIDEO_STICKER_PROFILES = [
    { fps: 8, size: 512, quality: 35 },
    { fps: 6, size: 384, quality: 30 },
    { fps: 4, size: 320, quality: 25 },
    { fps: 3, size: 256, quality: 20 },
    { fps: 2, size: 256, quality: 15 },
    { fps: 1, size: 256, quality: 10 }
];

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

export function buildVideoStickerArgs(inputPath, outputPath, profile = VIDEO_STICKER_PROFILES[0]) {
    return [
        "-y",
        "-stream_loop", "-1",
        "-i", inputPath,
        "-map", "0:v:0",
        "-t", String(AUDIO_STICKER_DURATION_SECONDS),
        "-vf",
        `fps=${profile.fps},` +
        `scale=${profile.size}:${profile.size}:force_original_aspect_ratio=decrease,` +
        `pad=${profile.size}:${profile.size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
        "-an",
        "-fps_mode", "passthrough",
        "-loop", "0",
        "-c:v", "libwebp",
        "-lossless", "0",
        "-q:v", String(profile.quality),
        "-compression_level", "6",
        "-preset", "picture",
        outputPath
    ];
}

async function createVideoStickerWithinLimit(inputPath, outputPath) {
    for (const profile of VIDEO_STICKER_PROFILES) {
        await runFFmpeg(buildVideoStickerArgs(inputPath, outputPath, profile));
        const { size } = await fs.stat(outputPath);
        if (size <= MAX_STICKER_BYTES) return profile;
    }

    throw new Error(
        "The 30-second animation cannot fit WhatsApp's 1 MB sticker limit, even at minimum quality."
    );
}

export function buildAudioStickerArgs(inputPath, outputPath) {
    return [
        "-y",
        "-stream_loop", "-1",
        "-i", inputPath,
        "-map", "0:a:0",
        "-vn",
        "-t", String(AUDIO_STICKER_DURATION_SECONDS),
        "-ac", "1",
        "-ar", "48000",
        "-c:a", "libopus",
        "-b:a", "48k",
        "-vbr", "on",
        "-compression_level", "10",
        "-application", "audio",
        "-frame_duration", "20",
        "-f", "ogg",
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

function buildStickerExif() {
    const metadata = Buffer.from(
        JSON.stringify({
            "sticker-pack-id": "spider-md-blix-xer",
            "sticker-pack-name": config.stickerPackName,
            "sticker-pack-publisher": config.stickerPackPublisher,
            emojis: ["🕷️"]
        }),
        "utf8"
    );

    const header = Buffer.from([
        0x49, 0x49, 0x2A, 0x00,
        0x08, 0x00, 0x00, 0x00,
        0x01, 0x00,
        0x41, 0x57,
        0x07, 0x00,
        0x00, 0x00,
        0x00, 0x00,
        0x16, 0x00,
        0x00, 0x00
    ]);

    header.writeUInt32LE(metadata.length, 14);
    return Buffer.concat([header, metadata]);
}

async function addStickerMetadata(inputPath, outputPath) {
    const sticker = new webpmux.Image();
    await sticker.load(inputPath);
    sticker.exif = buildStickerExif();
    await sticker.save(outputPath);

    const verification = new webpmux.Image();
    await verification.load(outputPath);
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
        console.error("[SPIDER-MD] Audio sticker reaction error:", error.message);
    }
}

async function sendText(sock, jid, message, text) {
    return sock.sendMessage(jid, { text }, { quoted: message });
}

export const audioSticker = {
    name: "as",
    aliases: ["asticker"],
    category: "CONVERTER",
    description: "Create a WhatsApp audio sticker from a video",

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
                path.join(os.tmpdir(), "spider-audio-sticker-")
            );

            const inputPath = path.join(tempDirectory, "input-video");
            const stickerPath = path.join(tempDirectory, "sticker.webp");
            const finalStickerPath = path.join(tempDirectory, "sticker-with-metadata.webp");
            const audioPath = path.join(tempDirectory, "sound.ogg");

            await fs.writeFile(inputPath, sourceBuffer);

            const conversions = await Promise.allSettled([
                createVideoStickerWithinLimit(inputPath, stickerPath),
                runFFmpeg(buildAudioStickerArgs(inputPath, audioPath))
            ]);
            const failedConversion = conversions.find((result) => result.status === "rejected");
            if (failedConversion) throw failedConversion.reason;

            await addStickerMetadata(stickerPath, finalStickerPath);

            const [stickerBuffer, audioBuffer] = await Promise.all([
                fs.readFile(finalStickerPath),
                fs.readFile(audioPath)
            ]);

            if (!stickerBuffer.length || stickerBuffer.length > MAX_STICKER_BYTES) {
                throw new Error("The generated sticker exceeds WhatsApp's 1 MB sticker limit.");
            }

            if (!audioBuffer.length || audioBuffer.length > MAX_AUDIO_BYTES) {
                throw new Error("The generated audio exceeds WhatsApp's 1 MB sound limit.");
            }

            await sock.sendMessage(
                jid,
                {
                    sticker: stickerBuffer,
                    sound: {
                        url: audioPath,
                        mimetype: "audio/ogg; codecs=opus"
                    }
                },
                { quoted: message }
            );

            await react(sock, message, "✅");

            console.log(
                `[SPIDER-MD] Audio sticker created | animation and audio: ${AUDIO_STICKER_DURATION_SECONDS}s`
            );
        } catch (error) {
            console.error("[SPIDER-MD] Audio sticker error:", error);
            await react(sock, message, "❌");
            await sendText(
                sock,
                jid,
                message,
                "_Could not create the audio sticker. Make sure the video contains an audio track and try a shorter video._"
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
