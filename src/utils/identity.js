import { config } from "../config.js";

export const DEVELOPER_NUMBER = "918075298454";

function normalizeJid(jid = "") {
    if (typeof jid !== "string" || !jid.trim()) return "";

    const value = jid.trim().toLowerCase();

    if (!value.includes("@")) {
        return value.replace(/\D/g, "");
    }

    const [user, server] = value.split("@");

    if (!user || !server) return "";

    return `${user.split(":")[0]}@${server}`;
}

function getNumber(jid = "") {
    if (typeof jid !== "string" || !jid.trim()) return "";

    const value = jid.trim().toLowerCase();

    if (!value.includes("@")) {
        return value.replace(/\D/g, "");
    }

    const [user, server] = value.split("@");

    if (
        server !== "s.whatsapp.net" &&
        server !== "c.us"
    ) {
        return "";
    }

    return user.split(":")[0].replace(/\D/g, "");
}

function getOwnIds(sock) {
    return [
        sock?.user?.id,
        sock?.user?.lid
    ]
        .filter(Boolean)
        .map(normalizeJid)
        .filter(Boolean);
}

function getSenderIds(message) {
    const key = message?.key;

    if (!key) return [];

    return [
        key.participant,
        key.participantAlt,
        key.remoteJid,
        key.remoteJidAlt
    ]
        .filter(Boolean)
        .map(normalizeJid)
        .filter(Boolean);
}

export function isPrivateJid(jid = "") {
    const normalized = normalizeJid(jid);

    return (
        normalized.endsWith("@s.whatsapp.net") ||
        normalized.endsWith("@c.us") ||
        normalized.endsWith("@lid")
    );
}

export function isSelfChatMessage(
    sock,
    message,
    ownerNumber = config.ownerNumber
) {
    const key = message?.key;

    if (key?.fromMe !== true) return false;

    const remoteJid = key.remoteJid || "";

    if (!isPrivateJid(remoteJid)) return false;

    const ownIds = getOwnIds(sock);

    const remoteIds = [
        key.remoteJid,
        key.remoteJidAlt
    ]
        .filter(Boolean)
        .map(normalizeJid);

    if (remoteIds.some(id => ownIds.includes(id))) {
        return true;
    }

    const expectedNumber = String(
        ownerNumber || config.ownerNumber || ""
    ).replace(/\D/g, "");

    return remoteIds.some(
        id => getNumber(id) === expectedNumber
    );
}

export function isDeveloperMessage(sock, message) {
    const key = message?.key;

    if (!key) return false;

    const senderIds = getSenderIds(message);
    const ownIds = getOwnIds(sock);

    if (key.fromMe === true) {
        return ownIds.some(
            id => getNumber(id) === DEVELOPER_NUMBER
        );
    }

    return senderIds.some(
        id => getNumber(id) === DEVELOPER_NUMBER
    );
}

export function isOwnerMessage(
    sock,
    message,
    ownerNumber = config.ownerNumber
) {
    const key = message?.key;

    if (!key) return false;

    // The connected WhatsApp account is the deployment owner.
    if (key.fromMe === true) return true;

    // Global SPIDER-MD developer has access to every deployment.
    if (isDeveloperMessage(sock, message)) return true;

    const expectedNumber = String(
        ownerNumber || config.ownerNumber || ""
    ).replace(/\D/g, "");

    if (!expectedNumber) return false;

    const senderIds = getSenderIds(message);
    const ownIds = getOwnIds(sock);

    if (senderIds.some(id => ownIds.includes(id))) {
        return true;
    }

    return senderIds.some(
        id => getNumber(id) === expectedNumber
    );
}