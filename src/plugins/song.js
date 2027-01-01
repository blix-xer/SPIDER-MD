import { searchNoraYouTube, downloadNoraAudio, downloadNoraVideo, downloadNoraSpotifyAudio } from "../utils/musicProviderSupport.js";
import { searchYouTubeLocal, downloadYouTubeAudioLocal, downloadYouTubeVideoLocal } from "../utils/localYouTube.js";


const pendingSelections = new Map();

const SELECTION_TIMEOUT = 5 * 60 * 1000;

function getInput(args, message) {
    if (Array.isArray(args) && args.length) {
        return args.join(" ").trim();
    }

    const content = message?.message || {};

    return (
        content.conversation ||
        content.extendedTextMessage?.text ||
        ""
    ).replace(/^\.(?:spotify|song)\s*/i, "").trim();
}

function isSpotifyUrl(value) {
    try {
        const url = new URL(value);

        return (
            ["open.spotify.com", "spotify.com", "spotify.link"].includes(
                url.hostname.toLowerCase()
            ) &&
            ["https:", "http:"].includes(url.protocol)
        );
    } catch {
        return false;
    }
}

function decodeHtml(value) {
    return String(value || "")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");
}

function getMeta(html, property) {
    const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const patterns = [
        new RegExp(
            `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["']`,
            "i"
        ),
        new RegExp(
            `<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["']`,
            "i"
        )
    ];

    for (const pattern of patterns) {
        const match = html.match(pattern);

        if (match) {
            return decodeHtml(match[1]);
        }
    }

    return "";
}

function upgradeSpotifyArtwork(url) {
    if (!url) return "";

    try {
        const parsed = new URL(url);

        if (parsed.hostname.includes("scdn.co")) {
            parsed.searchParams.set("width", "1200");
            parsed.searchParams.set("height", "1200");
        }

        return parsed.toString();
    } catch {
        return url;
    }
}

async function getSpotifyInfo(url) {
    let data = {};
    try {
        const response = await fetch(
            `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`,
            { signal: AbortSignal.timeout(15000) }
        );
        if (response.ok) data = await response.json();
    } catch (error) {
        console.warn("[SPIDER-MD] Spotify oEmbed lookup failed:", error?.message || error);
    }

    let html = "";
    try {
        const page = await fetch(url, {
            headers: {
                "User-Agent": "Mozilla/5.0",
                "Accept-Language": "en",
                "Accept": "text/html"
            },
            redirect: "follow",
            signal: AbortSignal.timeout(15000)
        });
        if (page.ok) html = await page.text();
    } catch (error) {
        console.warn("[SPIDER-MD] Spotify page metadata lookup failed:", error?.message || error);
    }

    const title = getMeta(html, "og:title") || String(data.title || "").trim();
    const description = getMeta(html, "og:description") || String(data.author_name || "").trim();
    const thumbnail = getMeta(html, "og:image") || data.thumbnail_url || "";

    if (!title) {
        throw new Error("Spotify did not provide public track details for this link.");
    }

    return {
        title,
        description,
        artwork: upgradeSpotifyArtwork(thumbnail),
        sourceUrl: url
    };
}

function getText(value) {
    if (!value) return "";

    if (typeof value === "string") return value;

    if (value.simpleText) return value.simpleText;

    if (Array.isArray(value.runs)) {
        return value.runs.map(item => item.text || "").join("");
    }

    return "";
}

function extractJson(html, marker) {
    const markerIndex = html.indexOf(marker);

    if (markerIndex === -1) return null;

    const start = html.indexOf("{", markerIndex);

    if (start === -1) return null;

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < html.length; i++) {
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
                return JSON.parse(html.slice(start, i + 1));
            }
        }
    }

    return null;
}

function searchRenderers(data, results = []) {
    if (!data || typeof data !== "object") {
        return results;
    }

    if (Array.isArray(data)) {
        for (const item of data) {
            searchRenderers(item, results);
        }

        return results;
    }

    if (data.videoRenderer?.videoId) {
        const video = data.videoRenderer;
        const thumbnails = video.thumbnail?.thumbnails || [];

        results.push({
            title: getText(video.title),
            videoId: video.videoId,
            url: `https://www.youtube.com/watch?v=${video.videoId}`,
            artwork: thumbnails.at(-1)?.url || "",
            author: getText(video.ownerText),
            duration: getText(video.lengthText),
            publishedTime: getText(video.publishedTimeText)
        });
    }

    for (const value of Object.values(data)) {
        searchRenderers(value, results);
    }

    return results;
}

