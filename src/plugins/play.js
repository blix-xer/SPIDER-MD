import {
    searchYouTube as searchKiraxYouTube,
    downloadYouTubeAudio
} from "../utils/kiraxmdProvider.js";
import { reportRecoveryResult } from "../utils/autoRecovery.js";

function extractText(message) {
    let content = message;

    for (let i = 0; i < 10 && content; i++) {
        const wrapped =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.documentWithCaptionMessage?.message;

        if (!wrapped) break;
        content = wrapped;
    }

    return (
        content?.conversation ||
        content?.extendedTextMessage?.text ||
        content?.imageMessage?.caption ||
        content?.videoMessage?.caption ||
        content?.documentMessage?.caption ||
        ""
    ).trim();
}

function getQuotedText(message) {
    const content = message?.message || {};
    const context =
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo;

    return extractText(context?.quotedMessage);
}

function extractYouTubeUrl(input) {
    const value = String(input || "").trim();

    try {
        const url = new URL(value);
        const host = url.hostname.toLowerCase();

        if (![
            "youtube.com",
            "www.youtube.com",
            "m.youtube.com",
            "music.youtube.com",
            "youtu.be",
            "www.youtu.be"
        ].includes(host)) return null;

        let id = null;

        if (host.endsWith("youtu.be")) {
            id = url.pathname.split("/").filter(Boolean)[0];
        } else if (url.pathname === "/watch") {
            id = url.searchParams.get("v");
        } else {
            id = url.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/)?.[1];
        }

        if (!/^[\w-]{11}$/.test(id || "")) return null;
        return "https://www.youtube.com/watch?v=" + id;
    } catch {
        return null;
    }
}

async function react(sock, message, emoji) {
    try {
        await sock.sendMessage(
            message.key.remoteJid,
            { react: { text: emoji, key: message.key } }
        );
    } catch {}
}

export const play = {
    name: "play",
    aliases: [],
    category: "DOWNLOAD",
    description: "Search YouTube and send audio through KIRAXMD",

    async execute(sock, message, args) {
        const jid = message.key.remoteJid;
        let query = args.join(" ").trim();

        if (!query) query = getQuotedText(message);

        if (!query) {
            return sock.sendMessage(
                jid,
                { text: "Please provide a song name or reply to a message containing one." },
                { quoted: message }
            );
        }

        try {
            await react(sock, message, "🔎");

            const directUrl = extractYouTubeUrl(query);
            let selectedVideo;

            if (directUrl) {
                selectedVideo = {
                    url: directUrl,
                    title: query
                };
            } else {
                const results = await searchKiraxYouTube(query);

                if (!results.length) {
                    throw new Error("KIRAXMD returned no matching YouTube videos.");
                }

                selectedVideo = results[0];
            }

            await react(sock, message, "⬇️");

            await sock.sendMessage(
                jid,
                { text: `Downloading ${selectedVideo.title || query}` },
                { quoted: message }
            );

            const downloaded = await downloadYouTubeAudio(selectedVideo.url);
            if (!downloaded?.audio?.length) {
                throw new Error("KIRAXMD did not return a usable audio file.");
            }

            await sock.sendMessage(
                jid,
                {
                    audio: downloaded.audio,
                    mimetype: downloaded.mimetype || "audio/mpeg",
                    ptt: false
                },
                { quoted: message }
            );

            await react(sock, message, "✅");
            console.log(
                "[SPIDER-MD] Play completed through KIRAXMD: " +
                (downloaded.title || selectedVideo.title || query)
            );

        } catch (error) {
            console.error("[SPIDER-MD] Play error:", error);

            try {
                await reportRecoveryResult({
                    sock,
                    component: "COMMAND",
                    command: "play",
                    error,
                    recoveryAction: "Check KIRAXMD YouTube search and authorized audio retrieval service.",
                    verified: false
                });
            } catch (reportError) {
                console.error("[SPIDER-MD] Play recovery reporting failed:", reportError);
            }

            await react(sock, message, "❌");
            await sock.sendMessage(
                jid,
                { text: "Play failed: " + (error.message || "Unknown error") },
                { quoted: message }
            );
        }
    }
};
