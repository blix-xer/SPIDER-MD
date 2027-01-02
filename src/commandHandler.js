
import { config } from "./config.js";
import { renderUpdatePlugin } from "./plugins/renderUpdate.js";
import { afkPlugins, handleAfkMessage } from "./plugins/afk.js";
import { channelInfoPlugin } from "./plugins/channelInfo.js";
import { isOwnerMessage } from "./utils/identity.js";
import { reportRecoveryResult } from "./utils/autoRecovery.js";

import { repoPlugin } from "./plugins/repo.js";
import { ping } from "./plugins/ping.js";
import { menu } from "./plugins/menu.js";
import { ownerPlugins } from "./plugins/owner.js";
import { sudoPlugins } from "./plugins/sudo.js";
import { pluginManagerPlugins, setExternalPluginHooks, loadExternalPlugins } from "./plugins/pluginManager.js";
import { alivePlugins } from "./plugins/alive.js";
import { configPlugin } from "./plugins/config.js";
import { platformPlugin } from "./plugins/platform.js";
import { modePlugin } from "./plugins/mode.js";
import { handleReturnCommand } from "./plugins/eval.js";

import {
    uptimePlugin,
    runtimePlugin
} from "./plugins/runtime.js";

import { play } from "./plugins/play.js";
import { insta } from "./plugins/insta.js";
import { fb } from "./plugins/fb.js";
import { song } from "./plugins/song.js";
import { sticker } from "./plugins/sticker.js";
import { audioSticker } from "./plugins/audioSticker.js";
import {
    exif,
    take,
    photo,
    gif,
    circle,
    crop
} from "./plugins/stickerTools.js";
import { ytv } from "./plugins/ytv.js";
import { autoDl } from "./plugins/autodl.js";
import { mp3 } from "./plugins/mp3.js";
import { enhance } from "./plugins/enhance.js";
import { pinterest } from "./plugins/pinterest.js";
import { spotify } from "./plugins/spotify.js";
import { find } from "./plugins/find.js";
import { vv } from "./plugins/vv.js";
import { mediaConverterPlugins } from "./plugins/mediaConverters.js";
import { sts } from "./plugins/sts.js";
import { whatsappPlugins } from "./plugins/whatsapp.js";
import { groupPlugins } from "./plugins/group.js";
import { groupExtraPlugins } from "./plugins/groupExtras.js";
import { managePlugins, getMediaCommand, isChatBlocked } from "./plugins/manage.js";
import { antigstatusPlugin } from "./plugins/antigstatus.js";

import {
    welcomePlugin,
    goodbyePlugin
} from "./plugins/GREETINGS/greetings.js";

import {
    mentionPlugin,
    handleMentionAuto
} from "./plugins/mention.js";

import { introPlugin, introSetPlugin } from "./plugins/intro.js";
import { urlPlugin } from "./plugins/url.js";
import { fancy } from "./plugins/fancy.js";
import { trim } from "./plugins/trim.js";
import { tts } from "./plugins/tts.js";
import { lyrics } from "./plugins/lyrics.js";
import { advancedUtilityPlugins, handleMessageFilters } from "./plugins/advancedUtilities.js";
import { searchStalkPlugins } from "./plugins/searchStalk.js";
import { extraUtilityPlugins } from "./plugins/extraUtilities.js";
import { ai } from "./plugins/ai.js";
import { tiktok } from "./plugins/tiktokDownloader.js";
import { gdrive } from "./plugins/gdrive.js";
import { tbox } from "./plugins/tbox.js";
import { twitter } from "./plugins/twitterDownloader.js";
import { itt } from "./plugins/itt.js";
import { advancedCommandPlugins } from "./plugins/advancedCommands.js";
import { calendarPlugin } from "./plugins/calendar.js";
import { vaultPlugin } from "./plugins/vault.js";
import { shieldPlugin, handleShieldMessage } from "./plugins/shield.js";
import { flowPlugin, handleFlowMessage } from "./plugins/flow.js";
import { utilityExtraPlugins } from "./plugins/utilityExtras.js";
import { bridgePlugin, receiptPlugin, acknowledgePlugin } from "./plugins/coordination.js";
import { aliasPlugin, resolveCommandAlias } from "./plugins/aliases.js";
import { captureViewOnce } from "./utils/viewOnceCapture.js";

