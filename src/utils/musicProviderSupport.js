const API_BASES = [
    process.env.NORA_API || "https://nora-api-3u2w.onrender.com",
    process.env.KIRAXMD_API || "https://kiraxmd-api.onrender.com"
].map(value => String(value || "").replace(/\/+$/, ""))
 .filter((value, index, values) => /^https?:\/\//i.test(value) && values.indexOf(value) === index);

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36";

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isRetryable(error) {
    return !error?.status || RETRYABLE_STATUS.has(Number(error.status));
}

function extractVideoId(value) {
    try {
        const url = new URL(value);
        const host = url.hostname.toLowerCase().replace(/^www\./, "");
        if (!["youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"].includes(host)) return null;

        let id = null;
        if (host === "youtu.be") id = url.pathname.split("/").filter(Boolean)[0];
        else if (url.pathname === "/watch") id = url.searchParams.get("v");
        else id = url.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/)?.[1];

        return /^[\w-]{11}$/.test(id || "") ? id : null;
    } catch {
        return null;
    }
}

function getMediaUrl(data, kind) {
    const result = data?.result;
    const keys = kind === "audio"
        ? ["mp3", "audio_url", "audioUrl", "audio", "stream_url", "streamUrl", "download_url", "downloadUrl", "download", "url"]
        : ["video_url", "videoUrl", "mp4", "url", "download_url", "downloadUrl", "download", "video", "stream_url", "streamUrl"];

    let candidate = null;
    const readCandidate = value => {
        if (typeof value === "string") return value;
        if (value && typeof value === "object") {
            return keys.map(key => value[key]).find(item => typeof item === "string") ||
                value.url || value.download_url || null;
        }
        return null;
    };

    if (typeof result === "string") candidate = result;
    else if (Array.isArray(result)) {
        for (const item of result) {
            candidate = readCandidate(item);
            if (candidate) break;
        }
    } else if (result && typeof result === "object") {
        candidate = readCandidate(result);
    }

    if (!candidate) {
        candidate = readCandidate(data?.data) || readCandidate(data?.media) || readCandidate(data);
    }
    if (!candidate && typeof data?.url === "string") candidate = data.url;
    if (typeof candidate !== "string" || !/^https?:\/\//i.test(candidate)) {
        throw new Error("Music provider did not return a valid " + kind + " media URL.");
    }
    return candidate;
}

const IP_LOCKED_HOSTS = /(?:^|\.)(?:yt-dl\.click|cnv\.cx|googlevideo\.com)$/i;

function getStreamUrl(rawUrl, kind = "video", base = API_BASES[0]) {
    const parsed = new URL(rawUrl);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("Music provider returned an unsupported URL.");
    if (IP_LOCKED_HOSTS.test(parsed.hostname)) {
        const proxy = new URL(base + "/api/ytstream");
        proxy.searchParams.set("url", rawUrl);
        proxy.searchParams.set("type", kind);
        return proxy.toString();
    }
    return rawUrl;
}

async function requestJson(path, params = {}, timeoutMs = 45000, providerBases = API_BASES) {
    if (!API_BASES.length) throw new Error("No music provider API is configured.");
    let lastError;

    for (const base of providerBases) {
        const url = new URL(base + path);
        for (const [key, value] of Object.entries(params)) {
            if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
        }

        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                const response = await fetch(url, {
                    headers: { "user-agent": USER_AGENT, accept: "application/json" },
                    signal: AbortSignal.timeout(timeoutMs)
                });
                const body = await response.text();
                let data;

                try {
                    data = JSON.parse(body);
                } catch {
                    const error = new Error("Music provider returned invalid JSON (HTTP " + response.status + ").");
                    error.status = response.status >= 400 ? response.status : undefined;
                    throw error;
                }

                if (!response.ok) {
                    const error = new Error(data?.error || data?.errorMsg || data?.message || ("Music provider HTTP " + response.status));
                    error.status = response.status;
                    throw error;
                }

                if (!data || ![true, "success", "ok"].includes(data.status)) {
                    const error = new Error(data?.error || data?.errorMsg || data?.message || "Music provider returned no result.");
                    error.status = Number(data?.statusCode) || 502;
                    throw error;
                }

                return { data, base };
            } catch (error) {
                lastError = error;
                if (attempt === 3 || !isRetryable(error)) break;
                await sleep(attempt * 900);
            }
        }
    }

    throw lastError || new Error("Music provider request failed.");
}

