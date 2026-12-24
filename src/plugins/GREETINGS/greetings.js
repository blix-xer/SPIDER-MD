import fs from "node:fs/promises";
import path from "node:path";

import { config } from "../../config.js";

const DATA_FILE = path.join(process.cwd(), "data", "greetings.json");
const GROUP_SUFFIX = "@g.us";

async function readSettings() {
    try {
        const data = JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
        return data && typeof data === "object" ? data : {};
    } catch (error) {
        if (error.code !== "ENOENT") console.error("[SPIDER-MD] Greetings settings read error:", error);
        return {};
    }
}

async function writeSettings(data) {
    await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
    const temporaryFile = DATA_FILE + ".tmp";
    await fs.writeFile(temporaryFile, JSON.stringify(data, null, 2), "utf8");
    await fs.rename(temporaryFile, DATA_FILE);
}

function canonicalJid(value) {
    return String(value || "").replace(/:\d+@/, "@");
}

function participantJids(participant) {
    if (typeof participant === "string") return [participant];
    return [participant?.id, participant?.jid, participant?.lid, participant?.phoneNumber, participant?.phone_number].filter(Boolean).map(String);
}

function findParticipant(metadata, jid) {
    const targets = (Array.isArray(jid) ? jid : [jid]).filter(Boolean).map(value => canonicalJid(value).toLowerCase());
    return (metadata?.participants || []).find(participant =>
        participantJids(participant).some(value => targets.includes(canonicalJid(value).toLowerCase()))
    );
}

function isAdmin(participant) {
    return Boolean(participant && (participant.admin === "admin" || participant.admin === "superadmin" || participant.isAdmin === true));
}

function getSender(message) {
    return message?.key?.participant || message?.participant || message?.key?.remoteJid || "";
}

function getBotJids(sock) {
    return [sock?.user?.id, sock?.user?.lid, sock?.user?.phoneNumber].filter(Boolean);
}

async function getGroup(sock, jid) {
    try {
        return await sock.groupMetadata(jid);
    } catch (error) {
        console.error("[SPIDER-MD] Greetings metadata error:", error);
        return null;
    }
}

async function checkGroupPermissions(sock, message) {
    const jid = message?.key?.remoteJid || "";
    if (!jid.endsWith(GROUP_SUFFIX)) {
        await sock.sendMessage(jid, { text: "_This command only works in group chats._" }, { quoted: message });
        return null;
    }

    const metadata = await getGroup(sock, jid);
    if (!metadata) {
        await sock.sendMessage(jid, { text: "_Failed to fetch group metadata._" }, { quoted: message });
        return null;
    }

    const sender = findParticipant(metadata, getSender(message));
    if (!isAdmin(sender)) {
        await sock.sendMessage(jid, { text: "_You don't have permission._\n_Only group admins can use this command._" }, { quoted: message });
        return null;
    }

    const bot = findParticipant(metadata, getBotJids(sock));
    if (!isAdmin(bot)) {
        await sock.sendMessage(jid, { text: "_I'm not an admin!._" }, { quoted: message });
        return null;
    }

    return metadata;
}

async function reply(sock, message, text) {
    return sock.sendMessage(message.key.remoteJid, { text }, { quoted: message });
}

function getMentionJid(participant) {
    return participant?.id || participant?.jid || participant?.lid || participant?.phoneNumber || participant?.phone_number || (typeof participant === "string" ? participant : "");
}

function getMentionName(jid) {
    return String(jid || "").split("@")[0];
}

function getDate() {
    return new Date().toLocaleDateString("en", { timeZone: config.timezone, year: "numeric", month: "long", day: "numeric" });
}

function getPlatform() {
    if (process.env.RENDER) return "RENDER";
    if (process.env.RAILWAY_ENVIRONMENT) return "RAILWAY";
    if (process.env.TERMUX_VERSION) return "TERMUX";
    if (process.env.ANDROID_ROOT) return "ANDROID";
    return process.platform.toUpperCase();
}

function renderMessage(template, metadata, participant, action) {
    const jid = getMentionJid(participant);
    const mention = jid ? "@" + getMentionName(jid) : "member";
    const admins = (metadata.participants || []).filter(isAdmin).map(item => getMentionJid(item)).filter(Boolean).map(getMentionName).join(", ");

    const replacements = {
        "&mention": mention,
        "&gname": metadata.subject || "Group",
        "&jid": metadata.id || "",
        "&desc": metadata.desc || "No description",
        "&size": String(metadata.participants?.length || 0),
        "&admins": admins || "None",
        "&date": getDate(),
        "&version": config.version,
        "&platform": getPlatform(),
        "&action": action
    };

    let result = String(template || "");
    for (const [key, value] of Object.entries(replacements)) {
        result = result.replace(new RegExp(key.replace(/[.*+?^$()|[\]\\]/g, "\\$&"), "gi"), String(value));
    }
    return result;
}

