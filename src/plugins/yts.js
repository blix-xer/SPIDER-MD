import { searchYouTube } from "../utils/kiraxmdProvider.js";

const PENDING_TTL_MS = 5 * 60 * 1000;
const pendingSearches = new Map();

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

function getSender(message) {
    return (
        message?.key?.participant ||
        message?.key?.remoteJid ||
        ""
    );
}

function getPendingKey(message) {
    const jid = message?.key?.remoteJid;
    const stanzaId = getContextInfo(message)?.stanzaId;

    return jid && stanzaId ? `${jid}:${stanzaId}` : null;
}

function formatViews(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        if (value >= 1_000_000) return (value / 1_000_000).toFixed(1) + "M";
        if (value >= 1_000) return (value / 1_000).toFixed(1) + "K";
        return String(value);
    }

    const text = String(value || "").trim();
    return text || "N/A";
}

function cleanLine(value, fallback = "N/A", maxLength = 160) {
    return String(value || fallback)
        .replace(/[\r\n]+/g, " ")
        .trim()
        .slice(0, maxLength) || fallback;
}

function searchResultText(query, results) {
    let text = "*YouTube Search Results*\n\n";
    text += `_Found ${results.length} results for:_ *${query}*\n\n`;

    results.forEach((video, index) => {
        text += `*${index + 1}.* ${cleanLine(video.title, "YouTube Video")} (${video.videoId})\n`;
        text += `   _Duration:_ ${cleanLine(video.duration)} | _Views:_ ${formatViews(video.views)}\n`;
        text += `   _Channel:_ ${cleanLine(video.channel)}\n\n`;
    });

    return text + "_Reply with a number (1-10) to see video details_";
}

async function sendVideoDetails(sock, message, video) {
    const jid = message.key.remoteJid;
    const caption =
        `_* ${cleanLine(video.title, "YouTube Video", 240)}*_\n\n`.replace("_* ", "_*") +
        `*Channel:* ${cleanLine(video.channel)}\n` +
        `*Duration:* ${cleanLine(video.duration)}\n` +
        `*Views:* ${formatViews(video.views)}\n` +
        (video.uploadedAt ? `*Uploaded:* ${cleanLine(video.uploadedAt)}\n` : "") +
        `\n*URL:* ${video.url}`;

    let thumbnailBuffer = null;
    const thumbnailUrl =
        video.thumbnail ||
        `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`;

    try {
        const response = await fetch(thumbnailUrl, {
            signal: AbortSignal.timeout(10000),
            headers: { "User-Agent": "Mozilla/5.0" }
        });

        const type = response.headers.get("content-type") || "";
        if (response.ok && type.startsWith("image/")) {
            const buffer = Buffer.from(await response.arrayBuffer());
            if (buffer.length && buffer.length <= 5 * 1024 * 1024) {
                thumbnailBuffer = buffer;
            }
        }
    } catch (error) {
        console.warn("[SPIDER-MD] YTS thumbnail unavailable:", error.message);
    }

    if (thumbnailBuffer) {
        await sock.sendMessage(
            jid,
            { image: thumbnailBuffer, caption },
            { quoted: message }
        );
    } else {
        await sock.sendMessage(
            jid,
            { text: caption },
            { quoted: message }
        );
    }
}

export const yts = {
    name: "yts",
    aliases: [],
    category: "SEARCH",
    description: "Search YouTube and view video details",

    hasPendingReply(message) {
        const key = getPendingKey(message);
        const item = key ? pendingSearches.get(key) : null;

        if (!item) return false;

        if (Date.now() > item.expires) {
            pendingSearches.delete(key);
            return false;
        }

        return true;
    },

    async handleReply(sock, message, text) {
        const context = getContextInfo(message);
        if (!context?.stanzaId || !context?.quotedMessage) return false;

        const key = getPendingKey(message);
        if (!key) return false;

        const item = pendingSearches.get(key);
        if (!item || item.processing) return false;

        if (getSender(message) !== item.sender) return false;

        if (Date.now() > item.expires) {
            pendingSearches.delete(key);
            await sock.sendMessage(
                message.key.remoteJid,
                { text: "This YouTube search has expired. Please search again." },
                { quoted: message }
            );
            return true;
        }

        const choice = String(text || "").trim();
        if (!/^\d+$/.test(choice)) return false;

        const index = Number(choice) - 1;
        if (index < 0 || index >= item.results.length) {
            await sock.sendMessage(
                message.key.remoteJid,
                { text: `Please reply with a number from 1 to ${item.results.length}.` },
                { quoted: message }
            );
            return true;
        }

        item.processing = true;
        pendingSearches.delete(key);

        await sendVideoDetails(sock, message, item.results[index]);
        return true;
    },

    async execute(sock, message, args) {
        const jid = message?.key?.remoteJid;
        if (!jid) return;

        const query = Array.isArray(args)
            ? args.join(" ").trim()
            : String(args || "").trim();

        const sendText = text =>
            sock.sendMessage(jid, { text }, { quoted: message });

        if (!query) {
            return sendText(
                "Please provide a search query!\nExample: .yts ncs music"
            );
        }

        let statusMessage;

        try {
            statusMessage = await sendText("Searching YouTube...");

            const results = await searchYouTube(query);

            if (!results.length) {
                if (statusMessage?.key) {
                    await sock.sendMessage(
                        jid,
                        { text: "_No results found!_" },
                        { edit: statusMessage.key }
                    );
                } else {
                    await sendText("_No results found!_");
                }
                return;
            }

            const responseText = searchResultText(query, results);

            const sent = statusMessage?.key
                ? await sock.sendMessage(
                    jid,
                    { text: responseText },
                    { edit: statusMessage.key }
                )
                : await sendText(responseText);

            if (!sent?.key?.id) {
                throw new Error("Could not create the YouTube results message.");
            }

            pendingSearches.set(
                `${jid}:${sent.key.id}`,
                {
                    sender: getSender(message),
                    results,
                    expires: Date.now() + PENDING_TTL_MS,
                    processing: false
                }
            );

            console.log(
                `[SPIDER-MD] YTS search completed: ${query} (${results.length} results)`
            );
        } catch (error) {
            console.error("[SPIDER-MD] YTS search error:", error);

            const errorText =
                `YouTube search failed: ${cleanLine(error.message, "Please try again later.", 300)}`;

            if (statusMessage?.key) {
                await sock.sendMessage(
                    jid,
                    { text: errorText },
                    { edit: statusMessage.key }
                );
            } else {
                await sendText(errorText);
            }
        }
    }
};
