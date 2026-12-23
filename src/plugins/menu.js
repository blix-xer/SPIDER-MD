import fs from "node:fs/promises";
import path from "node:path";
import { downloadMediaMessage } from "@whiskeysockets/baileys";

import { config } from "../config.js";
import { isOwnerMessage } from "../utils/identity.js";
import {
    readRuntimeJson,
    writeRuntimeJson
} from "../utils/runtimeStore.js";
import {
    uploadTenantAsset,
    downloadTenantAsset,
    deleteTenantAsset
} from "../utils/tenantAssets.js";

const DATA_DIR = path.join(process.cwd(), "data");
const MENU_IMAGE_PATH = path.join(DATA_DIR, "menu-image");
const MENU_IMAGE_STATE_PATH = path.join(DATA_DIR, "menu-image-state.json");

const CATEGORY_ORDER = [
    "AI",
    "ANIME",
    "AUDIO-EDIT",
    "CONVERTER",
    "DOWNLOAD",
    "GREETINGS",
    "GROUP",
    "MANAGE",
    "MISC",
    "NEWS",
    "PRIVACY",
    "SEARCH",
    "SERVER",
    "STALK",
    "SUPPORT",
    "TOOLS",
    "WHATSAPP",
    "GENERAL",
    "OWNER"
];

const WHATSAPP_COMMANDS = [
    "whois",
    "vv",
    "jid",
    "pp",
    "delete",
    "clear",
    "archive",
    "unarchive",
    "chatpin",
    "unpin",
    "block",
    "unblock",
    "setbio",
    "setname",
    "forward",
    "caption",
    "msgpin"
];

