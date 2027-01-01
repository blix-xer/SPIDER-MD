import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchNoraYouTube, downloadNoraAudio, downloadNoraSpotifyAudio } from "../utils/musicProviderSupport.js";
import { searchYouTubeLocal } from "../utils/localYouTube.js";

const execFileAsync = promisify(execFile);
const SEARCH_URL = "https://www.youtube.com/results?search_query=";
const MAX_AUDIO_SIZE = 50 * 1024 * 1024;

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
        ].includes(url.hostname);
    } catch {
        return false;
    }
}

function isSpotifyUrl(value) {
    try {
        const url = new URL(String(value || "").trim());
        return ["open.spotify.com", "spotify.com", "spotify.link"].includes(url.hostname.toLowerCase()) &&
            ["https:", "http:"].includes(url.protocol);
    } catch {
        return false;
    }
}

function getSpotifyMeta(html, property) {
    const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\async function getSpotifyFallbackQuery(value) {
    if (!isSpotifyUrl(value)) return String(value || "").trim();
    const response = await fetch(
        "https://open.spotify.com/oembed?url=" + encodeURIComponent(value),
        { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12000) }
    );
    if (!response.ok) throw new Error("Spotify track details unavailable (HTTP " + response.status + ").");
    const data = await response.json();
    const title = String(data.title || "").trim();
    const author = String(data.author_name || "").trim();
    const query = [title, author].filter(Boolean).join(" ");
    if (!query) throw new Error("Could not read Spotify track details for fallback search.");
    return query;
}");
    const patterns = [
        new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["']`, "i"),
        new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["']`, "i")
    ];
    for (const pattern of patterns) {
        const match = String(html || "").match(pattern);
        if (match?.[1]) {
            return match[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
        }
    }
    return "";
}

async function getSpotifyFallbackQuery(value) {
    if (!isSpotifyUrl(value)) return String(value || "").trim();

    let data = {};
    try {
        const response = await fetch(
            "https://open.spotify.com/oembed?url=" + encodeURIComponent(value),
            { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12000) }
        );
        if (response.ok) data = await response.json();
    } catch (error) {
        console.warn("[SPIDER-MD] Spotify oEmbed fallback failed:", error?.message || error);
    }

    let html = "";
    try {
        const response = await fetch(value, {
            headers: { "User-Agent": "Mozilla/5.0", Accept: "text/html" },
            redirect: "follow",
            signal: AbortSignal.timeout(12000)
        });
        if (response.ok) html = await response.text();
    } catch (error) {
        console.warn("[SPIDER-MD] Spotify page fallback failed:", error?.message || error);
    }

    const title = String(data.title || getSpotifyMeta(html, "og:title") || "").trim();
    const author = String(data.author_name || "").trim();
    const query = [title, author].filter(Boolean).join(" ").trim();
    if (!query) throw new Error("Could not read public Spotify track details for fallback search.");
    return query;
}

function findVideoRenderers(data, results = []) {
    if (!data || typeof data !== "object") return results;

    if (data.videoRenderer) {
        const video = data.videoRenderer;

        const title =
            video.title?.runs?.map(item => item.text).join("") ||
            video.title?.simpleText ||
            "";

        if (video.videoId && title) {
            results.push({
                title,
                url: `https://www.youtube.com/watch?v=${video.videoId}`
            });
        }
    }

    for (const value of Object.values(data)) {
        if (value && typeof value === "object") {
            findVideoRenderers(value, results);
        }
    }

    return results;
}

function extractInitialData(html) {
    const marker = "var ytInitialData =";
    const start = html.indexOf(marker);

    if (start === -1) {
        throw new Error("YouTube search data was not found.");
    }

    const jsonStart = html.indexOf("{", start);

    if (jsonStart === -1) {
        throw new Error("Invalid YouTube search response.");
    }

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = jsonStart; i < html.length; i++) {
        const char = html[i];

        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (char === "\\") {
                escaped = true;
            } else if (char === '"') {
                inString = false;
            }
            continue;
        }

        if (char === '"') {
            inString = true;
        } else if (char === "{") {
            depth++;
        } else if (char === "}") {
            depth--;

            if (depth === 0) {
                return JSON.parse(html.slice(jsonStart, i + 1));
            }
        }
    }

    throw new Error("Could not parse YouTube search data.");
}

async function searchYouTube(query) {
    try {
        const response = await fetch(
            SEARCH_URL + encodeURIComponent(query),
            {
                headers: {
                    "User-Agent":
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36"
                },
                signal: AbortSignal.timeout(25000)
            }
        );

        if (!response.ok) {
            throw new Error(`YouTube search failed: HTTP ${response.status}`);
        }

        const html = await response.text();
        const data = extractInitialData(html);
        const results = findVideoRenderers(data);

        if (!results.length) {
            throw new Error("No YouTube results found.");
        }

        return results;
    } catch (primaryError) {
        try {
            const results = await searchNoraYouTube(query);
            if (results.length) {
                console.log("[SPIDER-MD] Song search: Nora provider fallback");
                return results;
            }
        } catch (fallbackError) {
            console.warn(
                "[SPIDER-MD] Song search provider fallback failed:",
                fallbackError?.message || fallbackError
            );
        }

        try {
            const results = await searchYouTubeLocal(query, 5);
            if (results.length) {
                console.log("[SPIDER-MD] Spotify search: local yt-dlp fallback");
                return results;
            }
        } catch (localError) {
            console.warn("[SPIDER-MD] Spotify local search fallback failed:", localError?.message || localError);
        }

        throw primaryError;
    }
}

