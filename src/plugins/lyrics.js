import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { downloadMediaMessage } from "@whiskeysockets/baileys";

const ACR_CONFIG = path.join(process.cwd(), "data", "acrcloud.json");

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
    return content || {};
}

function getMedia(message) {
    const current = unwrap(message?.message);

    const isMedia = content =>
        content?.audioMessage ||
        (
            content?.documentMessage &&
            /^audio\//i.test(content.documentMessage.mimetype || "")
        );

    if (isMedia(current)) return message;

    const context =
        current.extendedTextMessage?.contextInfo ||
        current.imageMessage?.contextInfo ||
        current.videoMessage?.contextInfo;

    if (!context?.quotedMessage) return null;

    const quoted = {
        key: {
            remoteJid: message.key.remoteJid,
            id: context.stanzaId,
            participant: context.participant || context.participantAlt,
            fromMe: false
        },
        message: context.quotedMessage
    };

    return isMedia(unwrap(quoted.message)) ? quoted : null;
}

function run(command, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            stdio: ["ignore", "pipe", "pipe"]
        });

        let stderr = "";

        child.stderr.on("data", chunk => {
            stderr += chunk.toString();
        });

        child.on("error", reject);

        child.on("close", code => {
            if (code !== 0) {
                reject(new Error(
                    stderr.trim().slice(-1000) ||
                    `${command} exited with code ${code}`
                ));
                return;
            }
            resolve();
        });
    });
}

async function identifyAudio(mediaMessage, directory) {
    const config = JSON.parse(
        await fs.readFile(ACR_CONFIG, "utf8")
    );

    if (!config.accessKey || !config.secretKey || !config.host) {
        throw new Error("ACRCloud configuration is incomplete.");
    }

    const buffer = await downloadMediaMessage(
        mediaMessage,
        "buffer",
        {}
    );

    if (!buffer?.length || buffer.length > 50 * 1024 * 1024) {
        throw new Error("Audio is empty or exceeds the 50 MB limit.");
    }

    const input = path.join(directory, "input-audio");
    const output = path.join(directory, "sample.mp3");

    await fs.writeFile(input, buffer);

    await run("ffmpeg", [
        "-y", "-i", input,
        "-t", "10",
        "-vn", "-ac", "1",
        "-ar", "8000",
        "-b:a", "64k",
        "-f", "mp3",
        output
    ]);

    const sample = await fs.readFile(output);
    if (!sample.length) throw new Error("Audio sample is empty.");

    const timestamp = Math.floor(Date.now() / 1000).toString();

    const stringToSign = [
        "POST", "/v1/identify", config.accessKey,
        "audio", "1", timestamp
    ].join("\n");

    const signature = crypto
        .createHmac("sha1", config.secretKey)
        .update(stringToSign)
        .digest("base64");

    const form = new FormData();

    form.append(
        "sample",
        new Blob([sample], { type: "audio/mpeg" }),
        "sample.mp3"
    );
    form.append("sample_bytes", String(sample.length));
    form.append("access_key", config.accessKey);
    form.append("data_type", "audio");
    form.append("signature_version", "1");
    form.append("signature", signature);
    form.append("timestamp", timestamp);

    const host = config.host
        .replace(/^https?:\/\//, "")
        .replace(/\/+$/, "");

    const response = await fetch(
        `https://${host}/v1/identify`,
        {
            method: "POST",
            body: form,
            signal: AbortSignal.timeout(60000)
        }
    );

    if (!response.ok) {
        throw new Error(`ACRCloud returned HTTP ${response.status}.`);
    }

    const result = await response.json();

    if (result.status?.code !== 0) {
        throw new Error(
            result.status?.msg || "ACRCloud could not identify this audio."
        );
    }

    const track = result.metadata?.music?.[0];

    if (!track?.title) {
        throw new Error("No matching song was identified.");
    }

    return {
        title: track.title,
        artist: (track.artists || [])
            .map(item => item.name)
            .filter(Boolean)
            .join(", "),
        album: track.album?.name || ""
    };
}

async function getYouTubeTitle(url) {
    const parsed = new URL(url);

    const validHosts = [
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
        "www.youtu.be"
    ];

    if (!validHosts.includes(parsed.hostname)) {
        throw new Error("Please provide a valid YouTube URL.");
    }

    const response = await fetch(
        "https://www.youtube.com/oembed?url=" +
        encodeURIComponent(url) +
        "&format=json",
        { signal: AbortSignal.timeout(20000) }
    );

    if (!response.ok) {
        throw new Error("Could not read the YouTube video title.");
    }

    const data = await response.json();

    return {
        title: data.title || "",
        artist: data.author_name || ""
    };
}

async function searchLyricsSource(query) {
    if (!query || !query.trim()) {
        throw new Error("Please provide a song name to search.");
    }

    const url = new URL("https://lrclib.net/api/search");
    url.searchParams.set("q", query.trim());

    for (let attempt = 0; attempt < 2; attempt++) {
        const response = await fetch(url, {
            headers: {
                "User-Agent": "SPIDER-MD/1.1.0 (https://github.com/blix-xer/SPIDER-MD)",
                "Accept": "application/json"
            },
            signal: AbortSignal.timeout(25000)
        });

        if (response.status === 429 || response.status === 503) {
            const retryAfter = Number(response.headers.get("retry-after") || 1);
            if (attempt === 0 && Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 15) {
                await new Promise(resolve => setTimeout(resolve, retryAfter * 1000));
                continue;
            }
            throw new Error(`LRCLIB is temporarily rate-limiting requests (HTTP ${response.status}). Please try again shortly.`);
        }

        if (!response.ok) {
            throw new Error(`LRCLIB returned HTTP ${response.status}.`);
        }

        const contentType = response.headers.get("content-type") || "";
        if (!contentType.toLowerCase().includes("application/json")) {
            throw new Error("LRCLIB returned an unexpected response. Please try again later.");
        }

        const results = await response.json();
        return Array.isArray(results) ? results.slice(0, 5) : [];
    }

    return [];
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
        ].includes(url.hostname);
    } catch {
        return false;
    }
}

