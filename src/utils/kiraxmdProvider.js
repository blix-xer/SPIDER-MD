const API_BASE = String(
    process.env.KIRAXMD_API || "https://kiraxmd-api.onrender.com"
).replace(/\/+$/, "");

export const KIRAXMD_YTS_ENDPOINT = `${API_BASE}/api/yts`;
export const KIRAXMD_YTA_ENDPOINT = `${API_BASE}/api/yta`;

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
        url: `https://www.youtube.com/watch?v=${id}`,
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

            const body = await response.text();
            let data;

            try {
                data = JSON.parse(body);
            } catch {
                throw new Error(
                    `KIRAXMD returned invalid JSON (HTTP ${response.status}).`
                );
            }

            if (!response.ok) {
                throw new Error(
                    data?.message ||
                    data?.error ||
                    `KIRAXMD returned HTTP ${response.status}.`
                );
            }

            if (data?.status !== true) {
                throw new Error(
                    data?.message ||
                    data?.error ||
                    "KIRAXMD search did not return a successful status."
                );
            }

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
        `KIRAXMD YouTube search failed after 3 attempts: ${lastError?.message || "Unknown error"}`
    );
}

export default {
    KIRAXMD_YTS_ENDPOINT,
    KIRAXMD_YTA_ENDPOINT,
    searchYouTube
};