async function fetchMediaBuffer(url, maxBytes, timeoutMs = 120000) {
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const response = await fetch(url, {
                headers: { "user-agent": USER_AGENT, accept: "*/*" },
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
            if (length > maxBytes) throw new Error("Downloaded media exceeds the configured WhatsApp file limit.");

            const buffer = Buffer.from(await response.arrayBuffer());
            if (!buffer.length) throw new Error("Downloaded media is empty.");
            if (buffer.length > maxBytes) throw new Error("Downloaded media exceeds the configured WhatsApp file limit.");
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
    const { data } = await requestJson("/api/yts", { q: query });
    const entries = Array.isArray(data.result) ? data.result : [];

    return entries.map(item => {
        const rawUrl = item?.url || item?.webpage_url || "";
        const id = item?.videoId || item?.id || extractVideoId(rawUrl);
        if (!id || !/^[\w-]{11}$/.test(id)) return null;

        return {
            title: item?.title || item?.fulltitle || "YouTube Video",
            videoId: id,
            url: "https://www.youtube.com/watch?v=" + id,
            artwork: item?.thumbnail || item?.image || item?.artwork || "",
            duration: item?.duration_string || item?.duration || "Unknown",
            author: item?.channel || item?.author || item?.uploader || "Unknown"
        };
    }).filter(Boolean);
}

async function downloadFromProviderEndpoints(path, params, kind, maxBytes, requestTimeoutMs, mediaTimeoutMs) {
    if (!API_BASES.length) throw new Error("No music provider API is configured.");
    let lastError;

    // Try each configured provider all the way through the media transfer.
    // A provider may return valid JSON but its actual media URL can still be blocked.
    for (const base of API_BASES) {
        try {
            const { data, base: providerBase } = await requestJson(
                path,
                params,
                requestTimeoutMs,
                [base]
            );
            const mediaUrl = getMediaUrl(data, kind);
            const buffer = await fetchMediaBuffer(
                getStreamUrl(mediaUrl, kind, providerBase),
                maxBytes,
                mediaTimeoutMs
            );
            console.log("[SPIDER-MD] " + kind + " provider succeeded:", providerBase);
            return { data, buffer };
        } catch (error) {
            lastError = error;
            console.warn(
                "[SPIDER-MD] " + kind + " provider failed; trying next provider:",
                base,
                error?.message || error
            );
        }
    }

    throw lastError || new Error("All configured " + kind + " providers failed.");
}

export async function downloadNoraAudio(videoUrl, maxBytes = 100 * 1024 * 1024) {
    const { buffer } = await downloadFromProviderEndpoints(
        "/api/yta",
        { url: videoUrl },
        "audio",
        maxBytes,
        75000,
        240000
    );
    return buffer;
}

export async function downloadVideoUrl(url, maxBytes = 64 * 1024 * 1024) {
    return fetchMediaBuffer(getStreamUrl(url, "video"), maxBytes, 240000);
}

export async function downloadNoraVideo(videoUrl, quality = "2160", maxBytes = 64 * 1024 * 1024) {
    const { buffer } = await downloadFromProviderEndpoints(
        "/api/ytv",
        { url: videoUrl, quality },
        "video",
        maxBytes,
        120000,
        300000
    );
    return buffer;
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

export async function downloadNoraSpotifyAudio(query, maxBytes = 50 * 1024 * 1024) {
    let spotifyUrl = String(query || "").trim();

    if (!isSpotifyUrl(spotifyUrl)) {
        const { data } = await requestJson("/api/spotifysearch", { q: spotifyUrl, limit: 1 });
        const first = Array.isArray(data.result) ? data.result[0] : null;
        spotifyUrl = first?.spotify_url || first?.spotifyUrl || first?.url || "";
    }

    if (!isSpotifyUrl(spotifyUrl)) throw new Error("No Spotify result was found.");

    const { data, base } = await requestJson("/api/spotify", { url: spotifyUrl }, 90000);
    const result = data?.result || {};
    const mediaUrl = getMediaUrl({ result: result.mp3 || result.audio_url || result.url }, "audio");
    const buffer = await fetchMediaBuffer(getStreamUrl(mediaUrl, "audio", base), maxBytes, 180000);

    return { title: result.title || result.name || "", buffer };
}