function footer() {
    return "\n\n*MADE BY BLIX-XER*";
}

export const lyrics = {
    name: "lyrics",
    aliases: [],
    category: "SEARCH",
    description: "Find song information and lyrics sources",

    async execute(sock, message, args = []) {
        const jid = message.key.remoteJid;
        const reply = text =>
            sock.sendMessage(
                jid,
                { text: text + footer() },
                { quoted: message }
            );

        const input = args.join(" ").trim();

        if (!input || input.toLowerCase() === "help") {
            return reply(
                "*LYRICS COMMAND HELP*\n\n" +
                "`.lyrics Song Name`\n" +
                "Search for a song\n\n" +
                "`.lyrics Song Name Language`\n" +
                "Search with a requested language\n\n" +
                "`.lyrics YouTube URL`\n" +
                "Identify a song from a YouTube video\n\n" +
                "Reply to an audio message with `.lyrics`\n" +
                "Identify the audio and search for its lyrics source\n\n" +
                "Complete copyrighted lyrics are not reproduced."
            );
        }

        let directory;

        try {
            let title = "";
            let artist = "";
            let album = "";
            let requestedLanguage = "";

            const mediaMessage = getMedia(message);

            if (mediaMessage) {
                directory = await fs.mkdtemp(
                    path.join(os.tmpdir(), "spider-lyrics-")
                );

                const track = await identifyAudio(
                    mediaMessage,
                    directory
                );

                title = track.title;
                artist = track.artist;
                album = track.album;
            } else {
                const parts = input.split(/\s+/);
                const last = (parts[parts.length - 1] || "").toLowerCase();
                const supportedLanguageHints = new Set([
                    "english", "hindi", "malayalam", "tamil", "telugu", "kannada",
                    "bengali", "punjabi", "urdu", "arabic", "spanish", "french",
                    "german", "japanese", "korean", "chinese", "russian", "portuguese",
                    "italian", "marathi", "gujarati", "odia", "assamese", "nepali",
                    "sinhala", "thai", "turkish", "indonesian", "en", "hi", "ml",
                    "ta", "te", "kn", "bn", "pa", "ur", "ar", "es", "fr", "de",
                    "ja", "ko", "zh", "ru", "pt", "it"
                ]);

                if (
                    parts.length > 1 &&
                    !isYouTubeUrl(input) &&
                    supportedLanguageHints.has(last)
                ) {
                    requestedLanguage = parts.pop();
                }

                const query = parts.join(" ");

                if (isYouTubeUrl(query)) {
                    const track = await getYouTubeTitle(query);
                    title = track.title;
                    artist = track.artist;
                } else {
                    title = query;
                }
            }

            const searchQuery = [title, artist]
                .filter(Boolean)
                .join(" ");

            const results = await searchLyricsSource(searchQuery);

            const lines = [
                "*SONG INFORMATION*",
                "",
                `*Title:* ${title || "Unknown"}`,
                `*Artist:* ${artist || "Not available"}`,
                `*Album:* ${album || "Not available"}`
            ];

            if (requestedLanguage) {
                lines.push(
                    `*Requested language:* ${requestedLanguage}`
                );
            } else {
                lines.push(
                    "*Language:* Not reliably provided by the search source"
                );
            }

            lines.push("", "*LYRICS SOURCE*");

            if (results.length) {
                for (const item of results.slice(0, 3)) {
                    const name = item.trackName || title;
                    const performer = item.artistName || "Unknown artist";

                    lines.push(
                        `\n• *${name}* — ${performer}`
                    );
                }

                lines.push(
                    "",
                    "Open the source search to check available lyrics:"
                );
            } else {
                lines.push(
                    "",
                    "No matching LRCLIB result was found."
                );
            }

            const sourceUrl =
                "https://lrclib.net/search?q=" +
                encodeURIComponent(searchQuery);

            lines.push(sourceUrl);

            await reply(lines.join("\n"));

            console.log(
                `[SPIDER-MD] Lyrics search: ${title} | ${artist}`
            );
        } catch (error) {
            console.error("[SPIDER-MD] Lyrics error:", error);

            await reply(
                `❌ *LYRICS SEARCH FAILED*\n\n` +
                `${error.message || "Unable to search for this song."}`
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
};