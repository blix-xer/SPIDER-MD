import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reportRecoveryResult } from "../utils/autoRecovery.js";
import * as youtubePlayback from "../utils/youtubePlayback.js";

const execFileAsync = promisify(execFile);

const SEARCH_URL = "https://www.youtube.com/results?search_query=";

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

function normalizeResults(entries) {
    if (!Array.isArray(entries)) return [];

    return entries
        .map(video => {
            const id =
                video?.id ||
                video?.videoId ||
                video?.url?.match(/(?:v=|youtu\.be\/)([\w-]{11})/)?.[1];

            if (!/^[\w-]{11}$/.test(id || "")) return null;

            return {
                title: video.title || video.fulltitle || "YouTube Video",
                videoId: id,
                url: `https://www.youtube.com/watch?v=${id}`,
                duration: video.duration_string || video.duration || "Unknown",
                author:
                    video.uploader ||
                    video.channel ||
                    video.author ||
                    "Unknown"
            };
        })
        .filter(Boolean);
}

/*
 * Search fallback 1:
 * Use yt-dlp's YouTube search extractor.
 * No shell is used; the query is passed as a separate argument.
 */
async function searchWithYtDlp(query) {
    const { stdout } = await execFileAsync(
        "yt-dlp",
        [
            "--dump-single-json",
            "--flat-playlist",
            "--no-warnings",
            "--skip-download",
            "--playlist-end",
            "5",
            `ytsearch5:${query}`
        ],
        {
            timeout: 45000,
            maxBuffer: 8 * 1024 * 1024
        }
    );

    const data = JSON.parse(stdout);
    const entries = data.entries || [data];

    return normalizeResults(entries);
}

