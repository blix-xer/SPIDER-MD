import {
    reviveBuffers,
    unwrapMessage
} from "./viewOnce.js";

export function reviveMessageBuffers(rawMessage) {
    return reviveBuffers(rawMessage);
}

function extractBody(content) {
    return (
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption ||
        content.buttonsResponseMessage?.selectedButtonId ||
        content.listResponseMessage?.singleSelectReply?.selectedRowId ||
        content.templateButtonReplyMessage?.selectedId ||
        content.interactiveResponseMessage?.body?.text ||
        ""
    );
}

export function serializeMessage(rawMessage) {
    if (!rawMessage?.key?.remoteJid) return null;

    const key = rawMessage.key;
    const content = unwrapMessage(rawMessage.message);
    const messageType = Object.keys(content)[0] || "unknown";
    const body = extractBody(content);
    const text = typeof body === "string" ? body.trim() : "";

    return {
        ...rawMessage,
        id: key.id || "",
        jid: key.remoteJid,
        sender:
            key.participantAlt ||
            key.participant ||
            key.remoteJid,
        pushName: rawMessage.pushName || "",
        body: text,
        text,
        mtype: messageType,
        msg: content,
        isGroup: key.remoteJid.endsWith("@g.us"),
        isPrivate: key.remoteJid.endsWith("@s.whatsapp.net"),
        fromMe: key.fromMe === true,
        key,
        message: rawMessage.message
    };
}