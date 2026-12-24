function unwrapContent(message) {
    let content = message?.message;
    for (let i = 0; i < 10 && content; i++) {
        const wrapped =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;
        if (!wrapped) break;
        content = wrapped;
    }
    return content || {};
}

function getQuotedText(message) {
    const content = unwrapContent(message);
    const context =
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo;
    const quoted = context?.quotedMessage;
    if (!quoted) return "";

    const wrapped = unwrapContent({ message: quoted });
    return String(
        wrapped.conversation ||
        wrapped.extendedTextMessage?.text ||
        wrapped.imageMessage?.caption ||
        wrapped.videoMessage?.caption ||
        ""
    );
}

function safeText(value, max = 500) {
    return String(value || "Unknown").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) || "Unknown";
}

function formatDate(value) {
    const timestamp = Number(value);
    if (!Number.isFinite(timestamp) || timestamp <= 0) return "Unknown";
    const date = new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp);
    return Number.isNaN(date.getTime())
        ? "Unknown"
        : date.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
}

function verificationLabel(value) {
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (value && typeof value === "object") {
        return safeText(value.type || value.name || value.status || "Unknown", 80);
    }
    return safeText(value, 80);
}

async function reply(sock, message, text) {
    return sock.sendMessage(
        message.key.remoteJid,
        { text },
        { quoted: message }
    );
}

export const channelInfoPlugin = {
    name: "cinfo",
    aliases: ["channelinfo"],
    category: "WHATSAPP",
    ownerOnly: true,
    description: "Show public information about a WhatsApp channel.",
    async execute(sock, message, args) {
        const chatJid = String(message?.key?.remoteJid || "");
        const input = args.join(" ").trim() || getQuotedText(message);
        const linkMatch = input.match(/(?:https?:\/\/)?(?:www\.)?whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i);
        const inviteCode = linkMatch?.[1] || "";
        const currentChannel = chatJid.endsWith("@newsletter") ? chatJid : "";

        if (!inviteCode && !currentChannel) {
            return reply(
                sock,
                message,
                "*Provide a WhatsApp channel link or run this command inside a channel chat.*\\n_Example: .cinfo https://whatsapp.com/channel/CHANNEL_CODE_"
            );
        }

        if (typeof sock.newsletterMetadata !== "function") {
            return reply(sock, message, "_Channel information is not supported by the current WhatsApp connection._");
        }

        let info;
        try {
            info = await sock.newsletterMetadata(
                inviteCode ? "invite" : "jid",
                inviteCode || currentChannel
            );
        } catch (error) {
            console.error("[SPIDER-MD] Channel metadata lookup failed:", error?.message || error);
            return reply(sock, message, "_Unable to retrieve channel information. Check the link and try again._");
        }

        if (!info?.id) {
            return reply(sock, message, "_No channel information was returned. Check the link and try again._");
        }

        const metadata = info.thread_metadata || info;
        const name = info.name || metadata.name?.text || metadata.name;
        const description = info.description || metadata.description?.text || metadata.description;
        const subscribers = info.subscribers ?? metadata.subscribers_count ?? info.subscribers_count;
        const created = info.creation_time || metadata.creation_time;
        const invite = metadata.invite || info.invite || inviteCode;
        const verified = metadata.verification ?? info.verification;
        const channelState = info.state?.type || info.state || metadata.state?.type || metadata.state;

        const lines = [
            "*WhatsApp Channel Information*",
            `*Name:* ${safeText(name, 120)}`,
            `*Channel ID:* ${safeText(info.id, 160)}`,
            `*Followers:* ${subscribers == null ? "Unknown" : safeText(subscribers, 40)}`,
            `*Verified:* ${verificationLabel(verified)}`,
            `*Status:* ${safeText(channelState, 80)}`,
            `*Created:* ${formatDate(created)}`
        ];

        if (invite) lines.push(`*Link:* https://whatsapp.com/channel/${safeText(invite, 160)}`);
        if (description) lines.push(`*Description:* ${safeText(description, 500)}`);

        return reply(sock, message, lines.join("\\n"));
    }
};
