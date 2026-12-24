import { config } from "../config.js";

const STATUS_JID = "status@broadcast";
const MAX_TRACKED_STATUSES = 2000;
const processedStatuses = new Set();

function normalizeJid(value) {
    return String(value || "")
        .replace(/:\\d+@/, "@")
        .toLowerCase();
}

function getPoster(key) {
    return key?.participant ||
        key?.participantAlt ||
        key?.remoteJidAlt ||
        null;
}

function getOwnJids(sock) {
    return [
        sock?.user?.id,
        sock?.user?.lid,
        sock?.user?.phoneNumber
    ]
        .filter(Boolean)
        .map(normalizeJid);
}

function unwrapMessage(message) {
    let content = message?.message || {};

    for (let depth = 0; depth < 8; depth++) {
        if (
            content.groupStatusMessage ||
            content.groupStatusMessageV2
        ) {
            return { content, isGroupStatus: true };
        }

        const wrapped =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;

        if (!wrapped) break;
        content = wrapped;
    }

    for (const value of Object.values(content)) {
        if (
            value?.contextInfo?.isGroupStatus === true ||
            value?.message?.contextInfo?.isGroupStatus === true
        ) {
            return { content, isGroupStatus: true };
        }
    }

    return { content, isGroupStatus: false };
}

function rememberStatus(statusId) {
    processedStatuses.add(statusId);

    while (processedStatuses.size > MAX_TRACKED_STATUSES) {
        processedStatuses.delete(
            processedStatuses.values().next().value
        );
    }
}

function getReactionEmojis(settings) {
    const configured = settings.statusReactionEmojis;

    const emojis = Array.isArray(configured)
        ? configured
        : String(configured || "❤️,🔥,👍").split(",");

    return emojis
        .map(value => String(value).trim())
        .filter(value => value && [...value].length <= 16)
        .slice(0, 20);
}

export async function handleStatusAutomation(
    sock,
    message,
    settings = config
) {
    const key = message?.key;

    if (key?.remoteJid !== STATUS_JID) {
        return false;
    }

    const shouldView = Boolean(
        settings.autoStatusView ||
        settings.statusReaction ||
        settings.statusReply
    );

    if (!shouldView) {
        return true;
    }

    const poster = getPoster(key);
    const statusId = key?.id;

    if (
        !poster ||
        !statusId ||
        key.fromMe === true
    ) {
        return true;
    }

    const normalizedPoster = normalizeJid(poster);
    const ownJids = getOwnJids(sock);

    if (ownJids.includes(normalizedPoster)) {
        return true;
    }

    const { isGroupStatus } = unwrapMessage(message);

    if (isGroupStatus) {
        return true;
    }

    const trackingKey = `${normalizedPoster}:${statusId}`;

    if (processedStatuses.has(trackingKey)) {
        return true;
    }

    rememberStatus(trackingKey);

    const statusKey = {
        ...key,
        remoteJid: STATUS_JID,
        participant: poster,
        fromMe: false
    };

    if (shouldView && typeof sock.readMessages === "function") {
        try {
            await sock.readMessages([statusKey]);
        } catch (error) {
            console.warn(
                "[SPIDER-MD] Automatic status view failed:",
                error?.message || error
            );
        }
    }

    if (settings.statusReaction) {
        const emojis = getReactionEmojis(settings);
        const emoji = emojis[0] || "❤️";

        try {
            const statusJidList = [
                normalizedPoster,
                ...ownJids
            ];

            await sock.sendMessage(
                STATUS_JID,
                {
                    react: {
                        text: emoji,
                        key: statusKey
                    }
                },
                {
                    statusJidList: [...new Set(statusJidList)]
                }
            );
        } catch (error) {
            console.warn(
                "[SPIDER-MD] Automatic status reaction failed:",
                error?.message || error
            );
        }
    }

    const replyText = String(
        settings.statusReplyMessage || ""
    ).trim();

    if (settings.statusReply && replyText) {
        try {
            await sock.sendMessage(
                poster,
                { text: replyText },
                { quoted: message }
            );
        } catch (error) {
            console.warn(
                "[SPIDER-MD] Automatic status reply failed:",
                error?.message || error
            );
        }
    }

    return true;
}