const pluginList = [
    ping,
    repoPlugin,
    menu,
    ...ownerPlugins,
    aliasPlugin,
    renderUpdatePlugin,
    ...sudoPlugins,
    ...pluginManagerPlugins,
    ...alivePlugins,
    configPlugin,
    platformPlugin,
    modePlugin,
    ...afkPlugins,
    channelInfoPlugin,
    uptimePlugin,
    runtimePlugin,
    play,
    insta,
    fb,
    song,
    trim,
    tts,
    sticker,
    audioSticker,
    exif,
    take,
    photo,
    gif,
    circle,
    crop,
    ytv,
    autoDl,
    mp3,
    enhance,
    pinterest,
    spotify,
    find,
    lyrics,
    vv,
    ...mediaConverterPlugins,
    sts,
    ...whatsappPlugins,
    ...groupPlugins,
    ...groupExtraPlugins,
    welcomePlugin,
    goodbyePlugin,
    mentionPlugin,
        introPlugin,
    introSetPlugin,
    ...managePlugins,
    antigstatusPlugin,
    urlPlugin,
    fancy,
    ...advancedUtilityPlugins,
    ...searchStalkPlugins,
    ...extraUtilityPlugins,
    ai,
    tiktok,
    gdrive,
    tbox,
    twitter,
    itt,
    ...advancedCommandPlugins,
    calendarPlugin,
    vaultPlugin,
    shieldPlugin,
    flowPlugin,
    bridgePlugin,
    receiptPlugin,
    acknowledgePlugin,
    ...utilityExtraPlugins
];

const commandMap = new Map();
const groupMetadataCache = new Map();

function registerExternalPlugin(plugin) {
    if (!plugin || !plugin.name || typeof plugin.execute !== "function") {
        throw new Error("[SPIDER-MD] Invalid external plugin registration.");
    }

    // Mark dynamically installed plugins so the menu can include their aliases.
    plugin.external = true;

    const names = [
        plugin.name,
        ...(Array.isArray(plugin.aliases) ? plugin.aliases : [])
    ].map(name => String(name).trim().toLowerCase()).filter(Boolean);

    if (!names.length || new Set(names).size !== names.length) {
        throw new Error("[SPIDER-MD] External plugin commands must be unique.");
    }

    for (const name of names) {
        if (commandMap.has(name)) {
            throw new Error(`[SPIDER-MD] External plugin command already exists: ${name}`);
        }
    }

    for (const name of names) commandMap.set(name, plugin);
    pluginList.push(plugin);
}

function unregisterExternalPlugin(plugin) {
    if (!plugin) return;

    const index = pluginList.indexOf(plugin);
    if (index !== -1) pluginList.splice(index, 1);

    const names = [
        plugin.name,
        ...(Array.isArray(plugin.aliases) ? plugin.aliases : [])
    ];

    for (const name of names) {
        const command = String(name).trim().toLowerCase();
        if (commandMap.get(command) === plugin) commandMap.delete(command);
    }
}
const GROUP_METADATA_CACHE_TTL_MS = 5000;

export function invalidateGroupMetadataCache(jid) {
    if (jid) groupMetadataCache.delete(String(jid));
    else groupMetadataCache.clear();
}

for (const plugin of pluginList) {
    if (
        !plugin ||
        !plugin.name ||
        typeof plugin.execute !== "function"
    ) {
        throw new Error(
            "[SPIDER-MD] Invalid plugin registration."
        );
    }

    const names = [
        plugin.name,
        ...(Array.isArray(plugin.aliases) ? plugin.aliases : [])
    ];

    for (const name of names) {
        const command = String(name).trim().toLowerCase();

        if (!command) continue;

        if (commandMap.has(command)) {
            throw new Error(
                `[SPIDER-MD] Duplicate command: ${command}`
            );
        }

        commandMap.set(command, plugin);
    }
}

