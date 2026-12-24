import os from "node:os";
import fs from "node:fs";
import path from "node:path";

const DATA_DIR = path.join(process.cwd(), "data");
const VAR_FILE = path.join(DATA_DIR, "variables.json");

function readEnvironmentFile() {
    const file = path.join(process.cwd(), "config.env");

    try {
        const content = fs.readFileSync(file, "utf8");

        for (const line of content.split(/\r?\n/)) {
            const match = line.match(
                /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/
            );

            if (!match || process.env[match[1]] !== undefined) {
                continue;
            }

            let value = match[2];

            if (
                (value.startsWith('"') && value.endsWith('"')) ||
                (value.startsWith("'") && value.endsWith("'"))
            ) {
                value = value.slice(1, -1);
            } else {
                value = value.replace(/\s+#.*$/, "");
            }

            process.env[match[1]] = value;
        }
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.error(
                "[SPIDER-MD] Environment file could not be read:",
                error.message
            );
        }
    }
}

readEnvironmentFile();

function getBooleanEnv(name, fallback = false) {
    const value = process.env[name];

    if (value === undefined || !String(value).trim()) {
        return fallback;
    }

    return ["1", "true", "yes", "on", "enabled"].includes(
        String(value).trim().toLowerCase()
    );
}

function readVariables() {
    try {
        const content = fs.readFileSync(VAR_FILE, "utf8");
        const data = JSON.parse(content);

        if (
            !data ||
            typeof data !== "object" ||
            Array.isArray(data)
        ) {
            return {};
        }

        return data;
    } catch {
        return {};
    }
}

let variablesCache = readVariables();

export function updateConfigVariables(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new TypeError("Invalid configuration variables.");
    }

    variablesCache = { ...data };
}

function getSetting(key, fallback, maxLength = 40) {
    const value = variablesCache[key];

    if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > maxLength
    ) {
        return fallback;
    }

    return value.trim();
}

function detectPlatform() {
    if (process.env.RENDER) return "RENDER";
    if (process.env.RAILWAY_ENVIRONMENT) return "RAILWAY";
    if (process.env.HEROKU_APP_NAME) return "HEROKU";
    if (process.env.VERCEL) return "VERCEL";

    if (
        process.env.TERMUX_VERSION ||
        process.env.PREFIX?.includes("com.termux")
    ) {
        return "TERMUX";
    }

    if (process.env.ANDROID_ROOT) return "ANDROID";
    if (process.platform === "win32") return "WINDOWS";
    if (process.platform === "darwin") return "MACOS";
    if (process.platform === "linux") return "LINUX";

    return os.platform().toUpperCase();
}

