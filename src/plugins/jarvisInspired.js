import { config } from "../config.js";

const TIME_ZONE = "Asia/Kolkata";

function unwrap(message) {
    let content = message;

    for (let i = 0; i < 10; i++) {
        const wrapped =
            content?.ephemeralMessage?.message ||
            content?.viewOnceMessage?.message ||
            content?.viewOnceMessageV2?.message ||
            content?.viewOnceMessageV2Extension?.message ||
            content?.documentWithCaptionMessage?.message;

        if (!wrapped) break;
        content = wrapped;
    }

    return content;
}

function contextInfo(message) {
    const content = unwrap(message?.message);

    return (
        content?.extendedTextMessage?.contextInfo ||
        content?.imageMessage?.contextInfo ||
        content?.videoMessage?.contextInfo ||
        content?.documentMessage?.contextInfo ||
        content?.audioMessage?.contextInfo ||
        null
    );
}

function quotedMessage(message) {
    const info = contextInfo(message);

    if (!info?.quotedMessage || !info?.stanzaId) return null;

    return {
        key: {
            remoteJid: message.key.remoteJid,
            id: info.stanzaId,
            participant: info.participant,
            fromMe: false
        },
        message: info.quotedMessage
    };
}

function quotedText(message) {
    const quoted = quotedMessage(message);
    const content = unwrap(quoted?.message || {});

    return (
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption ||
        ""
    ).trim();
}

function reply(sock, message, text) {
    return sock.sendMessage(
        message.key.remoteJid,
        { text },
        { quoted: message }
    );
}

function cleanNumber(value) {
    const digits = String(value || "").replace(/\D/g, "");

    return digits.length >= 7 && digits.length <= 15
        ? digits
        : "";
}

function numberFromJid(jid) {
    if (typeof jid !== "string") return "";

    const [user, server] = jid.split("@");

    if (!["s.whatsapp.net", "c.us"].includes(server)) return "";

    return cleanNumber(user.split(":")[0]);
}

async function calendarCommand(sock, message) {
    const now = new Date();

    const date = new Intl.DateTimeFormat("en-IN", {
        timeZone: TIME_ZONE,
        weekday: "long",
        day: "2-digit",
        month: "long",
        year: "numeric"
    }).format(now);

    const time = new Intl.DateTimeFormat("en-IN", {
        timeZone: TIME_ZONE,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true
    }).format(now);

    const hour = Number(new Intl.DateTimeFormat("en-US", {
        timeZone: TIME_ZONE,
        hour: "2-digit",
        hourCycle: "h23"
    }).format(now));

    const greeting = hour < 12
        ? "Good morning"
        : hour < 17
            ? "Good afternoon"
            : hour < 20
                ? "Good evening"
                : "Good night";

    return reply(
        sock,
        message,
        `*SPIDER-MD DAILY CALENDAR*\n\n${greeting}!\n\n*Date:* ${date}\n*Time:* ${time}\n*Timezone:* ${TIME_ZONE}`
    );
}