function extractInitialData(html) {
    const markers = [
        "var ytInitialData =",
        "ytInitialData =",
        "window[\"ytInitialData\"] ="
    ];

    let start = -1;

    for (const marker of markers) {
        start = html.indexOf(marker);
        if (start !== -1) break;
    }

    if (start === -1) {
        throw new Error("YouTube did not provide embedded search data.");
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

function findVideoRenderers(data, results = [], seen = new Set()) {
    if (!data || typeof data !== "object" || seen.has(data)) {
        return results;
    }

    seen.add(data);

    if (data.videoRenderer) {
        const video = data.videoRenderer;

        const title =
            video.title?.runs?.map(item => item.text).join("") ||
            video.title?.simpleText ||
            "";

        if (
            video.videoId &&
            /^[\w-]{11}$/.test(video.videoId) &&
            title
        ) {
            results.push({
                title,
                videoId: video.videoId,
                url: `https://www.youtube.com/watch?v=${video.videoId}`,
                duration: video.lengthText?.simpleText || "Unknown",
                author:
                    video.ownerText?.runs?.[0]?.text || "Unknown"
            });
        }
    }

    for (const value of Object.values(data)) {
        if (value && typeof value === "object") {
            findVideoRenderers(value, results, seen);
        }
    }

    return results;
}

/*
 * Search fallback 2:
 * Read YouTube's webpage if yt-dlp search is unavailable.
 */
async function searchWithWebpage(query) {
    const response = await fetch(
        SEARCH_URL + encodeURIComponent(query),
        {
            headers: {
                "User-Agent":
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
                "Accept-Language": "en-US,en;q=0.9"
            },
            signal: AbortSignal.timeout(25000)
        }
    );

    if (!response.ok) {
        throw new Error(`YouTube search failed: HTTP ${response.status}`);
    }

    const html = await response.text();
    const data = extractInitialData(html);

    return findVideoRenderers(data);
}

async function searchYouTube(query) {
    const errors = [];

    try {
        const results = normalizeResults(
            await youtubePlayback.search(query, 5)
        );

        if (results.length) {
            console.log("[SPIDER-MD] YouTube search: Innertube");
            return results;
        }

        errors.push("Innertube returned no results.");
    } catch (error) {
        errors.push("Innertube: " + error.message);
    }

    try {
        const results = await searchWithYtDlp(query);

        if (results.length) {
            console.log("[SPIDER-MD] YouTube search: yt-dlp fallback");
            return results;
        }

        errors.push("yt-dlp returned no results.");
    } catch (error) {
        errors.push("yt-dlp: " + error.message);
    }

    try {
        const results = await searchWithWebpage(query);

        if (results.length) {
            console.log("[SPIDER-MD] YouTube search: webpage fallback");
            return results;
        }

        errors.push("YouTube webpage returned no video results.");
    } catch (error) {
        errors.push("Webpage: " + error.message);
    }

    throw new Error("YouTube search failed. " + errors.join(" | "));
}

async function downloadAudioWithYtDlp(videoUrl) {
    const tempDir = await mkdtemp(
        join(tmpdir(), "spider-md-play-")
    );

    try {
        const outputTemplate = join(
            tempDir,
            "audio.%(ext)s"
        );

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
        } catch (error) {
            const detail = String(
                error.stderr || error.message || "Unknown yt-dlp error"
            )
                .trim()
                .split("\n")
                .slice(-5)
                .join(" ");

            throw new Error(
                `yt-dlp audio download failed: ${detail}`
            );
        }

        const files = await readdir(tempDir);

        const audioFile = files.find(file =>
            file.toLowerCase().endsWith(".mp3")
        );

        if (!audioFile) {
            throw new Error(
                "yt-dlp finished but did not produce an MP3 file."
            );
        }

        const audioBuffer = await readFile(
            join(tempDir, audioFile)
        );

        if (!audioBuffer.length) {
            throw new Error("Downloaded audio file is empty.");
        }

        return audioBuffer;

    } finally {
        await rm(tempDir, {
            recursive: true,
            force: true
        }).catch(() => {});
    }
}

async function downloadAudio(videoUrl) {
    let innertubeError;

    try {
        return await youtubePlayback.downloadAudio(videoUrl);
    } catch (error) {
        innertubeError = error;
        console.warn(
            "[SPIDER-MD] Innertube audio failed; trying yt-dlp fallback:",
            error.message
        );
    }

    try {
        return await downloadAudioWithYtDlp(videoUrl);
    } catch (fallbackError) {
        throw new Error(
            "Innertube: " + innertubeError.message +
            " | yt-dlp fallback: " + fallbackError.message
        );
    }
}


async function searchPrivateAudioLibrary(query) {
    const baseUrl = String(process.env.SPIDER_API_URL || "").replace(/\/+$/, "");
    const apiKey = process.env.SPIDER_API_KEY;

    if (!baseUrl || !apiKey) {
        throw new Error("Private audio library is not configured. Set SPIDER_API_URL and SPIDER_API_KEY on the SPIDER-MD service.");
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
        throw new Error(data.error || "Private audio library search failed (HTTP " + response.status + ").");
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
        throw new Error(data.error || "Private audio retrieval failed (HTTP " + response.status + ").");
    }

    const audioBuffer = Buffer.from(await response.arrayBuffer());
    if (!audioBuffer.length) {
        throw new Error("The selected library track is empty.");
    }

    return audioBuffer;
}

async function react(sock, message, emoji) {
    try {
        await sock.sendMessage(
            message.key.remoteJid,
            {
                react: {
                    text: emoji,
                    key: message.key
                }
            }
        );
    } catch {}
}

export const play = {
    name: "play",
    aliases: [],
    category: "DOWNLOAD",
    description: "Search YouTube and send available audio from the private library",

    async execute(sock, message, args) {
        const jid = message.key.remoteJid;
        let query = args.join(" ").trim();

        if (!query) {
            query = getQuotedText(message);
        }

        if (!query) {
            return sock.sendMessage(
                jid,
                {
                    text: "Please provide a song name or reply to a message containing one."
                },
                { quoted: message }
            );
        }

        try {
            await react(sock, message, "🔎");

            const directUrl = extractYouTubeUrl(query);
            let youtubeResults = [];

            if (directUrl) {
                youtubeResults = [{
                    title: "YouTube link",
                    url: directUrl,
                    author: "YouTube",
                    duration: "Unknown"
                }];
            } else {
                try {
                    youtubeResults = await searchYouTube(query);
                } catch (error) {
                    console.warn(
                        "[SPIDER-MD] YouTube search unavailable:",
                        error.message
                    );
                }
            }

            let libraryResults = [];
            let libraryError = null;

            try {
                libraryResults = await searchPrivateAudioLibrary(query);
            } catch (error) {
                libraryError = error;
                console.warn(
                    "[SPIDER-MD] Private audio library unavailable:",
                    error.message
                );
            }

            const selected = libraryResults.find(track => track?.id);

            if (selected) {
                await react(sock, message, "⬇️");

                await sock.sendMessage(
                    jid,
                    {
                        text: `Sending ${selected.title} — ${selected.artist || "Unknown artist"} (SPIDER-MD Audio Library)`
                    },
                    { quoted: message }
                );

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

                console.log(
                    `[SPIDER-MD] Play completed from private library: ${selected.title}`
                );
                return;
            }

            if (!youtubeResults.length) {
                throw new Error(
                    "YouTube search is currently unavailable or returned no results, and the private audio library has no matching track."
                );
            }

            const resultLines = youtubeResults.slice(0, 5).map((video, index) => {
                const title = String(video.title || "YouTube video").replace(/[\r\n]+/g, " ").slice(0, 120);
                const author = String(video.author || "Unknown channel").replace(/[\r\n]+/g, " ").slice(0, 70);
                const duration = String(video.duration || "Unknown");
                return `${index + 1}. ${title}\n   ${author} • ${duration}\n   ${video.url}`;
            });

            const libraryNotice = libraryError
                ? "\n\nPrivate audio library is currently unavailable."
                : "\n\nNo matching audio file is currently in the private library.";

            await sock.sendMessage(
                jid,
                {
                    text:
                        "*YouTube search results*\n\n" +
                        resultLines.join("\n\n") +
                        libraryNotice +
                        "\n\nYouTube results are shown for discovery. SPIDER-MD can send audio only when an authorized copy is available in its private library."
                },
                { quoted: message }
            );

            await react(sock, message, "✅");
            console.log(
                `[SPIDER-MD] YouTube search completed: ${query} (${youtubeResults.length} results)`
            );

        } catch (error) {
            console.error("[SPIDER-MD] Play error:", error);

            try {
                await reportRecoveryResult({
                    sock,
                    component: "COMMAND",
                    command: "play",
                    error,
                    recoveryAction: "Check YouTube search availability and SPIDER-API private audio library configuration.",
                    verified: false
                });
            } catch (reportError) {
                console.error(
                    "[SPIDER-MD] Play recovery reporting failed:",
                    reportError
                );
            }

            await react(sock, message, "❌");

            await sock.sendMessage(
                jid,
                {
                    text: `Play failed: ${error.message || "Unknown error"}`
                },
                { quoted: message }
            );
        }
    }
};