function extractMediaUrl(text) {
    const matches = String(text || "").match(/https?:\/\/[^\s]+/gi);
    if (!matches) return null;
    return matches.find(url => /\.(jpe?g|png|webp|gif|mp4)(\?.*)?$/i.test(url)) || null;
}

async function sendGreeting(sock, jid, metadata, participant, template, action) {
    try {
        const text = renderMessage(template, metadata, participant, action);
        const mentionJid = getMentionJid(participant);
        const mentions = mentionJid ? [mentionJid] : [];
        const mediaUrl = extractMediaUrl(text);

        if (mediaUrl) {
            const caption = text.replace(mediaUrl, "").trim();
            if (/\.mp4(\?.*)?$/i.test(mediaUrl)) {
                return await sock.sendMessage(jid, { video: { url: mediaUrl }, caption, mentions });
            }
            return await sock.sendMessage(jid, { image: { url: mediaUrl }, caption, mentions });
        }

        return await sock.sendMessage(jid, { text, mentions });
    } catch (error) {
        console.error("[SPIDER-MD] " + action + " greeting failed:", error);
    }
}

async function manageGreeting(sock, message, args, type) {
    const metadata = await checkGroupPermissions(sock, message);
    if (!metadata) return;

    const jid = message.key.remoteJid;
    const settings = await readSettings();
    if (!settings[jid]) settings[jid] = {};

    const current = settings[jid][type] || { status: "false", message: "" };
    const input = args.join(" ").trim().replace(/\s+/g, " ");
    const action = input.toLowerCase();

    if (action === "get") {
        if (!current.message) return reply(sock, message, "*_Not Set Yet_*");
        return reply(sock, message, current.message);
    }

    if (action === "off") {
        if (current.status !== "true") return reply(sock, message, "_already deactivated_");
        current.status = "false";
        settings[jid][type] = current;
        await writeSettings(settings);
        return reply(sock, message, "*successfully deactivated*");
    }

    if (action === "on") {
        if (!current.message) return reply(sock, message, "_Set a message first._");
        if (current.status === "true") return reply(sock, message, "_already activated_");
        current.status = "true";
        settings[jid][type] = current;
        await writeSettings(settings);
        return reply(sock, message, "*successfully activated*");
    }

    if (input) {
        current.message = input;
        if (current.status !== "false") current.status = "true";
        settings[jid][type] = current;
        await writeSettings(settings);
        return reply(sock, message, "*successfully set*");
    }

    const command = type === "welcome" ? "welcome" : "goodbye";
    return reply(sock, message,
        "_*" + command + " get*_\n_*" + command + " on*_\n_*" + command + " off*_\n\n_*" + command + "* Welcome message for &mention\n\nPlaceholders: &mention, &gname, &desc, &size, &admins, &date, &version, &platform"
    );
}

export const welcomePlugin = {
    name: "welcome",
    aliases: [],
    category: "GROUP",
    description: "Set the automatic group welcome message.",
    async execute(sock, message, args) {
        return manageGreeting(sock, message, args, "welcome");
    }
};

export const goodbyePlugin = {
    name: "goodbye",
    aliases: [],
    category: "GROUP",
    description: "Set the automatic group goodbye message.",
    async execute(sock, message, args) {
        return manageGreeting(sock, message, args, "goodbye");
    }
};

export async function handleGroupParticipantsUpdate(sock, update) {
    try {
        const jid = update?.id;
        if (!jid || !jid.endsWith(GROUP_SUFFIX)) return;

        const action = String(update.action || "").toLowerCase();
        if (action !== "add" && action !== "remove") return;

        const settings = await readSettings();
        const groupSettings = settings[jid] || {};

        const type = action === "add" ? "welcome" : "goodbye";
        const configuredGreeting = groupSettings[type];
        const environmentMessage = type === "welcome"
            ? config.welcomeMessage
            : config.goodbyeMessage;
        const greeting = configuredGreeting || (
            environmentMessage
                ? { status: "true", message: environmentMessage }
                : null
        );

        if (
            !greeting ||
            greeting.status !== "true" ||
            !greeting.message
        ) {
            return;
        }

        const metadata = await getGroup(sock, jid);
        if (!metadata) return;

        for (const participant of update.participants || []) {
            await sendGreeting(sock, jid, metadata, participant, greeting.message, action);
        }
    } catch (error) {
        console.error("[SPIDER-MD] Group participant greeting error:", error);
    }
}