async function channelInfoCommand(sock, message, args) {
    const input = args.join(" ").trim() || quotedText(message);
    const currentJid = message.key.remoteJid;
    const match = input.match(
        /(?:https?:\/\/)?(?:www\.)?whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i
    );

    let lookupType;
    let lookupValue;

    if (match) {
        lookupType = "invite";
        lookupValue = match[1];
    } else if (currentJid?.endsWith("@newsletter") && !input) {
        lookupType = "jid";
        lookupValue = currentJid;
    } else {
        return reply(
            sock,
            message,
            `*Channel link required.*\n\nUsage: ${config.prefix}cinfo https://whatsapp.com/channel/CHANNEL_ID\nOr use ${config.prefix}cinfo inside a channel chat.`
        );
    }

    if (typeof sock.newsletterMetadata !== "function") {
        return reply(
            sock,
            message,
            "_Channel information is not supported by the current WhatsApp connection._"
        );
    }

    let result;

    try {
        result = await sock.newsletterMetadata(lookupType, lookupValue);
    } catch (error) {
        console.error("[SPIDER-MD] Channel metadata lookup failed:", error);
        return reply(sock, message, "_Unable to retrieve channel information. Check the link and try again._");
    }

    if (!result?.id) {
        return reply(sock, message, "_Channel not found or the link is invalid._");
    }

    const details = result.thread_metadata || {};
    const name = result.name || details.name?.text || "Not available";
    const description = result.description || details.description?.text || "Not provided";
    const subscribers = result.subscribers ?? details.subscribers_count;
    const verification = result.verification || details.verification || "Not available";
    const state = result.state?.type || result.state || details.state?.type || "Not available";
    const created = Number(result.creation_time || details.creation_time || 0);
    const createdDate = created > 0
        ? new Date(created < 1e12 ? created * 1000 : created).toLocaleString("en-IN", {
            timeZone: TIME_ZONE,
            dateStyle: "medium",
            timeStyle: "short"
        })
        : "Not available";
    const invite = result.invite || (match ? match[1] : "");

    const lines = [
        "*WHATSAPP CHANNEL INFORMATION*",
        "",
        `*Name:* ${String(name).slice(0, 150)}`,
        `*Channel ID:* ${result.id}`,
        `*Subscribers:* ${subscribers ?? "Not available"}`,
        `*Verified:* ${verification}`,
        `*State:* ${state}`,
        `*Created:* ${createdDate}`,
        `*Description:* ${String(description).slice(0, 700)}`
    ];

    if (invite) {
        lines.push(`*Link:* https://whatsapp.com/channel/${invite}`);
    }

    return reply(sock, message, lines.join("\n"));
}

async function waMeCommand(sock, message, args) {
    const info = contextInfo(message);
    const mentioned = info?.mentionedJid?.[0];
    const quoted = quotedMessage(message);

    const suppliedNumber = cleanNumber(args.join(""));
    const target = mentioned ||
        quoted?.key?.participant ||
        (message.key.remoteJid?.endsWith("@s.whatsapp.net")
            ? message.key.remoteJid
            : "");

    const number = suppliedNumber || numberFromJid(target);

    if (!number) {
        return reply(
            sock,
            message,
            `*Unable to identify a phone number.*\n\nReply to a user's message, mention them, or use ${config.prefix}wm 919876543210.`
        );
    }

    return reply(sock, message, `https://wa.me/${number}`);
}

async function saveCommand(sock, message) {
    const quoted = quotedMessage(message);

    if (!quoted) {
        return reply(sock, message, "_Reply to the message you want to save._");
    }

    const selfJid = sock.user?.id || sock.user?.lid;

    if (!selfJid) {
        return reply(sock, message, "_Your WhatsApp account identity is not available._");
    }

    try {
        await sock.sendMessage(selfJid, { forward: quoted });
        return reply(sock, message, "_Message forwarded to your own chat._");
    } catch (error) {
        console.error("[SPIDER-MD] Save message failed:", error);
        return reply(sock, message, "_Unable to save this message with the current WhatsApp connection._");
    }
}

export const jarvisInspiredPlugins = [
    {
        name: "calendar",
        category: "TOOLS",
        description: "Show today's date and local time.",
        async execute(sock, message) {
            return calendarCommand(sock, message);
        }
    },
    {
        name: "cinfo",
        aliases: ["channelinfo"],
        category: "WHATSAPP",
        description: "Show WhatsApp Channel information.",
        async execute(sock, message, args) {
            return channelInfoCommand(sock, message, args);
        }
    },
    {
        name: "wm",
        aliases: ["wame"],
        category: "WHATSAPP",
        description: "Generate a WhatsApp chat link.",
        async execute(sock, message, args) {
            return waMeCommand(sock, message, args);
        }
    },
    {
        name: "save",
        category: "WHATSAPP",
        ownerOnly: true,
        description: "Forward a replied-to message to your own chat.",
        async execute(sock, message) {
            return saveCommand(sock, message);
        }
    }
];
