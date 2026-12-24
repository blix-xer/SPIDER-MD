const API_BASE = String(
    process.env.KIRAXMD_API || "https://kiraxmd-api.onrender.com"
).replace(/\/+$/, "");

export const KIRAXMD_YTS_ENDPOINT = API_BASE + "/api/yts";
export const KIRAXMD_YTA_ENDPOINT = API_BASE + "/api/yta";

function videoIdFrom(value) {
    const text = String(value || "").trim();

    if (/^[\w-]{11}$/.test(text)) return text;

    try {
        const url = new URL(text);
        const host = url.hostname.toLowerCase();

        if (host === "youtu.be" || host === "www.youtu.be") {
            return url.pathname.split("/").filter(Boolean)[0] || null;
        }

        if (
            host === "youtube.com" ||
            host === "www.youtube.com" ||
            host === "m.youtube.com" ||
            host === "music.youtube.com"
        ) {
            if (url.pathname === "/watch") return url.searchParams.get("v");
            return url.pathname.match(/^\/(?:shorts|live|embed|v)\/([\w-]{11})/)?.[1] || null;
        }
    } catch {}

    return null;
}

function textValue(value, fallback = "") {
    if (typeof value === "string" || typeof value === "number") {
        return String(value).trim() || fallback;
    }

    if (value && typeof value === "object") {
        return (
            textValue(value.name) ||
            textValue(value.title) ||
            textValue(value.simpleText) ||
            (Array.isArray(value.runs)
                ? value.runs.map(item => item?.text || "").join("").trim()
                : "") ||
            fallback
        );
    }

    return fallback;
}

function normalizeVideo(video) {
    const id = videoIdFrom(
        video?.videoId ||
        video?.video_id ||
        video?.id ||
        video?.url ||
        video?.link
    );

    if (!/^[\w-]{11}$/.test(id || "")) return null;

    const thumbnails = video?.thumbnails || video?.thumbnail?.thumbnails;
    const thumbnail = Array.isArray(thumbnails)
        ? thumbnails.at(-1)?.url
        : textValue(video?.thumbnail || video?.thumbnail_url);

    return {
        videoId: id,
        url: "https://www.youtube.com/watch?v=" + id,
        title: textValue(video?.title || video?.name, "YouTube Video"),
        duration: textValue(
            video?.duration ||
            video?.duration_string ||
            video?.length ||
            video?.timestamp,
            "N/A"
        ),
        views: video?.views || video?.view_count || video?.viewCount || "N/A",
        channel: textValue(
            video?.channel?.name ||
            video?.channel ||
            video?.uploader ||
            video?.author,
            "N/A"
        ),
        uploadedAt: textValue(
            video?.uploadedAt ||
            video?.uploaded_at ||
            video?.published ||
            video?.publishedTime,
            ""
        ),
        thumbnail: thumbnail || ""
    };
}

async function readJsonResponse(response, label) {
    const body = await response.text();
    let data;

    try {
        data = JSON.parse(body);
    } catch {
        throw new Error(label + " returned invalid JSON (HTTP " + response.status + ").");
    }

    if (!response.ok) {
        throw new Error(
            data?.message ||
            data?.error ||
            label + " returned HTTP " + response.status + "."
        );
    }

    if (data?.status !== true) {
        throw new Error(
            data?.message ||
            data?.error ||
            label + " did not return a successful status."
        );
    }

    return data;
}

export async function searchYouTube(query) {
    const value = String(query || "").trim();
    if (!value) throw new Error("A YouTube search query is required.");

    const endpoint = new URL(KIRAXMD_YTS_ENDPOINT);
    endpoint.searchParams.set("q", value);

    let lastError;

    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const response = await fetch(endpoint, {
                headers: {
                    "User-Agent": "Mozilla/5.0",
                    "Accept": "application/json"
                },
                signal: AbortSignal.timeout(45000)
            });

            const data = await readJsonResponse(response, "KIRAXMD YouTube search");
            const entries = Array.isArray(data.result)
                ? data.result
                : Array.isArray(data.result?.videos)
                    ? data.result.videos
                    : Array.isArray(data.result?.items)
                        ? data.result.items
                        : [];

            return entries
                .map(normalizeVideo)
                .filter(Boolean)
                .slice(0, 10);
        } catch (error) {
            lastError = error;

            if (attempt < 3) {
                await new Promise(resolve =>
                    setTimeout(resolve, attempt * 700)
                );
            }
        }
    }

    throw new Error(
        "KIRAXMD YouTube search failed after 3 attempts: " +
        (lastError?.message || "Unknown error")
    );
}

export async function downloadYouTubeAudio(videoUrl) {
    const videoId = videoIdFrom(videoUrl);
    if (!videoId) throw new Error("A valid YouTube video URL is required.");

    const endpoint = new URL(KIRAXMD_YTA_ENDPOINT);
    endpoint.searchParams.set(
        "url",
        "https://www.youtube.com/watch?v=" + videoId
    );

    const response = await fetch(endpoint, {
        headers: {
            "User-Agent": "Mozilla/5.0",
            "Accept": "application/json"
        },
        signal: AbortSignal.timeout(90000)
    });

    const data = await readJsonResponse(response, "KIRAXMD audio service");
    const result = data.result || data.data || {};
    const downloadValue =
        result.audio_url ||
        result.download ||
        result.download_url ||
        result.url;

    const downloadUrl = typeof downloadValue === "string"
        ? downloadValue
        : downloadValue?.url || downloadValue?.link;

    if (!downloadUrl) {
        throw new Error("KIRAXMD did not return an audio download URL.");
    }

    const audioUrl = new URL(downloadUrl, API_BASE);
    if (audioUrl.protocol !== "https:") {
        throw new Error("KIRAXMD returned a non-secure audio URL.");
    }

    const audioResponse = await fetch(audioUrl, {
        headers: {
            "User-Agent": "Mozilla/5.0",
            "Accept": "audio/*,application/octet-stream"
        },
        signal: AbortSignal.timeout(90000)
    });

    if (!audioResponse.ok) {
        throw new Error("Audio retrieval failed (HTTP " + audioResponse.status + ").");
    }

    const contentType = String(
        audioResponse.headers.get("content-type") || ""
    ).split(";")[0].trim().toLowerCase();

    if (
        contentType.includes("json") ||
        contentType.includes("text/html") ||
        contentType.startsWith("text/")
    ) {
        throw new Error("KIRAXMD returned a webpage or error instead of audio.");
    }

    const audioBuffer = Buffer.from(await audioResponse.arrayBuffer());
    if (!audioBuffer.length) {
        throw new Error("KIRAXMD returned an empty audio file.");
    }

    if (audioBuffer.length > 50 * 1024 * 1024) {
        throw new Error("The returned audio file exceeds the 50 MB safety limit.");
    }

    return {
        audio: audioBuffer,
        title: textValue(result.title, "SPIDER-MD Audio"),
        mimetype: contentType.startsWith("audio/")
            ? contentType
            : "audio/mpeg"
    };
}

export default {
    KIRAXMD_YTS_ENDPOINT,
    KIRAXMD_YTA_ENDPOINT,
    searchYouTube,
    downloadYouTubeAudio
};
