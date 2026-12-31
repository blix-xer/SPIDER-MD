/**
 * SPIDER-MD external plugin: Audio Enhancer
 *
 * Install from a public GitHub Gist with:
 * .plugin "https://gist.github.com/OWNER/GIST_ID"
 *
 * Requires SPIDER-API's public /api/public/audio/enhance endpoint.
 */

import { downloadMediaMessage } from "@whiskeysockets/baileys";

const API_URL = "https://spider-api-6414.onrender.com";
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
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
    aliases: [],
    category: "AUDIO",
    description: "Enhance replied audio with noise reduction and balanced loudness",

    async execute(sock, message) {
        const jid = message.key.remoteJid;
        const reply = text =>
            sock.sendMessage(jid, { text }, { quoted: message });

        const audioMessage = findQuotedAudio(message);

        if (!audioMessage) {
            return reply("Reply to an audio message with .ae to enhance it.");
        }

        if (activeJobs.has(jid)) {
            return reply("Audio enhancement is already running in this chat. Please wait.");
        }

        activeJobs.add(jid);

        await reply("𝗔𝗨𝗗𝗜𝗢 𝗘𝗡𝗛𝗔𝗡𝗖𝗜𝗡𝗚....");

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

                const response = await fetch(
                    API_URL + "/api/public/audio/enhance",
                    {
                        method: "POST",
                        body: form,
                        signal: AbortSignal.timeout(180000)
                    }
                );

                if (!response.ok) {
                    let reason = "Audio enhancement failed.";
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

                const enhanced = Buffer.from(await response.arrayBuffer());
                if (!enhanced.length) {
                    throw new Error("The enhanced audio file is empty.");
                }

                await sock.sendMessage(
                    jid,
                    {
                        audio: enhanced,
                        mimetype: "audio/mpeg",
                        fileName: "SPIDER-MD-AE.mp3",
                        ptt: false
                    },
                    { quoted: message }
                );
            } catch (error) {
                console.error("[SPIDER-MD] Audio enhancement failed:", error);
                try {
                    await reply(
                        "Audio enhancement failed: " +
                        (error?.message || "Unknown error.")
                    );
                } catch (replyError) {
                    console.error(
                        "[SPIDER-MD] Audio enhancement error reply failed:",
                        replyError?.message || replyError
                    );
                }
            } finally {
                activeJobs.delete(jid);
            }
        })();
    }
};
