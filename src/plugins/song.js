import {
    searchYouTube,
    downloadYouTubeAudio
} from "../utils/kiraxmdProvider.js";

function unwrap(content) {
    let current = content;

    for (let i = 0; i < 10 && current; i++) {
        const wrapped =
            current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message ||
            current.documentWithCaptionMessage?.message;

        if (!wrapped) break;
        current = wrapped;
    }

    return current || {};
}

function getQuotedText(message) {
    const content = unwrap(message?.message);

    const context =
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo;

    const quoted = unwrap(context?.quotedMessage);

    return (
        quoted.conversation ||
        quoted.extendedTextMessage?.text ||
        quoted.imageMessage?.caption ||
        quoted.videoMessage?.caption ||
        quoted.documentMessage?.caption ||
        ""
    ).trim();
}

function isYouTubeUrl(value) {
    try {
        const url = new URL(value);

        return [
            "youtube.com",
            "www.youtube.com",
            "m.youtube.com",
            "music.youtube.com",
            "youtu.be",
            "www.youtu.be"
        ].includes(url.hostname.toLowerCase());
    } catch {
        return false;
    }
}

function getFriendlyError(error) {
    const message = String(error?.message || "Unknown error.");

    if (/sign in to confirm|not a bot|visitor data|cookies-from-browser/i.test(message)) {
        return "YouTube is requesting bot verification for this connection. Please try again later.";
    }

    if (/HTTP Error 429|Too Many Requests/i.test(message)) {
        return "YouTube temporarily rate-limited this connection. Please try again later.";
    }

    if (/private video|members.only|age.restricted/i.test(message)) {
        return "This video is private, members-only, or age-restricted.";
    }

    if (/timed out|timeout/i.test(message)) {
        return "The download took too long. Please try again later.";
    }

    return message.slice(0, 1200);
}

async function sendReply(sock, jid, message, text) {
    return sock.sendMessage(
        jid,
        { text },
        { quoted: message }
    );
}

export const song = {
    name: "song",
    aliases: ["yta"],
    category: "DOWNLOAD",
    description: "YouTube audio downloader",

    async execute(sock, message, args) {
        const jid = message?.key?.remoteJid;
        if (!jid) return;

        const query = args.join(" ").trim() || getQuotedText(message);

        if (!query) {
            return sendReply(
                sock,
                jid,
                message,
                "_Give a YouTube video *Url* or *Query*_"
            );
        }

        try {
            let selected;

            if (isYouTubeUrl(query)) {
                selected = {
                    url: query,
                    title: query
                };
            } else {
                const results = await searchYouTube(query);
                selected = results[0];
            }

            if (!selected?.url) {
                throw new Error("No matching YouTube song was found.");
            }

            await sendReply(
                sock,
                jid,
                message,
                `_*downloading ${selected.title || query}*_`
            );

            const downloaded = await downloadYouTubeAudio(selected.url);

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

            console.log(
                `[SPIDER-MD] Song sent through KIRAXMD: ${downloaded.title || selected.title || query}`
            );

        } catch (error) {
            console.error("[SPIDER-MD] Song error:", error);

            await sendReply(
                sock,
                jid,
                message,
                `❌ *SONG DOWNLOAD FAILED*\\n\\n${getFriendlyError(error)}`
            );
        }
    }
};