async function downloadAudio(videoUrl) {
    const tempDir = await mkdtemp(
        join(tmpdir(), "spider-md-song-")
    );

    try {
        const outputTemplate = join(tempDir, "audio.%(ext)s");

        try {
            await execFileAsync(
                "yt-dlp",
                [
                    "--no-warnings",
                    "--no-progress",
                    "--no-playlist",
                    "--js-runtimes",
                    "node",
                    "--extract-audio",
                    "--audio-format",
                    "mp3",
                    "--audio-quality",
                    "5",
                    "--output",
                    outputTemplate,
                    videoUrl
                ],
                {
                    timeout: 180000,
                    maxBuffer: 8 * 1024 * 1024
                }
            );

            const files = await readdir(tempDir);
            const audioFile = files.find(file =>
                file.toLowerCase().endsWith(".mp3")
            );

            if (!audioFile) {
                throw new Error("yt-dlp finished but did not produce an MP3 file.");
            }

            const audioBuffer = await readFile(join(tempDir, audioFile));
            if (!audioBuffer.length) {
                throw new Error("Downloaded audio file is empty.");
            }
            if (audioBuffer.length > MAX_AUDIO_SIZE) {
                throw new Error("Audio exceeds the 50 MB WhatsApp sending limit.");
            }

            return audioBuffer;
        } catch (error) {
            const detail = String(
                error.stderr || error.message || "Unknown yt-dlp error"
            ).trim().split("\n").slice(-5).join(" ");

            try {
                const buffer = await downloadNoraAudio(videoUrl, MAX_AUDIO_SIZE);
                console.log("[SPIDER-MD] Song audio: Nora provider fallback");
                return buffer;
            } catch (fallbackError) {
                console.warn(
                    "[SPIDER-MD] Song provider fallback failed:",
                    fallbackError?.message || fallbackError
                );
                throw new Error(`yt-dlp audio download failed: ${detail}`);
            }
        }
    } finally {
        await rm(tempDir, {
            recursive: true,
            force: true
        }).catch(() => {});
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

    if (/timed out/i.test(message)) {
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

export const spotify = {
    name: "spotify",
    aliases: ["sp"],
    category: "DOWNLOAD",
    description: "Download Spotify tracks or YouTube audio",

    async execute(sock, message, args) {
        const jid = message?.key?.remoteJid;
        if (!jid) return;

        const query = args.join(" ").trim() || getQuotedText(message);

        if (!query) {
            return sendReply(
                sock,
                jid,
                message,
                "_Give a Spotify track URL, song name, or YouTube URL._"
            );
        }

        try {
            if (!isYouTubeUrl(query)) {
                let track;
                let providerError;

                try {
                    track = await downloadNoraSpotifyAudio(query, MAX_AUDIO_SIZE);
                } catch (error) {
                    providerError = error;
                    console.warn("[SPIDER-MD] Spotify API unavailable; trying YouTube audio fallback:", error?.message || error);
                }

                if (!track?.buffer?.length) {
                    const fallbackQuery = await getSpotifyFallbackQuery(query);
                    const results = await searchYouTube(fallbackQuery);
                    const selected = results[0];
                    if (!selected?.url) throw new Error("No matching audio was found for this Spotify track.");

                    const buffer = await downloadAudio(selected.url);
                    track = { title: selected.title || fallbackQuery, buffer };
                    console.log("[SPIDER-MD] Spotify fallback completed through YouTube audio search.");
                }

                if (!track?.buffer?.length) throw providerError || new Error("Spotify provider returned empty audio.");

                const title = track.title || query;
                await sendReply(sock, jid, message, `_*downloading ${title}*_`);

                await sock.sendMessage(
                    jid,
                    {
                        audio: track.buffer,
                        mimetype: "audio/mpeg",
                        fileName: String(title).replace(/[^\\w .-]/g, "").slice(0, 100) + ".mp3",
                        ptt: false
                    },
                    { quoted: message }
                );

                console.log("[SPIDER-MD] Spotify track sent:", title);
                return;
            }
            await sendReply(sock, jid, message, `_*downloading YouTube audio*_`);
            const audioBuffer = await downloadAudio(query);

            await sock.sendMessage(
                jid,
                {
                    audio: audioBuffer,
                    mimetype: "audio/mpeg",
                    ptt: false
                },
                { quoted: message }
            );

            console.log("[SPIDER-MD] Spotify command sent YouTube audio:", query);
        } catch (error) {
            console.error("[SPIDER-MD] Song error:", error);

            await sendReply(
                sock,
                jid,
                message,
                `❌ *SPOTIFY DOWNLOAD FAILED*\n\n${getFriendlyError(error)}`
            );
        }
    }
};
