import { downloadMediaMessage } from "@whiskeysockets/baileys";
function getContent(message) {
    let content = message?.message || {};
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
    return content;
}

function getContext(message) {
    const content = getContent(message);
    const visited = new WeakSet();

    function find(node, depth = 0) {
        if (!node || typeof node !== "object" || depth > 12 || visited.has(node)) {
            return null;
        }
        visited.add(node);

        const info = node.contextInfo;
        if (info && typeof info === "object" &&
            (info.quotedMessage || info.stanzaId)) {
            return info;
        }

        for (const [key, value] of Object.entries(node)) {
            if (key === "contextInfo") continue;
            const found = find(value, depth + 1);
            if (found) return found;
        }
        return null;
    }

    return find(content) || {};
}

function getQuotedMessage(message) {
    return getContext(message).quotedMessage || null;
}

function getQuotedParticipant(message) {
    return getContext(message).participant || "";
}

function getTargetJid(sock, message, args) {
    const context = getContext(message);
    const mentioned = context.mentionedJid?.[0];
    const quoted = getQuotedParticipant(message);
    const raw = mentioned || quoted || args.join("").trim();
    if (raw && String(raw).includes("@")) {
        const normalized = String(raw).replace(/:\d+@/, "@");
        return normalized.endsWith("@s.whatsapp.net") || normalized.endsWith("@c.us")
            ? normalized
            : "";
    }
    const digits = String(raw || "").replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) return "";
    return digits + "@s.whatsapp.net";
}

function chatJid(message) {
    return String(message?.key?.remoteJid || "");
}

function reply(sock, message, text) {
    return sock.sendMessage(chatJid(message), { text }, { quoted: message });
}

function clean(value, max = 500) {
    return String(value || "")
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);
}

async function whois(sock, message, args) {
    const target = getTargetJid(sock, message, args) ||
        (!chatJid(message).endsWith("@g.us") ? chatJid(message) : "");
    if (!target) {
        return reply(sock, message,
            "_Reply to a user's message, mention them, or provide their number._\n_Example: .whois 919876543210_");
    }

    const number = target.split("@")[0].split(":")[0];
    let statusText = "Not available or hidden by privacy settings";
    let statusDate = "";

    if (typeof sock.fetchStatus === "function") {
        try {
            const result = await sock.fetchStatus(target);
            const item = Array.isArray(result) ? result[0] : result;
            const status = item?.status;
            if (typeof status === "string" && status.trim()) {
                statusText = clean(status, 500);
            } else if (status && typeof status.status === "string" && status.status.trim()) {
                statusText = clean(status.status, 500);
                if (status.setAt) {
                    const date = new Date(status.setAt);
                    if (!Number.isNaN(date.getTime())) statusDate = date.toLocaleString();
                }
            }
        } catch {
            // Respect unavailable/private status data and continue with public details.
        }
    }

    let picture = "";
    if (typeof sock.profilePictureUrl === "function") {
        try {
            picture = await sock.profilePictureUrl(target, "image");
        } catch {
            // Profile pictures may be hidden by the account's privacy settings.
        }
    }

    let pushName = "";
    if (target === message?.key?.participant) pushName = message.pushName || "";
    if (!pushName && target === message?.key?.remoteJid) pushName = message.pushName || "";

    const lines = [
        "*WhatsApp User Information*",
        "",
        "*Name:* " + clean(pushName || "Not available", 100),
        "*Number:* " + number,
        "*About:* " + statusText,
        statusDate ? "*About updated:* " + statusDate : "",
        "*WhatsApp:* https://wa.me/" + number
    ].filter(Boolean);

    const caption = lines.join("\n");
    if (picture && /^https:\/\//i.test(picture)) {
        return sock.sendMessage(chatJid(message), {
            image: { url: picture },
            caption
        }, { quoted: message });
    }
    return reply(sock, message, caption);
}

async function wame(sock, message, args) {
    const target = getTargetJid(sock, message, args);
    if (!target) {
        return reply(sock, message,
            "_Reply to a user's message, mention them, or provide their number._\n_Example: .wm @user_");
    }
    const number = target.split("@")[0].split(":")[0];
    return reply(sock, message, "https://wa.me/" + number);
}

