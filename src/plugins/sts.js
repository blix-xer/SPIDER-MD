import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { getStatusAudience } from "../utils/contacts.js";

const STATUS_JID = "status@broadcast";

function unwrapMessage(content) {
    let current = content || {};

    for (let i = 0; i < 12; i++) {
        const wrapped =
            current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message ||
            current.documentWithCaptionMessage?.message ||
            current.groupStatusMessageV2?.message ||
            current.groupStatusMessage?.message;

        if (!wrapped) break;
        current = wrapped;
    }

    return current;
}

function getQuotedContext(message) {
    const current = unwrapMessage(message?.message);

    return (
        current.extendedTextMessage?.contextInfo ||
        current.imageMessage?.contextInfo ||
        current.videoMessage?.contextInfo ||
        current.documentMessage?.contextInfo ||
        current.audioMessage?.contextInfo ||
        current.stickerMessage?.contextInfo ||
        null
    );
}

function getMediaDetails(quotedMessage) {
    const content = unwrapMessage(quotedMessage);

    if (content.imageMessage) {
        return {
            type: "image",
            caption: content.imageMessage.caption || ""
        };
    }

    if (content.videoMessage) {
        return {
            type: "video",
            caption: content.videoMessage.caption || ""
        };
    }

    const document = content.documentMessage;
    const mime = String(document?.mimetype || "").toLowerCase();

    if (document && mime.startsWith("image/")) {
        return {
            type: "image",
            caption: document.caption || ""
        };
    }

    if (document && mime.startsWith("video/")) {
        return {
            type: "video",
            caption: document.caption || ""
        };
    }

    return null;
}

function normalizeJid(value) {
    return String(value || "")
        .replace(/:\d+@/, "@")
        .trim()
        .toLowerCase();
}

function isUserJid(value) {
    return /@(?:s\.whatsapp\.net|lid)$/i.test(normalizeJid(value));
}

async function sendReply(sock, jid, message, text) {
    return sock.sendMessage(
        jid,
        { text },
        { quoted: message }
    );
}

async function sendStatusAndCheckRejection(sock, payload, audience) {
    let messageId = null;
    const failedUpdates = new Map();

    // Baileys 7 intentionally does not emit positive delivery ACKs.
    // Keep only a short-lived listener for an explicit negative update.
    const onMessagesUpdate = updates => {
        for (const entry of updates || []) {
            const id = entry?.key?.id;
            if (!id) continue;

            const status = Number(entry.update?.status);
            if (status === 0 || entry.error) {
                failedUpdates.set(id, {
                    status: Number.isFinite(status) ? status : null,
                    errorName: entry.error?.name || null,
                    errorMessage: entry.error?.message || null,
                    statusCode:
                        entry.error?.output?.statusCode ||
                        entry.error?.statusCode ||
                        null
                });
            }
        }
    };

    sock.ev.on("messages.update", onMessagesUpdate);

    try {
        const sent = await sock.sendMessage(
            STATUS_JID,
            payload,
            {
                statusJidList: audience.recipients,
                broadcast: true,
                ...(audience.statusAudience
                    ? { statusAudience: audience.statusAudience }
                    : {})
            }
        );

        messageId = sent?.key?.id;
        if (!messageId) {
            throw new Error(
                "Baileys did not return a Status message ID after sending."
            );
        }

        // Allow an immediate explicit rejection update to arrive. Do not wait
        // for a positive ACK: Baileys 7 deliberately no longer sends one.
        await new Promise(resolve => setTimeout(resolve, 750));

        const rejection = failedUpdates.get(messageId);
        if (rejection) {
            console.error(
                "[SPIDER-MD] WhatsApp rejected the Status upload:",
                JSON.stringify({ messageId, ...rejection })
            );
            throw new Error(
                "WhatsApp rejected the Status upload. Check the Railway logs for the rejection code."
            );
        }

        return sent;
    } finally {
        sock.ev.off("messages.update", onMessagesUpdate);
    }
}

function getDetectedMediaName(context, quotedMessage, media) {
    const isStatus =
        String(context?.remoteJid || "").toLowerCase() === STATUS_JID ||
        Boolean(
            quotedMessage?.groupStatusMessageV2 ||
            quotedMessage?.groupStatusMessage
        );

    if (isStatus) return "STATUS";
    return media.type === "image" ? "PHOTO" : "VIDEO";
}

export const sts = {
    name: "sts",
    category: "WHATSAPP",
    description: "Post a replied image or video to WhatsApp status",

    async execute(sock, message) {
        const jid = message?.key?.remoteJid;

        if (!jid) return;

        const context = getQuotedContext(message);
        const quotedMessage = context?.quotedMessage;

        if (!quotedMessage || !context?.stanzaId) {
            return sendReply(
                sock,
                jid,
                message,
                "_Reply to a photo or video with .sts._"
            );
        }

        const media = getMediaDetails(quotedMessage);

        if (!media) {
            return sendReply(
                sock,
                jid,
                message,
                "_Supported media: photos and videos. Audio, voice notes, stickers and other documents cannot be posted directly as WhatsApp status._"
            );
        }

        const quotedKey = {
            remoteJid: context.remoteJid || jid,
            id: context.stanzaId,
            fromMe: !context.participant
        };

        if (context.participant) {
            quotedKey.participant = context.participant;
        }

        if (context.participantAlt) {
            quotedKey.participantAlt = context.participantAlt;
        }

        try {
            const audience = await getStatusAudience(sock);

            const buffer = await downloadMediaMessage(
                {
                    key: quotedKey,
                    message: quotedMessage
                },
                "buffer",
                {},
                {
                    reuploadRequest: sock.updateMediaMessage
                }
            );

            if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
                throw new Error("The replied media could not be downloaded.");
            }

            const payload = media.type === "image"
                ? {
                    image: buffer,
                    ...(media.caption ? { caption: media.caption } : {})
                }
                : {
                    video: buffer,
                    ...(media.caption ? { caption: media.caption } : {})
                };

            const detectedMediaName = getDetectedMediaName(
                context,
                quotedMessage,
                media
            );

            const sent = await sendStatusAndCheckRejection(
                sock,
                payload,
                audience
            );

            console.log(
                `[SPIDER-MD] WhatsApp Status send completed: ${detectedMediaName} | messageId=${sent.key.id} | recipients=${audience.recipients.length} | positiveAck=unavailable-in-Baileys-v7`
            );

            return sendReply(
                sock,
                jid,
                message,
                `_YOUR ${detectedMediaName} WAS SENT TO WHATSAPP STATUS. CHECK YOUR STATUS TO CONFIRM IT APPEARS._`
            );
        } catch (error) {
            console.error("[SPIDER-MD] .sts command failed:", error);

            return sendReply(
                sock,
                jid,
                message,
                `_Could not post the status: ${String(error?.message || error).slice(0, 220)}_`
            );
        }
    }
};