function getYouTubeVideoId(value) {
    try {
        const url = new URL(String(value || "").trim());
        const host = url.hostname.toLowerCase().replace(/^www\./, "");
        if (!["youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"].includes(host)) return null;
        let id = host === "youtu.be" ? url.pathname.split("/").filter(Boolean)[0] :
            url.pathname === "/watch" ? url.searchParams.get("v") :
            url.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/)?.[1];
        return /^[\w-]{11}$/.test(id || "") ? id : null;
    } catch { return null; }
}

async function searchYouTube(query) {
    try {
        const results = await searchNoraYouTube(query);
        if (results.length) {
            console.log("[SPIDER-MD] Song search: Nora/Kira provider");
            return results;
        }
    } catch (error) {
        console.warn("[SPIDER-MD] Song provider search failed:", error?.message || error);
    }

    try {
        const localResults = await searchYouTubeLocal(query, 8);
        if (localResults.length) {
            console.log("[SPIDER-MD] Song search: local yt-dlp fallback");
            return rankResults(localResults, query);
        }
    } catch (error) {
        console.warn("[SPIDER-MD] Song local search fallback failed:", error?.message || error);
    }

    const response = await fetch(
        "https://www.youtube.com/results?search_query=" + encodeURIComponent(query),
        {
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36" },
            signal: AbortSignal.timeout(25000)
        }
    );
    if (!response.ok) throw new Error("YouTube search is unavailable (HTTP " + response.status + ").");
    const html = await response.text();
    const data = extractJson(html, "var ytInitialData =") || extractJson(html, "ytInitialData =");
    if (!data) throw new Error("Could not read YouTube search results.");
    const results = rankResults(searchRenderers(data), query);
    if (!results.length) throw new Error("No matching YouTube results were found.");
    return results;
}
function normalizeText(value) {
    return String(value || "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
}

function scoreResult(result, query) {
    const requested = normalizeText(query);
    const title = normalizeText(result.title);

    if (!requested || !title) return 0;

    if (title === requested) return 100;

    const words = requested.split(/\s+/).filter(Boolean);

    let matched = 0;

    for (const word of words) {
        if (title.includes(word)) matched++;
    }

    return Math.round((matched / words.length) * 100);
}

function rankResults(results, query) {
    return results
        .map(result => ({
            ...result,
            matchScore: scoreResult(result, query)
        }))
        .sort((a, b) => b.matchScore - a.matchScore);
}

function selectBestResult(results, query) {
    return rankResults(results, query)[0] || null;
}

async function getVideoBuffer(videoUrl) {
    try {
        return await downloadNoraVideo(videoUrl, "2160", 64 * 1024 * 1024);
    } catch (providerError) {
        console.warn("[SPIDER-MD] Song video provider failed; trying local yt-dlp:", providerError?.message || providerError);
        try {
            return await downloadYouTubeVideoLocal(videoUrl, "2160", 64 * 1024 * 1024);
        } catch (localError) {
            throw new Error(
                "Video providers failed. Nora/Kira: " +
                String(providerError?.message || providerError).slice(0, 250) +
                "; local yt-dlp: " +
                String(localError?.message || localError).slice(0, 500)
            );
        }
    }
}
async function editStatus(sock, jid, key, text) {
    if (!key) return;

    return sock.sendMessage(
        jid,
        { text },
        { edit: key }
    );
}

function getSender(message) {
    return (
        message?.key?.participant ||
        message?.key?.participantAlt ||
        message?.key?.remoteJid ||
        ""
    );
}

function getSenderIds(message) {
    return [
        message?.key?.participant,
        message?.key?.participantAlt,
        message?.participant
    ].filter(Boolean).map(value => String(value).toLowerCase());
}

function getContextInfo(message) {
    let content = message?.message;

    if (!content) return null;

    for (let i = 0; i < 10; i++) {
        const wrapped =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;

        if (!wrapped) break;

        content = wrapped;
    }

    return (
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo ||
        null
    );
}

function getPendingKey(message) {
    const jid = message?.key?.remoteJid;
    const stanzaId = getContextInfo(message)?.stanzaId;

    if (!jid || !stanzaId) return null;

    return `${jid}:${stanzaId}`;
}

function getCaption(track) {
    return (
        `*_${track.title}_*\n` +
        `*_${track.description}_*\n\n\n` +
        `\`\`\`1.⬢\`\`\` *audio*\n` +
        `\`\`\`2.⬢\`\`\` *video*\n\n` +
        `_*Send a number as a reply to download*_`
    );
}

async function getHighQualityYouTubeArtwork(video) {
    if (!video?.videoId) return video?.artwork || "";

    const maxResolution =
        `https://i.ytimg.com/vi/${video.videoId}/maxresdefault.jpg`;

    try {
        const response = await fetch(maxResolution, {
            method: "HEAD"
        });

        const type = response.headers.get("content-type") || "";

        if (response.ok && type.includes("image")) {
            return maxResolution;
        }
    } catch (error) {
        console.log("[SPOTIFY ARTWORK]", error.message);
    }

    return video.artwork || "";
}

async function sendSelection(sock, message, track, video, videoCandidates = [video]) {
    const jid = message.key.remoteJid;

    const caption = getCaption(track);

    let artwork = track.artwork;

    if (!artwork) {
        artwork = await getHighQualityYouTubeArtwork(video);
    }

    let menuMessage;

    if (artwork) {
        try {
            menuMessage = await sock.sendMessage(
                jid,
                {
                    image: { url: artwork },
                    caption
                },
                { quoted: message }
            );
        } catch (error) {
            console.log("[SPOTIFY ARTWORK]", error.message);
        }
    }

    if (!menuMessage) {
        menuMessage = await sock.sendMessage(
            jid,
            { text: caption },
            { quoted: message }
        );
    }

    if (!menuMessage?.key?.id) {
        throw new Error("Couldn't create the Spotify selection menu.");
    }

    const pendingKey =
        `${jid}:${menuMessage.key.id}`;

    pendingSelections.set(pendingKey, {
        senderIds: getSenderIds(message),
        jid,
        track,
        video,
        videoCandidates,
        expires: Date.now() + SELECTION_TIMEOUT
    });

    return menuMessage;
}

async function performDownload(sock, message, pending, choice) {
    const jid = pending.jid;
    const track = pending.track;

    let status;

    try {
        const mediaTitle = pending.video?.title || track.title;

        status = await sock.sendMessage(
            jid,
            {
                text: `_*Now playing : ${mediaTitle} 🎶*_`
            },
            { quoted: message }
        );

        if (choice === "1") {
            let audioBuffer;
            if (isSpotifyUrl(track.sourceUrl)) {
                try {
                    const result = await downloadNoraSpotifyAudio(track.sourceUrl, 50 * 1024 * 1024);
                    audioBuffer = result?.buffer;
                    if (!audioBuffer?.length) throw new Error("Spotify provider returned empty audio.");
                } catch (providerError) {
                    console.warn("[SPIDER-MD] Spotify audio provider failed; trying local YouTube fallback:", providerError?.message || providerError);
                    const fallbackQuery = [track.title, track.description].filter(Boolean).join(" ").trim();
                    const matches = await searchYouTube(fallbackQuery);
                    if (!matches[0]?.url) throw providerError;
                    audioBuffer = await downloadYouTubeAudioLocal(matches[0].url, 50 * 1024 * 1024);
                }
            } else {
                const videoUrl = pending.video?.url || ("https://www.youtube.com/watch?v=" + pending.video?.videoId);
                try {
                    audioBuffer = await downloadNoraAudio(videoUrl, 50 * 1024 * 1024);
                } catch (providerError) {
                    console.warn("[SPIDER-MD] Song audio provider failed; trying local yt-dlp:", providerError?.message || providerError);
                    audioBuffer = await downloadYouTubeAudioLocal(videoUrl, 50 * 1024 * 1024);
                }
            }
            if (!audioBuffer?.length) throw new Error("Music provider returned empty audio.");

            await sock.sendMessage(
                jid,
                { audio: audioBuffer, mimetype: "audio/mpeg", fileName: "song.mp3", ptt: false },
                { quoted: status }
            );
            console.log("[SPIDER-MD] Song audio delivered through Nora/Kira provider");        } else {
            const candidates = (
                pending.videoCandidates?.length
                    ? pending.videoCandidates
                    : [pending.video]
            ).filter(video => video?.url);

            let videoBuffer;
            let lastError;

            for (const candidate of candidates) {
                try {
                    console.log(
                        "[SPOTIFY VIDEO] Trying:",
                        candidate.videoId,
                        candidate.title
                    );

                    videoBuffer = await getVideoBuffer(candidate.url);
                    if (videoBuffer) break;

                } catch (error) {
                    lastError = error;
                    console.log(
                        "[SPOTIFY VIDEO] Candidate failed:",
                        candidate.videoId,
                        error.message
                    );
                }
            }

            if (!videoBuffer) {
                throw new Error(
                    `All ${candidates.length} YouTube results failed. ${
                        lastError?.message || "No video data was returned."
                    }`
                );
            }

            await sock.sendMessage(
                jid,
                {
                    video: videoBuffer,
                    mimetype: "video/mp4",
                    fileName: `${track.title}.mp4`,
                    caption: "*spider-md/blix-xer \u{1F90D}*"
                },
                {
                    quoted: status
                }
            );
        }

    } catch (error) {
        console.error("[SPOTIFY DOWNLOAD]", error);

        await sock.sendMessage(
            jid,
            {
                text: `*Download failed!*
${error.message || "Please try again later."}`
            },
            { quoted: message }
        );
    }
}
export const song = {
    name: "song",
    aliases: ["yta"],
    category: "DOWNLOAD",
    description: "Search music and choose audio or video",

    hasPendingReply(message) {
        const key = getPendingKey(message);

        return Boolean(key && pendingSelections.has(key));
    },

    async handleReply(sock, message, text) {
        const contextInfo = getContextInfo(message);

        // Only accept an actual WhatsApp reply to the selection menu.
        if (!contextInfo?.stanzaId || !contextInfo?.quotedMessage) {
            return false;
        }

        const key = getPendingKey(message);

        if (!key) return false;

        const pending = pendingSelections.get(key);

        if (!pending || pending.processing) return false;
        if (pending.senderIds?.length && !pending.senderIds.some(id => getSenderIds(message).includes(id))) return false;

        if (Date.now() > pending.expires) {
            pendingSelections.delete(key);

            await sock.sendMessage(
                pending.jid,
                {
                    text: "*This Spotify selection has expired. Please search again.*"
                },
                { quoted: message }
            );

            return true;
        }

        // Use the normalized message text so wrapped/ephemeral group replies work too.
        const choice = String(text ?? "").trim();

        if (!["1", "2"].includes(choice)) {
            return false;
        }

        // Lock and remove this selection before starting the download.
        pending.processing = true;
        pendingSelections.delete(key);

        await performDownload(
            sock,
            message,
            pending,
            choice
        );

        return true;
    },

    async execute(sock, message, args) {
        const jid = message.key.remoteJid;
        let statusKey = null;

        try {
            const input = getInput(args, message);

            if (!input) {
                return sock.sendMessage(
                    jid,
                    {
                        text:
                            "*Please provide a song name or Spotify link!*\n\n" +
                            "*Examples:*\n" +
                            ".spotify Shape of You Ed Sheeran\n" +
                            ".spotify https://open.spotify.com/track/..."
                    },
                    { quoted: message }
                );
            }

            const status = await sock.sendMessage(
                jid,
                { text: "*Fetching song info...*" },
                { quoted: message }
            );

            statusKey = status?.key;

            let track;
            let query = input;

            if (isSpotifyUrl(input)) {
                track = await getSpotifyInfo(input);

                if (!track.title) {
                    throw new Error("Couldn't identify the Spotify track.");
                }

                query = `${track.title} ${track.description || ""}`.trim();

            } else {
                track = {
                    title: input,
                    description: "",
                    artwork: "",
                    sourceUrl: ""
                };
            }

            const directVideoId = getYouTubeVideoId(query);
            const results = directVideoId
                ? [{ title: query, videoId: directVideoId, url: "https://www.youtube.com/watch?v=" + directVideoId }]
                : await searchYouTube(query);

            if (!results.length) {
                throw new Error("No matching YouTube results were found.");
            }

            const rankedVideos = rankResults(results, query);
            const video = rankedVideos[0] || null;

            if (!video) {
                throw new Error("Couldn't select a YouTube result.");
            }

            if (!isSpotifyUrl(input)) {
                track.title = video.title || input;
                track.description = video.author || "";
                track.artwork = await getHighQualityYouTubeArtwork(video);
            } else if (!track.artwork) {
                track.artwork = await getHighQualityYouTubeArtwork(video);
            }

            await editStatus(
                sock,
                jid,
                statusKey,
                "*Preparing download...*"
            );

            await sendSelection(
                sock,
                message,
                track,
                video,
                rankedVideos.slice(0, 5)
            );

            await editStatus(
                sock,
                jid,
                statusKey,
                ""
            ).catch(() => {});

        } catch (error) {
            console.error("[SPOTIFY]", error);

            const errorText =
                `*Download failed!*\n${error.message || "Please try again later."}`;

            if (statusKey) {
                await editStatus(
                    sock,
                    jid,
                    statusKey,
                    errorText
                ).catch(async () => {
                    await sock.sendMessage(
                        jid,
                        { text: errorText },
                        { quoted: message }
                    );
                });
            } else {
                await sock.sendMessage(
                    jid,
                    { text: errorText },
                    { quoted: message }
                );
            }
        }
    }
};
