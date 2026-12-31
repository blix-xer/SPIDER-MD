/**
 * SPIDER-MD external plugin: Audio tools
 *
 * Publish this file as a public GitHub Gist, then install with:
 * .plugin "https://gist.github.com/OWNER/GIST_ID"
 *
 * Commands are reply-to-audio effects. The .ae command uses the
 * SPIDER-API enhancement pipeline; the remaining commands use FFmpeg effects.
 */

import { downloadMediaMessage } from "@whiskeysockets/baileys";

const API_URL = "https://spider-api-6414.onrender.com";
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const COMMANDS = [
    "bass", "slow", "slowmo", "blown", "deep", "volume", "fast", "fat",
    "nightcore", "reverse", "squirrel", "echo", "whisper",
    "tremolo", "pitch", "underwater", "distort", "reverb",
    "robot", "chipmunk"
];
const activeJobs = new Set();

function unwrap(content) {
    for (let i = 0; i < 10; i++) {
        const wrapped =
            content?.ephemeralMessage?.message ||
            content?.viewOnceMessage?.message ||
            content?.viewOnceMessageV2?.message ||
            content?.viewOnceMessageV2Extension?.message ||
            content?.documentWithCaptionMessage?.message;

        if (!wrapped) break;
        content = wrapped;
    }

    return content;
}

function findQuotedAudio(message) {
    const current = unwrap(message.message);
    const context =
        current?.extendedTextMessage?.contextInfo ||
        current?.imageMessage?.contextInfo ||
        current?.videoMessage?.contextInfo ||
        current?.audioMessage?.contextInfo;

    const quotedMessage = context?.quotedMessage;
    if (!quotedMessage) return null;

    const quoted = {
        key: {
            remoteJid: message.key.remoteJid,
            id: context.stanzaId,
            participant: context.participant || context.participantAlt,
            fromMe: false
        },
        message: quotedMessage
    };

    return unwrap(quoted.message)?.audioMessage ? quoted : null;
}

export default {
    name: "ae",
    aliases: COMMANDS,
    category: "AUDIO",
    description: "Enhance audio or apply an individual audio effect",

    async execute(sock, message, args, context = {}) {
        const jid = message.key.remoteJid;
        const command = String(context.command || "ae").toLowerCase();
        const effect = command === "slowmo" ? "slow" : command;
        const reply = text =>
            sock.sendMessage(jid, { text }, { quoted: message });

        const audioMessage = findQuotedAudio(message);
        if (!audioMessage) {
            return reply(`Reply to an audio message with .${command}.`);
        }

        if (activeJobs.has(jid)) {
            return reply("An audio job is already running in this chat. Please wait.");
        }

        activeJobs.add(jid);
        await reply(command === "ae"
            ? "𝗔𝗨𝗗𝗜𝗢 𝗘𝗡𝗛𝗔𝗡𝗖𝗜𝗡𝗚...."
            : `𝗔𝗨𝗗𝗜𝗢 𝗘𝗙𝗙𝗘𝗖𝗧: ${command.toUpperCase()}....`);

        void (async () => {
            try {
                const audio = unwrap(audioMessage.message)?.audioMessage;
                const buffer = await downloadMediaMessage(
                    audioMessage,
                    "buffer",
                    {}
                );

                if (!buffer?.length) {
                    throw new Error("Unable to download the replied audio.");
                }

                if (buffer.length > MAX_UPLOAD_BYTES) {
                    throw new Error("Audio exceeds the 50 MB upload limit.");
                }

                const form = new FormData();
                form.append(
                    "media",
                    new Blob([buffer], {
                        type: audio?.mimetype || "audio/ogg"
                    }),
                    "spider-audio-input"
                );

                const endpoint = command === "ae"
                    ? "/api/public/audio/enhance"
                    : "/api/public/audio/effect";

                if (command !== "ae") {
                    form.append("effect", effect);
                }

                const response = await fetch(API_URL + endpoint, {
                    method: "POST",
                    body: form,
                    signal: AbortSignal.timeout(180000)
                });

                if (!response.ok) {
                    let reason = "Audio processing failed.";
                    try {
                        const result = await response.json();
                        reason = result.error || reason;
                    } catch {}
                    throw new Error(reason);
                }

                const contentType = response.headers.get("content-type") || "";
                if (!contentType.includes("audio/")) {
                    throw new Error("SPIDER-API did not return an audio file.");
                }

                const processed = Buffer.from(await response.arrayBuffer());
                if (!processed.length) {
                    throw new Error("The processed audio file is empty.");
                }

                await sock.sendMessage(
                    jid,
                    {
                        audio: processed,
                        mimetype: "audio/mpeg",
                        fileName: `SPIDER-MD-${command.toUpperCase()}.mp3`,
                        ptt: false
                    },
                    { quoted: message }
                );
            } catch (error) {
                console.error(`[SPIDER-MD] Audio command .${command} failed:`, error);
                try {
                    await reply(
                        `Audio processing failed: ${error?.message || "Unknown error."}`
                    );
                } catch (replyError) {
                    console.error(
                        "[SPIDER-MD] Audio error reply failed:",
                        replyError?.message || replyError
                    );
                }
            } finally {
                activeJobs.delete(jid);
            }
        })();
    }
};