setExternalPluginHooks({
    registerPlugin: registerExternalPlugin,
    unregisterPlugin: unregisterExternalPlugin
});

let externalPluginsInitialized = false;

export async function initializeExternalPlugins() {
    if (externalPluginsInitialized) return 0;
    const loaded = await loadExternalPlugins();
    externalPluginsInitialized = true;
    return loaded;
}

function getCurrentMode() {
    return config.mode;
}

function normalizeGroupJid(value) {
    return String(value || "").trim().toLowerCase().replace(/:\d+@/, "@");
}

async function isGroupAdminMessage(sock, message) {
    const jid = String(message?.key?.remoteJid || "");
    if (!jid.endsWith("@g.us")) return false;

    const senderIds = [
        message?.key?.participant,
        message?.key?.participantAlt,
        message?.participant
    ].filter(Boolean).map(normalizeGroupJid);

    if (!senderIds.length) return false;

    try {
        const now = Date.now();
        let cached = groupMetadataCache.get(jid);
        if (!cached || cached.sock !== sock || cached.expiresAt <= now) {
            const metadata = await sock.groupMetadata(jid);
            cached = { sock, metadata, expiresAt: now + GROUP_METADATA_CACHE_TTL_MS };
            groupMetadataCache.set(jid, cached);
            if (groupMetadataCache.size > 500) {
                for (const [key, entry] of groupMetadataCache) {
                    if (entry.expiresAt <= now || entry.sock !== sock) groupMetadataCache.delete(key);
                    if (groupMetadataCache.size <= 400) break;
                }
            }
        }
        const metadata = cached.metadata;
        return (metadata.participants || []).some(participant => {
            const participantIds = [
                participant.id,
                participant.jid,
                participant.lid,
                participant.phoneNumber
            ].filter(Boolean).map(normalizeGroupJid);

            const isSender = senderIds.some(id => participantIds.includes(id));
            const isAdmin = participant.admin === "admin" ||
                participant.admin === "superadmin" ||
                participant.isAdmin === true;

            return isSender && isAdmin;
        });
    } catch (error) {
        console.error("[SPIDER-MD] Group permission check failed:", error?.message || error);
        return false;
    }
}

function getMessageText(message) {
    let content = message?.message;

    if (!content) return "";

    for (let i = 0; i < 10; i++) {
        const wrapped =
            content.ephemeralMessage?.message ||
            content.viewOnceMessage?.message ||
            content.viewOnceMessageV2?.message ||
            content.viewOnceMessageV2Extension?.message ||
            content.documentWithCaptionMessage?.message;

        if (!wrapped) break;

        content = wrapped;
    }

    const text =
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption ||
        content.buttonsResponseMessage?.selectedButtonId ||
        content.listResponseMessage?.singleSelectReply?.selectedRowId ||
        content.templateButtonReplyMessage?.selectedId ||
        "";

    return typeof text === "string" ? text.trim() : "";
}