function unwrapMessage(message) {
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

function getMessageText(message) {
    const content = unwrapMessage(message?.message);

    return (
        content?.conversation ||
        content?.extendedTextMessage?.text ||
        content?.imageMessage?.caption ||
        content?.videoMessage?.caption ||
        ""
    ).trim();
}

function getCommand(message) {
    const text = getMessageText(message);
    const prefix = config.prefix || ".";

    if (!text.startsWith(prefix)) return "";

    return text.slice(prefix.length).trim().split(/\s+/)[0]?.toLowerCase() || "";
}

function getQuotedMessage(message) {
    const content = unwrapMessage(message?.message);

    const contextInfo =
        content?.extendedTextMessage?.contextInfo ||
        content?.imageMessage?.contextInfo ||
        content?.videoMessage?.contextInfo;

    if (!contextInfo?.quotedMessage) return null;

    return {
        key: {
            remoteJid: message.key.remoteJid,
            id: contextInfo.stanzaId,
            participant: contextInfo.participant,
            fromMe: false
        },
        message: contextInfo.quotedMessage
    };
}

function findImageMessage(message) {
    const content = unwrapMessage(message?.message);

    if (content?.imageMessage) return message;

    const quoted = getQuotedMessage(message);

    if (quoted && unwrapMessage(quoted.message)?.imageMessage) {
        return quoted;
    }

    return null;
}

async function saveMenuImage(sock, message) {
    const mediaMessage = findImageMessage(message);

    if (!mediaMessage) {
        return sock.sendMessage(
            message.key.remoteJid,
            {
                text: "Reply to an image with setimage to save it as the menu picture."
            },
            { quoted: message }
        );
    }

    const content = unwrapMessage(mediaMessage.message);

    if (!content?.imageMessage) {
        return sock.sendMessage(
            message.key.remoteJid,
            { text: "Please provide a valid image." },
            { quoted: message }
        );
    }

    const buffer = await downloadMediaMessage(
        mediaMessage,
        "buffer",
        {}
    );

    if (!buffer?.length) {
        throw new Error("Menu image download failed.");
    }

    const mimeType = String(
        content.imageMessage.mimetype || "image/jpeg"
    ).toLowerCase().split(";")[0];

    await uploadTenantAsset("menu-image", buffer, mimeType);
    await writeRuntimeJson(
        "menu-image-state",
        MENU_IMAGE_STATE_PATH,
        { disabled: false, updatedAt: new Date().toISOString() }
    );

    await sock.sendMessage(
        message.key.remoteJid,
        { text: "Menu image updated successfully." },
        { quoted: message }
    );
}

async function downloadConfiguredMenuImage() {
    const configuredUrl = config.menuImageUrl;

    if (!configuredUrl) return null;

    let url;

    try {
        url = new URL(configuredUrl);
    } catch {
        console.warn("[SPIDER-MD] BOT_INFO menu image URL is invalid.");
        return null;
    }

    if (!["http:", "https:"].includes(url.protocol)) {
        console.warn("[SPIDER-MD] BOT_INFO menu image must use HTTP or HTTPS.");
        return null;
    }

    try {
        const response = await fetch(url, {
            signal: AbortSignal.timeout(10000),
            headers: { accept: "image/*" }
        });

        if (!response.ok) {
            throw new Error(`Image server returned HTTP ${response.status}.`);
        }

        const contentType = String(response.headers.get("content-type") || "")
            .split(";")[0]
            .toLowerCase();

        const length = Number(response.headers.get("content-length") || 0);

        if (!contentType.startsWith("image/") || (length && length > 5 * 1024 * 1024)) {
            throw new Error("Menu image must be an image under 5 MB.");
        }

        const buffer = Buffer.from(await response.arrayBuffer());

        if (!buffer.length || buffer.length > 5 * 1024 * 1024) {
            throw new Error("Menu image is empty or exceeds 5 MB.");
        }

        return buffer;
    } catch (error) {
        console.warn("[SPIDER-MD] BOT_INFO menu image unavailable:", error.message);
        return null;
    }
}

async function getSavedMenuImage() {
    const configuredImage = await downloadConfiguredMenuImage();
    if (configuredImage) return configuredImage;

    const state = await readRuntimeJson(
        "menu-image-state",
        MENU_IMAGE_STATE_PATH,
        { disabled: false }
    );

    if (state?.disabled === true) return null;

    const asset = await downloadTenantAsset("menu-image");
    if (asset?.buffer) return asset.buffer;

    try {
        const defaultImage = await fs.readFile(MENU_IMAGE_PATH);
        await uploadTenantAsset("menu-image", defaultImage, "image/jpeg");
        return defaultImage;
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }
}

async function removeMenuImage() {
    await deleteTenantAsset("menu-image");
    await writeRuntimeJson(
        "menu-image-state",
        MENU_IMAGE_STATE_PATH,
        { disabled: true, updatedAt: new Date().toISOString() }
    );
    return true;
}

function formatUptime(seconds) {
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    return [
        days ? `${days}d` : null,
        hours ? `${hours}h` : null,
        minutes ? `${minutes}m` : null,
        `${secs}s`
    ].filter(Boolean).join(" ");
}

function getCurrentMode() {
    return config.mode.toUpperCase();
}

function buildMenu(message, context, mode) {
    const plugins = context?.plugins || [];
    const categories = new Map();

    for (const category of CATEGORY_ORDER) {
        categories.set(category, new Set());
    }

    for (const plugin of plugins) {
        if (!plugin?.name) continue;

        const category = String(plugin.category || "MISC").toUpperCase();

        if (!categories.has(category)) {
            categories.set(category, new Set());
        }

        categories.get(category).add(plugin.name.toLowerCase());

        if (
            category === "DOWNLOAD" &&
            Array.isArray(plugin.aliases) &&
            plugin.aliases.includes("yta")
        ) {
            categories.get("DOWNLOAD").add("yta");
        }
    }

    // Add WhatsApp commands without changing the existing menu design.
    for (const command of WHATSAPP_COMMANDS) {
        categories.get("WHATSAPP").add(command);
    }

    categories.get("MANAGE").add("dlt");

    for (const command of [
        "setimage",
        "getimage",
        "resetmenu"
    ]) {
        categories.get("TOOLS").add(command);
    }

    const dateTime = new Date().toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "medium",
        timeStyle: "short"
    });

    const user = String(message.pushName || "BLIX")
        .replace(/[\r\n]+/g, "");

    let menuText =
