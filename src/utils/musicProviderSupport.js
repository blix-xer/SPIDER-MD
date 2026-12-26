const API_BASE = (
    process.env.KIRAXMD_API ||
    "https://kiraxmd-api.onrender.com"
).replace(/\/+$/, "");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36";

const RETRYABLE_STATUS = new Set([403, 408, 425, 429, 500, 502, 503, 504]);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isRetryable(error) {
    return !error?.status || RETRYABLE_STATUS.has(Number(error.status));
}

function extractVideoId(value) {
    try {
        const url = new URL(value);
        const host = url.hostname.toLowerCase().replace(/^www\./, "");
        if (!["youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"].includes(host)) {
            return null;
        }

        let id = null;
        if (host === "youtu.be") {
            id = url.pathname.split("/").filter(Boolean)[0];
        } else if (url.pathname === "/watch") {
            id = url.searchParams.get("v");
        } else {
            id = url.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/)?.[1];
        }

        return /^[\w-]{11}$/.test(id || "") ? id : null;
    } catch {
        return null;
    }
}

async function requestJson(path, params = {}, timeoutMs = 45000) {
    const url = new URL(API_BASE + path);
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) {
            url.searchParams.set(key, String(value));
        }
    }

    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const response = await fetch(url, {
                headers: {
                    "user-agent": USER_AGENT,
                    accept: "application/json"
                },
                signal: AbortSignal.timeout(timeoutMs)
            });

            const body = await response.text();
            let data;

            try {
                data = JSON.parse(body);
            } catch {
                const error = new Error(
                    "Music provider returned an invalid response (HTTP " +
                    response.status + ")."
                );
                error.status = response.status >= 400 ? response.status : undefined;
                throw error;
            }

            if (!response.ok) {
                const error = new Error(
                    data?.error || data?.message || ("Music provider HTTP " + response.status)
                );
                error.status = response.status;
                throw error;
            }

            if (!data || ![true, "success"].includes(data.status)) {
                const error = new Error(
                    data?.error || data?.message || "Music provider returned no result."
                );
                error.status = Number(data?.statusCode) || 502;
                throw error;
            }

            return data;
        } catch (error) {
            lastError = error;
            if (attempt === 3 || !isRetryable(error)) break;
            await sleep(attempt * 1000);
        }
    }

    throw lastError || new Error("Music provider request failed.");
}

function getMediaUrl(data, kind) {
    const result = data?.result;
    const keys = kind === "audio"
        ? ["mp3", "audio_url", "stream_url", "download", "url"]
        : ["url", "download", "video", "stream_url"];

    let candidate = null;

    if (typeof result === "string") {
        candidate = result;
    } else if (Array.isArray(result)) {
        for (const item of result) {
            if (typeof item === "string") {
                candidate = item;
            } else if (item && typeof item === "object") {
                candidate = keys.map(key => item[key]).find(value => typeof value === "string");
            }
            if (candidate) break;
        }
    } else if (result && typeof result === "object") {
        candidate = keys.map(key => result[key]).find(value => typeof value === "string");
    }

    if (!candidate && typeof data?.url === "string") candidate = data.url;

    if (typeof candidate !== "string" || !/^https?:\/\//i.test(candidate)) {
        throw new Error("Music provider did not return a valid media URL.");
    }

    return candidate;
}

const IP_LOCKED_HOSTS = /(?:^|\.)(?:yt-dl\.click|cnv\.cx|googlevideo\.com)$/i;

function getStreamUrl(rawUrl, kind = "video") {
    const parsed = new URL(rawUrl);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("Media provider returned an unsupported URL.");
    if (IP_LOCKED_HOSTS.test(parsed.hostname)) {
        const proxy = new URL(API_BASE + "/api/ytstream");
        proxy.searchParams.set("url", rawUrl);
        proxy.searchParams.set("type", kind);
        return proxy.toString();
    }
    return rawUrl;
}

export async function downloadVideoUrl(url, maxBytes = 64 * 1024 * 1024) {
    return fetchMediaBuffer(getStreamUrl(url, "video"), maxBytes, 180000);
}

