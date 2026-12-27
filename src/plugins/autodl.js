import fs from "node:fs/promises";
import path from "node:path";

import { config } from "../config.js";
import { ytv } from "./ytv.js";

const DATA_DIR = path.join(process.cwd(), "data");
const DATA_FILE = path.join(DATA_DIR, "autodl.json");
const MAX_TRACKED_MESSAGES = 2000;
const processedMessages = new Map();

let writeQueue = Promise.resolve();

function emptyStore() {
    return {
        enabledChats: [],
        allGroups: false,
        allDMs: false
    };
}

async function readStore() {
    try {
        const parsed = JSON.parse(await fs.readFile(DATA_FILE, "utf8"));

        return {
            enabledChats: Array.isArray(parsed.enabledChats)
                ? parsed.enabledChats.filter(value => typeof value === "string")
                : [],
            allGroups: parsed.allGroups === true,
            allDMs: parsed.allDMs === true
        };
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.error("[SPIDER-MD] AutoDL state read failed:", error.message);
        }

        return emptyStore();
    }
}

async function writeStore(store) {
    const operation = writeQueue.then(async () => {
        await fs.mkdir(DATA_DIR, { recursive: true });

        const temporary = DATA_FILE + ".tmp";
        await fs.writeFile(temporary, JSON.stringify(store, null, 2));
        await fs.rename(temporary, DATA_FILE);
    });

    writeQueue = operation.catch(() => {});
    return operation;
}

function getMessageText(message) {
    let content = message?.message || {};

    for (let depth = 0; depth < 10; depth++) {
        const wrapped =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;

        if (!wrapped) break;
        content = wrapped;
    }

    return String(
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption ||
        ""
    ).trim();
}

export function extractAutoDownloadUrl(text) {
    const matches = String(text || "").match(/https?:\/\/[^\s]+/gi) || [];

    for (const raw of matches) {
        const cleaned = raw.replace(/[)\]}>.,!?]+$/g, "");

        try {
            const url = new URL(cleaned);
            const host = url.hostname.toLowerCase();

            if (![
                "youtube.com",
                "www.youtube.com",
                "m.youtube.com",
                "music.youtube.com",
                "youtu.be",
                "www.youtu.be"
            ].includes(host)) {
                continue;
            }

            let videoId = null;

            if (host.endsWith("youtu.be")) {
                videoId = url.pathname.split("/").filter(Boolean)[0];
            } else if (url.pathname === "/watch") {
                videoId = url.searchParams.get("v");
            } else {
                videoId = url.pathname.match(
                    /^\/(?:shorts|live|embed|v)\/([\w-]{11})(?:\/|$)/
                )?.[1];
            }

            if (/^[\w-]{11}$/.test(videoId || "")) {
                return "https://www.youtube.com/watch?v=" + videoId;
            }
        } catch {
            // Ignore malformed and unsupported URLs.
        }
    }

    return null;
}

function isCommandText(text) {
    const prefix = String(config.prefix || ".").trim();
    return Boolean(prefix && String(text || "").trim().startsWith(prefix));
}

function rememberMessage(key) {
    processedMessages.set(key, Date.now());

    while (processedMessages.size > MAX_TRACKED_MESSAGES) {
        processedMessages.delete(processedMessages.keys().next().value);
    }
}

export async function handleAutoDownload(sock, message, eventType = "notify") {
    if (
        eventType !== "notify" ||
        !message?.key ||
        message.key.fromMe === true
    ) {
        return false;
    }

    const jid = String(message.key.remoteJid || "");
    const messageId = String(message.key.id || "");

    if (
        !jid ||
        !messageId ||
        jid === "status@broadcast" ||
        jid.endsWith("@newsletter")
    ) {
        return false;
    }

    const text = getMessageText(message);

    if (!text || isCommandText(text)) {
        return false;
    }

    const url = extractAutoDownloadUrl(text);
    if (!url) return false;

    const store = await readStore();
    const isGroup = jid.endsWith("@g.us");

    const enabled = store.enabledChats.includes(jid) ||
        (isGroup && store.allGroups) ||
        (!isGroup && store.allDMs);

    if (!enabled) return false;

    const trackingKey = jid + ":" + messageId;
    const previousTime = processedMessages.get(trackingKey);

    if (previousTime && Date.now() - previousTime < 10 * 60 * 1000) {
        return false;
    }

    rememberMessage(trackingKey);

    try {
        await sock.sendMessage(
            jid,
            {
                react: {
                    text: "⬇️",
                    key: message.key
                }
            }
        );
    } catch {
        // A failed reaction must not block the download flow.
    }

    try {
        await ytv.execute(sock, message, [url]);
        return true;
    } catch (error) {
        console.error("[SPIDER-MD] AutoDL failed:", error?.message || error);
        return false;
    }
}

export const autoDl = {
    name: "autodl",
    aliases: ["autodownload"],
    category: "DOWNLOAD",
    description: "Automatically handle YouTube links in selected chats",

    async execute(sock, message, args, context) {
        const jid = String(message?.key?.remoteJid || "");
        const input = Array.isArray(args)
            ? args.join(" ").trim().toLowerCase()
            : String(args || "").trim().toLowerCase();

        const parts = input.split(/\s+/).filter(Boolean);
        const action = parts[0] || "";
        const target = parts[1] || "";

        const sendText = text => sock.sendMessage(
            jid,
            { text },
            { quoted: message }
        );

        if (!jid) return;

        const store = await readStore();
        const isGroup = jid.endsWith("@g.us");
        const chatEnabled = store.enabledChats.includes(jid);

        if (!action || action === "status") {
            return sendText([
                "*AutoDL Manager*",
                "",
                "- Current chat: " + (isGroup ? "Group" : "DM"),
                "- Current chat status: " + (chatEnabled ? "Enabled" : "Disabled"),
                "- All groups: " + (store.allGroups ? "Enabled" : "Disabled"),
                "- All DMs: " + (store.allDMs ? "Enabled" : "Disabled"),
                "",
                "Commands:",
                "- " + config.prefix + "autodl on/off — current chat",
                "- " + config.prefix + "autodl on/off groups — all groups",
                "- " + config.prefix + "autodl on/off dms — all DMs",
                "- " + config.prefix + "autodl status — show settings"
            ].join("\n"));
        }

        if (action !== "on" && action !== "off") {
            return sendText("Use " + config.prefix + "autodl on, " + config.prefix + "autodl off, or " + config.prefix + "autodl status.");
        }

        const enabled = action === "on";

        if (target === "groups" || target === "dms") {
            if (context?.ownerMessage !== true) {
                return sendText("Only the bot owner can change AutoDL for all groups or all DMs.");
            }
        }

        if (target === "groups") {
            store.allGroups = enabled;
            await writeStore(store);
            return sendText("AutoDL " + (enabled ? "enabled" : "disabled") + " for all groups.");
        }

        if (target === "dms") {
            store.allDMs = enabled;
            await writeStore(store);
            return sendText("AutoDL " + (enabled ? "enabled" : "disabled") + " for all DMs.");
        }

        if (target) {
            return sendText("Unknown target. Use groups or dms.");
        }

        if (enabled && !store.enabledChats.includes(jid)) {
            store.enabledChats.push(jid);
        } else if (!enabled) {
            store.enabledChats = store.enabledChats.filter(value => value !== jid);
        }

        await writeStore(store);
        return sendText("AutoDL " + (enabled ? "enabled" : "disabled") + " in this chat.");
    }
};
