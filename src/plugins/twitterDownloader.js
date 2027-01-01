const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
const MAX_MEDIA_ITEMS = 4;
const USER_AGENT = "Mozilla/5.0 (compatible; SPIDER-MD/1.1; +https://github.com/blix-xer/SPIDER-MD)";

function unwrap(content) {
    let current = content || {};
    for (let i = 0; i < 10; i++) {
        const wrapped = current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message ||
            current.documentWithCaptionMessage?.message;
        if (!wrapped) break;
        current = wrapped;
    }
    return current;
}

function getQuotedText(message) {
    const content = unwrap(message?.message);
    const context = content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo;
    const quoted = unwrap(context?.quotedMessage);
    return String(
        quoted.conversation ||
        quoted.extendedTextMessage?.text ||
        quoted.imageMessage?.caption ||
        quoted.videoMessage?.caption ||
        quoted.documentMessage?.caption ||
        ""
    ).trim();
}

function getTweetId(input) {
    const matches = String(input || "").match(/https?:\/\/[^\s]+/gi) || [];
    for (const raw of matches) {
        const cleaned = raw.replace(/[)\]}>.,!?]+$/g, "");
        try {
            const url = new URL(cleaned);
            const host = url.hostname.toLowerCase().replace(/^www\./, "");
            if (!["x.com", "twitter.com", "mobile.twitter.com"].includes(host)) continue;
            const id = url.pathname.match(/\/status(?:es)?\/(\d+)/i)?.[1];
            if (id && /^\d{10,25}$/.test(id)) return id;
        } catch {}
    }
    throw new Error("Provide a public X/Twitter post link containing a status ID.");
}

function normalizeVxMedia(data) {
    const items = Array.isArray(data?.media_extended) ? data.media_extended : [];
    return items.map(item => ({
        url: item?.url || "",
        type: String(item?.type || "").toLowerCase(),
        thumbnail: item?.thumbnail_url || item?.thumbnail || ""
    })).filter(item => item.url);
}

function normalizeFxMedia(data) {
    const media = data?.tweet?.media || {};
    const videos = Array.isArray(media.videos) ? media.videos : [];
    const photos = Array.isArray(media.photos) ? media.photos : [];
    const all = Array.isArray(media.all) ? media.all : [];
    const items = [];

    for (const item of [...videos, ...photos, ...all]) {
        let url = item?.url || item?.src || "";
        const variants = Array.isArray(item?.variants) ? item.variants : [];
        if (!url && variants.length) {
            const best = [...variants].sort((a, b) => Number(b?.bitrate || 0) - Number(a?.bitrate || 0))[0];
            url = best?.url || "";
        }
        if (!url && typeof item === "string") url = item;
        if (!url) continue;

        const type = String(item?.type || (videos.includes(item) ? "video" : "photo")).toLowerCase();
        items.push({ url, type, thumbnail: item?.thumbnail_url || item?.thumbnail || "" });
    }

    return items;
}

async function fetchTweetMedia(id) {
    const errors = [];
    try {
        const response = await fetch("https://api.vxtwitter.com/Twitter/status/" + id, {
            headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
            signal: AbortSignal.timeout(20000)
        });
        if (!response.ok) throw new Error("VxTwitter returned HTTP " + response.status);
        const data = await response.json();
        const media = normalizeVxMedia(data);
        if (media.length) return { title: data?.text || data?.title || "X/Twitter media", media };
        errors.push("VxTwitter returned no media.");
    } catch (error) {
        errors.push("VxTwitter: " + String(error?.message || error));
    }

    try {
        const response = await fetch("https://api.fxtwitter.com/i/status/" + id, {
            headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
            signal: AbortSignal.timeout(20000)
        });
        if (!response.ok) throw new Error("FxTwitter returned HTTP " + response.status);
        const data = await response.json();
        const media = normalizeFxMedia(data);
        if (media.length) {
            return {
                title: data?.tweet?.text || data?.tweet?.author?.name || "X/Twitter media",
                media
            };
        }
        errors.push("FxTwitter returned no media.");
    } catch (error) {
        errors.push("FxTwitter: " + String(error?.message || error));
    }

    throw new Error(errors.join(" "));
}