export async function handleMessage(sock, message, eventType = "notify") {
    let activeCommand = "";

    try {
        if (
            !message?.message ||
            !message?.key?.remoteJid
        ) {
            return;
        }

        // Cache View Once media while its CDN URL is still valid.
        void captureViewOnce(sock, message).catch(error => {
            console.error(
                "[SPIDER-MD] View Once capture failed:",
                error?.message || error
            );
        });
        
        const text = getMessageText(message);
        const prefix = String(config.prefix || ".");
        const chatJid = String(message.key.remoteJid || "").toLowerCase();

        // Allow only replies that match an active media-selection menu from the
        // owner chat; continue ignoring all other ordinary self-sent messages.
        const hasPendingSelectionReply = Boolean(text) && [
            ytv,
            fb,
            song,
            spotify,
            find
        ].some(plugin =>
            typeof plugin.hasPendingReply === "function" &&
            plugin.hasPendingReply(message)
        );

        if (
            message.key.fromMe === true &&
            !text.startsWith(prefix) &&
            !text.startsWith(">") &&
            !hasPendingSelectionReply
        ) {
            return;
        }

        const ownerBypass = isOwnerMessage(
            sock,
            message,
            config.ownerNumber
        );

        void handleAfkMessage(sock, message, {
            text,
            eventType,
            ownerMessage: ownerBypass,
            prefix: String(config.prefix || ".")
        }).catch(error => {
            console.error("[SPIDER-MD] AFK handler failed:", error?.message || error);
        });

        if (!ownerBypass) {
            const isGroupChat = chatJid.endsWith("@g.us");
            const isPrivateChat =
                chatJid.endsWith("@s.whatsapp.net") ||
                chatJid.endsWith("@lid");

            if (await isChatBlocked(chatJid, isGroupChat, isPrivateChat)) return;
        }

        // Creator-only custom evaluator commands.
        if (text.startsWith(">")) {
            await handleReturnCommand(sock, message, text);
            return;
        }

        if (
            message.key.remoteJid.endsWith("@g.us") &&
            message.key.fromMe !== true
        ) {
            void handleMentionAuto(sock, message).catch(error => {
                console.error(
                    "[SPIDER-MD] Automatic mention handling failed:",
                    error
                );
            });
        }

        const mappedMediaCommand = text
            ? ""
            : await getMediaCommand(message);

        const effectiveText = text || (
            mappedMediaCommand
                ? `${prefix}${mappedMediaCommand}`
                : ""
        );

        if (!effectiveText) return;

        if (eventType === "notify" && text && !text.startsWith(prefix) && !text.startsWith(">")) {
            const shielded = await handleShieldMessage(sock, message);
            if (shielded) return;
            const flowed = await handleFlowMessage(sock, message);
            if (flowed) return;
            const filtered = await handleMessageFilters(sock, message);
            if (filtered) return;
        }

        // YTV numbered quality selection replies.
        if (text && ytv.hasPendingReply(message)) {
            const ownerMessage = isOwnerMessage(
                sock,
                message,
                config.ownerNumber
            );

            const currentMode = await getCurrentMode();

            if (
                currentMode === "private" &&
                !ownerMessage
            ) {
                console.log(
                    "[SPIDER-MD] Blocked YTV reply | Mode: PRIVATE"
                );
                return;
            }

            const handled = await ytv.handleReply(
                sock,
                message,
                text
            );

            if (handled) return;
        }

        // Facebook HD/SD selection replies in groups.
        if (text && fb.hasPendingReply(message)) {
            const handled = await fb.handleReply(sock, message, text);
            if (handled) return;
        }

        // Song audio/video numbered selection replies.
        if (text && song.hasPendingReply(message)) {
            const handled = await song.handleReply(sock, message, text);
            if (handled) return;
        }

        // Spotify numbered selection replies.
        if (
            text &&
            typeof spotify.hasPendingReply === "function" &&
            spotify.hasPendingReply(message)
        ) {
            const ownerMessage = isOwnerMessage(
                sock,
                message,
                config.ownerNumber
            );

            const currentMode = await getCurrentMode();

            if (
                currentMode === "private" &&
                !ownerMessage
            ) {
                console.log(
                    "[SPIDER-MD] Blocked Spotify reply | Mode: PRIVATE"
                );

                return;
            }

            const handled = await spotify.handleReply(
                sock,
                message,
                text
            );

            if (handled) return;
        }

        // Find numbered selection replies.
        if (text && find.hasPendingReply(message)) {
            const ownerMessage = isOwnerMessage(
                sock,
                message,
                config.ownerNumber
            );

            const currentMode = await getCurrentMode();

            if (
                currentMode === "private" &&
                !ownerMessage
            ) {
                console.log(
                    "[SPIDER-MD] Blocked Find reply | Mode: PRIVATE"
                );
                return;
            }

            const handled = await find.handleReply(
                sock,
                message,
                text
            );

            if (handled) return;
        }

        // Support mode|public|command and mode|private|command
        // while preserving the existing configured-prefix commands.
        let commandText = effectiveText;

        const modeEnvelope = effectiveText.match(
            /^mode\|(public|private)\|(.+)$/i
        );

        if (modeEnvelope) {
            const enclosedCommand = modeEnvelope[2].trim();

            if (!enclosedCommand) return;

            commandText = `${prefix}${enclosedCommand}`;
        }

        if (!commandText.startsWith(prefix)) return;

        const rawArgs = commandText.slice(prefix.length).trim();

        if (!rawArgs) return;

        const parts = rawArgs.split(/\s+/);
        let command = parts.shift().toLowerCase();
        activeCommand = command;
        let args = parts;

        const resolvedAlias = await resolveCommandAlias(command, args);
        if (resolvedAlias) {
            command = resolvedAlias.command;
            args = resolvedAlias.args;
        }

        const plugin = commandMap.get(command);

        if (!plugin) return;

        const fromMe = message.key.fromMe === true;

        const ownerMessage = isOwnerMessage(
            sock,
            message,
            config.ownerNumber
        );

        const currentMode = await getCurrentMode();

        // Group-admin commands remain available to group admins, not only the bot owner.
        if (
            plugin.adminOnly === true &&
            !ownerMessage &&
            !await isGroupAdminMessage(sock, message)
        ) {
            await sock.sendMessage(
                chatJid,
                { text: "Only group admins can use this command." },
                { quoted: message }
            );
            return;
        }

        if (
            plugin.chatAdminOnly === true &&
            chatJid.endsWith("@g.us") &&
            !ownerMessage &&
            !await isGroupAdminMessage(sock, message)
        ) {
            await sock.sendMessage(
                chatJid,
                { text: "Only group admins can configure this command in a group." },
                { quoted: message }
            );
            return;
        }

        // Explicit owner-only plugin protection.
        // This applies in BOTH public and private modes.
        if (plugin.ownerOnly === true && !ownerMessage) {
            console.log(
                `[SPIDER-MD] Blocked owner-only command: ${command}`
            );

            return;
        }

        if (
            currentMode === "private" &&
            !ownerMessage
        ) {
            console.log(
                `[SPIDER-MD] Blocked: ${command} | Mode: PRIVATE`
            );

            return;
        }

        console.log(
            `[SPIDER-MD] Command: ${command} | ` +
            `Mode: ${currentMode.toUpperCase()} | ` +
            `Owner: ${ownerMessage} | ` +
            `FromMe: ${fromMe}`
        );

        await plugin.execute(
            sock,
            message,
            args,
            {
                plugins: pluginList,
                rawArgs,
                fromMe,
                ownerMessage,
                currentMode,
                command
            }
        );

        if (config.commandReaction) {
            void sock.sendMessage(
                message.key.remoteJid,
                {
                    react: {
                        text: "✅",
                        key: message.key
                    }
                }
            ).catch(error => {
                console.error(
                    "[SPIDER-MD] Command reaction failed:",
                    error?.message || error
                );
            });
        }

    } catch (error) {
        void Promise.resolve()
            .then(() => reportRecoveryResult({
                sock,
                component: activeCommand ? "COMMAND" : "SYSTEM",
                command: activeCommand,
                error,
                recoveryAction: "No safe automatic command retry is configured.",
                verified: false
            }))
            .catch(reportError => {
                console.error(
                    "[SPIDER-MD] Auto recovery reporting failed:",
                    reportError
                );
            });

        console.error(
            "[SPIDER-MD] Handler error:",
            error
        );

        void Promise.resolve()
            .then(() => sock.sendMessage(
                message.key.remoteJid,
                {
                    text: `An error occurred while executing this command.\nPlatform: ${config.platform || "UNKNOWN"}.`
                },
                {
                    quoted: message
                }
            ))
            .catch(sendError => {
                console.error(
                    "[SPIDER-MD] Error sending reply:",
                    sendError
                );
            });

        throw error;
    }
}
