import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { getKnownContactJids } from "../utils/contacts.js";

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

async function getStatusRecipients(sock, message) {
    const key = message?.key || {};
    const chatJid = normalizeJid(key.remoteJid);
    const recipients = new Set();

    const addRecipient = value => {
        const normalized = normalizeJid(value);
        if (isUserJid(normalized)) recipients.add(normalized);
    };

    for (const contactJid of getKnownContactJids()) {
        addRecipient(contactJid);
    }

    // In Baileys 7, private chats may use @lid instead of @s.whatsapp.net.
    // The primary remoteJid is the preferred addressing form; do not add
    // remoteJidAlt as well, which could create mixed PN/LID recipients.
    if (chatJid.endsWith("@s.whatsapp.net") || chatJid.endsWith("@lid")) {
        addRecipient(chatJid);
    } else if (chatJid.endsWith("@g.us")) {
        try {
            const metadata = await sock.groupMetadata(chatJid);

            for (const participant of metadata.participants || []) {
                // Baileys 7's participant.id is the preferred JID and may
                // be a LID. phoneNumber is an alternate, not an extra target.
                addRecipient(
                    participant.id ||
                    participant.jid ||
                    participant.phoneNumber
                );
            }
        } catch (error) {
            console.warn(
                "[SPIDER-MD] Could not load group contacts for .sts:",
                error?.message || error
            );
        }
    }

    // The sender is not a Status viewer. WhatsApp displays the published
    // Status on the sender's own account automatically; statusJidList must
    // contain only eligible contacts, never the bot's own JID or LID alias.
    for (const ownJid of [
        sock?.user?.id,
        sock?.user?.lid,
        sock?.user?.phoneNumber
    ]) {
        if (ownJid) recipients.delete(normalizeJid(ownJid));
    }

    return [...recipients];
}

async function sendReply(sock, jid, message, text) {
    return sock.sendMessage(
        jid,
        { text },
        { quoted: message }
    );
}

async function sendStatusAndWaitForAck(sock, payload, recipients) {
    let messageId = null;
    let resolveAck;
    const seenUpdates = [];

    const ackPromise = new Promise(resolve => {
        resolveAck = resolve;
    });

    const onMessagesUpdate = updates => {
        for (const entry of updates || []) {
            if (!entry?.key?.id) continue;
            seenUpdates.push(entry);
            if (messageId && entry.key.id === messageId) resolveAck(entry);
        }
    };

    sock.ev.on("messages.update", onMessagesUpdate);

    let timeout;
    try {
        const sent = await sock.sendMessage(
            STATUS_JID,
            payload,
            { statusJidList: recipients, broadcast: true }
        );

        messageId = sent?.key?.id;
        if (!messageId) {
            throw new Error("WhatsApp did not return a Status message ID.");
        }

        const alreadyUpdated = seenUpdates.find(entry => entry.key.id === messageId);
        const ack = alreadyUpdated || await Promise.race([
            ackPromise,
            new Promise(resolve => {
                timeout = setTimeout(() => resolve(null), 20000);
            })
        ]);

        if (!ack) {
            throw new Error(
                "WhatsApp did not confirm the Status upload. Check your WhatsApp Status before trying again."
            );
        }

        const status = Number(ack.update?.status);
        if (!Number.isFinite(status) || status < 2) {
            const ackDetails = {
                messageId,
                status: ack.update?.status ?? null,
                update: ack.update ?? null,
                error: ack.error ?? null
            };
            console.error(
                "[SPIDER-MD] WhatsApp Status upload was not accepted:",
                JSON.stringify(ackDetails)
            );
            throw new Error(
                status === 0
                    ? "WhatsApp rejected the Status upload. The server rejection details were recorded in the Railway logs."
                    : "WhatsApp has not confirmed the Status upload."
            );
        }

        return sent;
    } finally {
        if (timeout) clearTimeout(timeout);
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
            const recipients = await getStatusRecipients(sock, message);

            if (!recipients.length) {
                throw new Error(
                    "No eligible WhatsApp recipients were found. Send .sts from a private chat or a group with available participants."
                );
            }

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

            const sent = await sendStatusAndWaitForAck(
                sock,
                payload,
                recipients
            );

            console.log(
                `[SPIDER-MD] WhatsApp status server-acknowledged: ${detectedMediaName} | messageId=${sent.key.id} | recipients=${recipients.length}`
            );

            return sendReply(
                sock,
                jid,
                message,
                `_YOUR ${detectedMediaName} HAS BEEN POSTED TO WHATSAPP STATUS._`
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