function isTwitterMediaHost(hostname) {
    const host = String(hostname || "").toLowerCase();
    return host === "twimg.com" || host.endsWith(".twimg.com");
}

async function downloadMedia(url) {
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        throw new Error("The media provider returned an invalid URL.");
    }
    if (parsed.protocol !== "https:" || !isTwitterMediaHost(parsed.hostname)) {
        throw new Error("The media provider returned an unsupported media host.");
    }

    const response = await fetch(parsed, {
        redirect: "follow",
        headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
        signal: AbortSignal.timeout(90000)
    });
    if (!response.ok) throw new Error("Media download returned HTTP " + response.status);

    let finalHost = "";
    try { finalHost = new URL(response.url).hostname; } catch {}
    if (!isTwitterMediaHost(finalHost)) throw new Error("Media redirected to an unsupported host.");

    const mimetype = String(response.headers.get("content-type") || "application/octet-stream")
        .split(";")[0].trim().toLowerCase();
    if (mimetype.includes("text/html") || mimetype.includes("application/json")) {
        throw new Error("The media provider returned a webpage instead of media.");
    }

    const length = Number(response.headers.get("content-length") || 0);
    if (length > MAX_MEDIA_BYTES) throw new Error("Media exceeds the 64 MB WhatsApp limit.");
    if (!response.body) throw new Error("The media response was empty.");

    const chunks = [];
    let total = 0;
    const reader = response.body.getReader();
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_MEDIA_BYTES) {
                await reader.cancel();
                throw new Error("Media exceeds the 64 MB WhatsApp limit.");
            }
            chunks.push(Buffer.from(value));
        }
    } finally {
        reader.releaseLock();
    }

    const buffer = Buffer.concat(chunks);
    if (!buffer.length) throw new Error("The media download was empty.");
    return { buffer, mimetype };
}

function mediaKind(item, mimetype) {
    const type = String(item?.type || "").toLowerCase();
    if (type.includes("video") || type.includes("gif") || mimetype.startsWith("video/")) return "video";
    if (type.includes("photo") || type.includes("image") || mimetype.startsWith("image/")) return "image";
    return "";
}

export const twitter = {
    name: "twitter",
    aliases: ["xdl", "tw"],
    category: "DOWNLOAD",
    description: "Download public X/Twitter post media",

    async execute(sock, message, args = []) {
        const jid = message?.key?.remoteJid;
        if (!jid) return;

        const input = [
            Array.isArray(args) ? args.join(" ") : String(args || ""),
            getQuotedText(message)
        ].filter(Boolean).join(" ");
        const sendText = text => sock.sendMessage(jid, { text }, { quoted: message });

        try {
            const id = getTweetId(input);
            await sendText("_Downloading X/Twitter media..._");
            const result = await fetchTweetMedia(id);
            const items = result.media.slice(0, MAX_MEDIA_ITEMS);
            let sent = 0;

            for (const item of items) {
                const media = await downloadMedia(item.url);
                const kind = mediaKind(item, media.mimetype);

                if (kind === "image") {
                    await sock.sendMessage(jid, {
                        image: media.buffer,
                        mimetype: media.mimetype.startsWith("image/") ? media.mimetype : "image/jpeg",
                        caption: sent === 0 ? String(result.title || "X/Twitter media").slice(0, 500) : ""
                    }, { quoted: message });
                } else if (kind === "video") {
                    await sock.sendMessage(jid, {
                        video: media.buffer,
                        mimetype: media.mimetype.startsWith("video/") ? media.mimetype : "video/mp4",
                        fileName: "X-Twitter-Video.mp4",
                        caption: sent === 0 ? String(result.title || "X/Twitter media").slice(0, 500) : ""
                    }, { quoted: message });
                } else {
                    continue;
                }
                sent++;
            }

            if (!sent) throw new Error("No supported image or video media was found in that post.");
            console.log("[SPIDER-MD] X/Twitter media downloaded:", id, "| items:", sent);
        } catch (error) {
            console.error("[SPIDER-MD] X/Twitter downloader failed:", error?.message || error);
            await sendText("X/Twitter download failed: " + String(error?.message || error).slice(0, 500));
        }
    }
};