async function saveQuoted(sock, message) {
    const context = getContext(message);
    const quoted = context.quotedMessage;
    const stanzaId = context.stanzaId;

    if (!quoted || !stanzaId) {
        return reply(sock, message, "_Reply to the message you want to save._");
    }

    const selfJid = String(
        sock?.user?.id || sock?.user?.lid || sock?.user?.phoneNumber || ""
    ).replace(/:\d+@/, "@");

    if (!selfJid) {
        return reply(sock, message, "_I couldn't identify my own WhatsApp chat._");
    }

    try {
        const invokingChat = chatJid(message);
        const sourceRemoteJid = String(
            context.remoteJid ||
            (context.participant && !invokingChat.endsWith("@g.us")
                ? "status@broadcast"
                : invokingChat)
        );

        const forwardedMessage = {
            key: {
                remoteJid: sourceRemoteJid,
                id: stanzaId,
                fromMe: context.fromMe === true,
                ...(context.participant ? { participant: context.participant } : {}),
                ...(context.participantAlt ? { participantAlt: context.participantAlt } : {})
            },
            message: quoted
        };

        const content = getContent({ message: quoted });
        const mediaTypes = [
            ["imageMessage", "image"],
            ["videoMessage", "video"],
            ["ptvMessage", "video"],
            ["documentMessage", "document"],
            ["audioMessage", "audio"],
            ["stickerMessage", "sticker"]
        ];
        const mediaEntry = mediaTypes.find(([key]) => content[key]);

        // Text and non-media messages follow Jarvis's original forward behavior.
        if (!mediaEntry) {
            await sock.sendMessage(selfJid, { forward: forwardedMessage });
            return reply(sock, message, "_Saved to your WhatsApp chat._");
        }

        const [messageType, mediaType] = mediaEntry;
        const mediaInfo = content[messageType] || {};
        const updateMediaMessage = typeof sock.updateMediaMessage === "function"
            ? sock.updateMediaMessage.bind(sock)
            : undefined;

        const buffer = await downloadMediaMessage(
            forwardedMessage,
            "buffer",
            {},
            updateMediaMessage ? { reuploadRequest: updateMediaMessage } : {}
        );

        if (!buffer?.length) {
            throw new Error("Downloaded quoted media was empty.");
        }

        // Re-send the media without the source caption, status text or attribution.
        let payload;
        switch (mediaType) {
            case "image":
                payload = {
                    image: buffer,
                    mimetype: mediaInfo.mimetype || "image/jpeg"
                };
                break;
            case "video":
                payload = {
                    video: buffer,
                    mimetype: mediaInfo.mimetype || "video/mp4",
                    ...(mediaInfo.gifPlayback ? { gifPlayback: true } : {}),
                    ...(mediaInfo.ptv ? { ptv: true } : {})
                };
                break;
            case "document":
                payload = {
                    document: buffer,
                    mimetype: mediaInfo.mimetype || "application/octet-stream",
                    fileName: mediaInfo.fileName || "saved-file"
                };
                break;
            case "audio":
                payload = {
                    audio: buffer,
                    mimetype: mediaInfo.mimetype || "audio/ogg; codecs=opus",
                    ptt: Boolean(mediaInfo.ptt)
                };
                break;
            default:
                payload = { sticker: buffer };
                break;
        }

        await sock.sendMessage(selfJid, payload);
        return reply(sock, message, "_Saved to your WhatsApp chat._");
    } catch (error) {
        console.error("[SPIDER-MD] Save command failed:", error?.message || error);
        return reply(
            sock,
            message,
            "_Couldn't save that message. It may have expired or WhatsApp may have blocked media retrieval._"
        );
    }
}

export const jarvisExtraPlugins = [
    {
        name: "wm",
        category: "WHATSAPP",
        description: "Generate a WhatsApp chat link for a replied-to, mentioned, or specified user.",
        async execute(sock, message, args) {
            return wame(sock, message, args);
        }
    },
    {
        name: "save",
        category: "WHATSAPP",
        description: "Save a replied-to message to the bot owner's WhatsApp chat without carrying over media captions.",
        async execute(sock, message) {
            return saveQuoted(sock, message);
        }
    }
];