async function fetchMediaBuffer(url, maxBytes, timeoutMs = 120000) {
    let lastError;

    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const response = await fetch(url, {
                headers: {
                    "user-agent": USER_AGENT,
                    accept: "*/*"
                },
                signal: AbortSignal.timeout(timeoutMs)
            });

            if (!response.ok) {
                const error = new Error("Media download failed: HTTP " + response.status);
                error.status = response.status;
                throw error;
            }

            const contentType = (response.headers.get("content-type") || "").toLowerCase();
            if (contentType.includes("text/html") || contentType.includes("application/json")) {
                throw new Error("Music provider returned a webpage instead of media.");
            }

            const length = Number(response.headers.get("content-length") || 0);
            if (length > maxBytes) {
                throw new Error("Downloaded media exceeds the configured WhatsApp file limit.");
            }

            const buffer = Buffer.from(await response.arrayBuffer());
            if (!buffer.length) throw new Error("Downloaded media is empty.");
            if (buffer.length > maxBytes) {
                throw new Error("Downloaded media exceeds the configured WhatsApp file limit.");
            }

            return buffer;
        } catch (error) {
            lastError = error;
            if (attempt === 3 || !isRetryable(error)) break;
            await sleep(attempt * 1000);
        }
    }

    throw lastError || new Error("Media download failed.");
}

export async function searchNoraYouTube(query) {
    const data = await requestJson("/api/yts", { q: query });
    const entries = Array.isArray(data.result) ? data.result : [];

    return entries.map(item => {
        const rawUrl = item?.url || item?.webpage_url || "";
        const id = item?.videoId || item?.id || extractVideoId(rawUrl);
        if (!id || !/^[\w-]{11}$/.test(id)) return null;

        return {
            title: item?.title || item?.fulltitle || "YouTube Video",
            videoId: id,
            url: "https://www.youtube.com/watch?v=" + id,
            duration: item?.duration_string || item?.duration || "Unknown",
            author: item?.channel || item?.author || item?.uploader || "Unknown"
        };
    }).filter(Boolean);
}

export async function downloadNoraAudio(videoUrl, maxBytes = 100 * 1024 * 1024) {
    const data = await requestJson("/api/yta", { url: videoUrl }, 60000);
    return fetchMediaBuffer(getMediaUrl(data, "audio"), maxBytes);
}

export async function downloadNoraVideo(videoUrl, quality = "2160", maxBytes = 64 * 1024 * 1024) {
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const data = await requestJson("/api/ytv", { url: videoUrl, quality }, 90000);
            return await downloadVideoUrl(getMediaUrl(data, "video"), maxBytes);
        } catch (error) {
            lastError = error;
            if (attempt === 3 || !isRetryable(error)) break;
            await sleep(attempt * 1500);
        }
    }
    throw lastError || new Error("Video download failed.");
}

export async function downloadNoraSpotifyAudio(query, maxBytes = 50 * 1024 * 1024) {
    let spotifyUrl = String(query || "").trim();

    let isSpotifyUrl = false;
    try {
        const host = new URL(spotifyUrl).hostname.toLowerCase();
        isSpotifyUrl = ["open.spotify.com", "spotify.com", "spotify.link"].includes(host);
    } catch {}

    if (!isSpotifyUrl) {
        const search = await requestJson(
            "/api/spotifysearch",
            { q: spotifyUrl, limit: 1 }
        );
        const first = Array.isArray(search.result) ? search.result[0] : null;
        spotifyUrl = first?.spotify_url || first?.url || "";
    }

    if (!spotifyUrl) throw new Error("No Spotify result was found.");

    const data = await requestJson("/api/spotify", { url: spotifyUrl }, 90000);
    const result = data?.result || {};
    const mediaUrl = getMediaUrl({ result: { mp3: result.mp3 } }, "audio");
    const buffer = await fetchMediaBuffer(mediaUrl, maxBytes, 180000);

    return {
        title: result.title || "",
        buffer
    };
}