export const config = {
    get alwaysOnline() {
        return getBooleanEnv(
            "ALWAYS_ONLINE",
            getBooleanEnv("ALLWAYS_ONLINE", false)
        );
    },

    get readMessages() {
        return getBooleanEnv("READ_MSG", false);
    },

    get logMessages() {
        return getBooleanEnv("LOG_MSG", true);
    },

    get errorMessages() {
        return getBooleanEnv("ERROR_MSG", true);
    },

    get commandReaction() {
        return getBooleanEnv("CMD_REACTION", false);
    },

    get autoReaction() {
        return getBooleanEnv("AUTO_REACTION", false);
    },

    get autoReactionEmojis() {
        const values = String(process.env.AUTO_REACTION_EMOJI || "❤️,🔥,👍")
            .split(",")
            .map(value => value.trim())
            .filter(value => value && [...value].length <= 16)
            .slice(0, 20);

        return values.length ? values : ["❤️", "🔥", "👍"];
    },

    get autoStatusView() {
        return getBooleanEnv("AUTO_STATUS_VIEW", false);
    },

    get statusReaction() {
        return getBooleanEnv("STATUS_REACTION", false);
    },

    get statusReactionEmojis() {
        const values = String(process.env.STATUS_REACTION_EMOJI || "❤️,🔥,👍")
            .split(",")
            .map(value => value.trim())
            .filter(value => value && [...value].length <= 16)
            .slice(0, 20);

        return values.length ? values : ["❤️", "🔥", "👍"];
    },

    get statusReply() {
        return getBooleanEnv("STATUS_REPLY", false);
    },

    get statusReplyMessage() {
        return String(process.env.STATUS_REPLY_MSG || "").trim().slice(0, 1000);
    },

    get language() {
        return (process.env.LANGUAGE || "EN").trim().toLowerCase();
    },

    get ffmpegPath() {
        return process.env.FFMPEG_PATH?.trim() || "ffmpeg";
    },

    get warnCount() {
        const value = Number.parseInt(process.env.WARN_COUNT || "3", 10);
        return Number.isInteger(value) ? Math.min(Math.max(value, 1), 20) : 3;
    },

    get kickBlock() {
        return getBooleanEnv("KICK_BLOCK", false);
    },

    get rejectCalls() {
        return getBooleanEnv(
            "REJECT_CALL",
            getBooleanEnv("CALL_BLOCK", false)
        );
    },

    get rejectGroupCalls() {
        return getBooleanEnv("REJECT_GROUP_CALL", false);
    },

    get disableGroups() {
        return getBooleanEnv("DISABLE_GRP", false);
    },

    get disablePrivate() {
        return getBooleanEnv(
            "DISABLE_PM",
            getBooleanEnv("PM_BLOCKER", false)
        );
    },

    get banChats() {
        return String(process.env.BAN_CHATS || "")
            .split(",")
            .map(jid => jid.trim().toLowerCase())
            .filter(Boolean);
    },

    get botInfo() {
        return String(process.env.BOT_INFO || "").split(";");
    },

    get botName() {
        return this.botInfo[0]?.trim() ||
            getSetting("botname", "SPIDER-MD");
    },

    get ownerName() {
        return this.botInfo[1]?.trim() ||
            getSetting("ownername", "BLIX-XER");
    },

    get botInfoMedia() {
        return this.botInfo[2]?.trim() || "";
    },

    get sudoNumbers() {
        return String(process.env.SUDO || "")
            .split(",")
            .map(number => number.replace(/\D/g, ""))
            .filter(number => /^\d{8,15}$/.test(number));
    },

    get timezone() {
        return process.env.TIMEZONE?.trim() || "Asia/Kolkata";
    },

    get aliveData() {
        return process.env.ALIVE_DATA || "";
    },

    get welcomeMessage() {
        return process.env.WELCOME_MSG || "";
    },

    get goodbyeMessage() {
        return process.env.GOODBYE_MSG || "";
    },

    get antiGStatusMessage() {
        return process.env.ANTIGSTATUS_MSG ||
            "Group status is not allowed in this group.";
    },

    get antiLinkMessage() {
        return process.env.ANTILINK_MSG ||
            "Links are not allowed in this group.";
    },

    get antiWordMessage() {
        return process.env.ANTIWORD_MSG ||
            "This word is not allowed in this group.";
    },

    get autoMuteMessage() {
        return process.env.AUTOMUTE_MSG || "Group automuted.";
    },

    get autoUnmuteMessage() {
        return process.env.AUTOUNMUTE_MSG || "Group autounmuted.";
    },

    get stickerPackName() {
        return process.env.STICKER_PACKNAME?.split(";")[0]?.trim() ||
            "SPIDER-MD";
    },

    get stickerPackPublisher() {
        return process.env.STICKER_PACKNAME?.split(";")[1]?.trim() ||
            "BLIX-XER";
    },

    ownerNumber: "918075298454",

    get prefix() {
        const configuredPrefix = process.env.PREFIX?.trim();
        const prefix = configuredPrefix && configuredPrefix.length <= 5
            ? configuredPrefix
            : getSetting("prefix", ".", 5);

        if (
            !prefix ||
            /\s/.test(prefix)
        ) {
            return ".";
        }

        return prefix;
    },

    version: "1.1.0",
    get mode() {
        const selectedMode = String(
            process.env.WORK_TYPE || process.env.MODE || variablesCache.mode || "private"
        ).toLowerCase();

        return selectedMode === "public" ? "public" : "private";
    },
    platform: detectPlatform()
};