`╭━━━〔 ${config.botName || "SPIDER-MD"} 〕━━━···▸
┃╭──────────────
┃│
┃│  *OWNER* : ${config.ownerName || "BLIX-XER"}
┃│  *USER* : ${user}
┃│  *MODE* : ${mode}
┃│  *PLUGINS* : ${plugins.length}
┃│  *PLATFORM* : ${config.platform || "UNKNOWN"}
┃│  *VERSION* : ${config.version || "1.0.0"}
┃│  *UPTIME* : ${formatUptime(process.uptime())}
┃│  *DATE* : ${dateTime}
┃│
┃╰──────────────
╰━━━━━━━━━━━━━━━━━━···▸

`;

    for (const category of CATEGORY_ORDER) {
        const commands = categories.get(category);

        if (!commands || commands.size === 0) continue;

        menuText +=
`╭━━〔 ${category} 〕
┃
`;

        for (const command of [...commands].sort()) {
            menuText += `┃  ➛ ${command}\n`;
        }

        menuText += `┃\n╰━━━━━━━━━━━━━━\n\n`;
    }

    const extraCategories = [...categories.keys()]
        .filter(category => !CATEGORY_ORDER.includes(category))
        .sort();

    for (const category of extraCategories) {
        const commands = categories.get(category);

        if (!commands?.size) continue;

        menuText +=
`╭━━〔 ${category} 〕
┃
`;

        for (const command of [...commands].sort()) {
            menuText += `┃  ➛ ${command}\n`;
        }

        menuText += `┃\n╰━━━━━━━━━━━━━━\n\n`;
    }

    menuText +=
`╭━━━━━━━━━━━━━━━━━━
┃  SPIDER-MD
╰━━━━━━━━━━━━━━━━━━`;

    return menuText;
}

async function sendMenu(sock, message, context) {
    const mode = getCurrentMode();
    const caption = buildMenu(message, context, mode);
    const image = await getSavedMenuImage();

    if (image) {
        return sock.sendMessage(
            message.key.remoteJid,
            { image, caption },
            { quoted: message }
        );
    }

    return sock.sendMessage(
        message.key.remoteJid,
        { text: caption },
        { quoted: message }
    );
}

export const menu = {
    name: "menu",

    aliases: [
        "help",
        "setmenu",
        "setimage",
        "getmenu",
        "getimage",
        "resetmenu",
        "resetimage"
    ],

    category: "GENERAL",

    description: "Display and customize the menu",

    async execute(sock, message, args, context) {
        const command = getCommand(message);
        const jid = message.key.remoteJid;

        try {
            if (
                [
                    "setmenu",
                    "setimage",
                    "getmenu",
                    "getimage",
                    "resetmenu",
                    "resetimage"
                ].includes(command) &&
                !isOwnerMessage(sock, message, config.ownerNumber)
            ) {
                return;
            }

            switch (command) {
                case "setmenu":
                case "setimage":
                    await saveMenuImage(sock, message);
                    break;

                case "getmenu":
                case "getimage": {
                    const image = await getSavedMenuImage();

                    await sock.sendMessage(
                        jid,
                        image
                            ? { image, caption: "Current custom menu image." }
                            : { text: "No custom menu image is saved." },
                        { quoted: message }
                    );
                    break;
                }

                case "resetmenu":
                case "resetimage": {
                    const removed = await removeMenuImage();

                    await sock.sendMessage(
                        jid,
                        {
                            text: removed
                                ? "Custom menu image removed. Text menu restored."
                                : "No custom menu image was saved."
                        },
                        { quoted: message }
                    );
                    break;
                }

                default:
                    await sendMenu(sock, message, context);
                    break;
            }
        } catch (error) {
            console.error("[SPIDER-MD] Menu error:", error);

            await sock.sendMessage(
                jid,
                { text: "Menu operation failed. Check the Termux log." },
                { quoted: message }
            );
        }
    }
};
