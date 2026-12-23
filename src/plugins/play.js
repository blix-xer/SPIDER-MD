import { searchYouTube as searchKiraxYouTube } from "../utils/kiraxmdProvider.js";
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
        return `https://www.youtube.com/watch?v=${id}`;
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

async function searchPrivateAudioLibrary(query) {
    const baseUrl = String(process.env.SPIDER_API_URL || "").replace(/\/+$/, "");
    const apiKey = process.env.SPIDER_API_KEY;

    if (!baseUrl || !apiKey) {
        throw new Error("Private audio library is not configured.");
    }

    const response = await fetch(
        baseUrl + "/api/audio/search?q=" + encodeURIComponent(query),
        {
            headers: { "x-api-key": apiKey },
            signal: AbortSignal.timeout(20000)
        }
    );

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.status !== true) {
        throw new Error(data.error || `Private audio library search failed (HTTP ${response.status}).`);
    }

    return Array.isArray(data.tracks) ? data.tracks : [];
}

async function downloadPrivateAudioTrack(track) {
    const baseUrl = String(process.env.SPIDER_API_URL || "").replace(/\/+$/, "");
    const apiKey = process.env.SPIDER_API_KEY;

    const response = await fetch(
        baseUrl + "/api/audio/" + encodeURIComponent(track.id),
        {
            headers: { "x-api-key": apiKey },
            signal: AbortSignal.timeout(60000)
        }
    );

    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || `Private audio retrieval failed (HTTP ${response.status}).`);
    }

    const audioBuffer = Buffer.from(await response.arrayBuffer());
    if (!audioBuffer.length) {
        throw new Error("The selected library track is empty.");
    }

    return audioBuffer;
}

function formatResults(results) {
    return results.slice(0, 5).map((video, index) => {
        const title = String(video.title || "YouTube video")
            .replace(/[\r\n]+/g, " ").slice(0, 120);
        const channel = String(video.channel || "Unknown channel")
            .replace(/[\r\n]+/g, " ").slice(0, 70);
        const duration = String(video.duration || "N/A");
        return `${index + 1}. ${title}\n   ${channel} • ${duration}\n   ${video.url}`;
    }).join("\n\n");
}

export const play = {
    name: "play",
    aliases: [],
    category: "DOWNLOAD",
    description: "Search YouTube with KIRAXMD and send authorized audio-library tracks",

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
            const youtubeResults = directUrl
                ? [{
                    title: "YouTube link",
                    videoId: directUrl.split("v=")[1],
                    url: directUrl,
                    duration: "N/A",
                    channel: "YouTube",
                    views: "N/A"
                }]
                : await searchKiraxYouTube(query);

            let libraryResults = [];
            let libraryError = null;

            try {
                libraryResults = await searchPrivateAudioLibrary(query);
            } catch (error) {
                libraryError = error;
                console.warn("[SPIDER-MD] Private audio library unavailable:", error.message);
            }

            const selected = libraryResults.find(track => track?.id);

            if (selected) {
                await react(sock, message, "⬇️");
                const audioBuffer = await downloadPrivateAudioTrack(selected);

                await sock.sendMessage(
                    jid,
                    {
                        audio: audioBuffer,
                        mimetype: selected.mime_type || "audio/mpeg",
                        ptt: false
                    },
                    { quoted: message }
                );

                await react(sock, message, "✅");
                console.log(`[SPIDER-MD] Play completed from authorized library: ${selected.title}`);
                return;
            }

            if (!youtubeResults.length) {
                throw new Error("KIRAXMD returned no YouTube search results.");
            }

            const libraryNotice = libraryError
                ? "\n\nPrivate audio library is currently unavailable."
                : "\n\nNo matching authorized audio file is currently in the private library.";

            await sock.sendMessage(
                jid,
                {
                    text:
                        "*YouTube Search Results*\n\n" +
                        `_Found ${youtubeResults.length} results for:_ *${query}*\n\n` +
                        formatResults(youtubeResults) +
                        libraryNotice +
                        "\n\nSearch powered by KIRAXMD. Audio is sent only when an authorized copy is available in the library."
                },
                { quoted: message }
            );

            await react(sock, message, "✅");
            console.log(`[SPIDER-MD] Play KIRAXMD search completed: ${query} (${youtubeResults.length} results)`);

        } catch (error) {
            console.error("[SPIDER-MD] Play error:", error);

            try {
                await reportRecoveryResult({
                    sock,
                    component: "COMMAND",
                    command: "play",
                    error,
                    recoveryAction: "Check KIRAXMD YouTube search availability and the authorized audio library.",
                    verified: false
                });
            } catch (reportError) {
                console.error("[SPIDER-MD] Play recovery reporting failed:", reportError);
            }

            await react(sock, message, "❌");
            await sock.sendMessage(
                jid,
                { text: `Play failed: ${error.message || "Unknown error"}` },
                { quoted: message }
            );
        }
    }
};
