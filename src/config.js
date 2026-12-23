import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { readRuntimeJson } from "./utils/runtimeStore.js";

const DATA_DIR = path.join(process.cwd(), "data");
const VAR_FILE = path.join(DATA_DIR, "variables.json");

function readVariables() {
    try {
        const content = fs.readFileSync(VAR_FILE, "utf8");
        const data = JSON.parse(content);

        if (!data || typeof data !== "object" || Array.isArray(data)) {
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

export async function loadConfigVariables() {
    const data = await readRuntimeJson("variables", VAR_FILE, variablesCache);

    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new TypeError("Stored configuration variables are invalid.");
    }

    updateConfigVariables(data);
    return variablesCache;
}

function getSetting(key, fallback, maxLength = 40) {
    const value = variablesCache[key];

    if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
        return fallback;
    }

    return value.trim();
}

function getBotInfo() {
    const raw = String(process.env.BOT_INFO || "").trim();
    const parts = raw ? raw.split(";").map(value => value.trim()) : [];

    return {
        botName: parts[0] || "",
        ownerName: parts[1] || "",
        menuImageUrl: parts[2] || ""
    };
}

function parseSudoNumbers() {
    return [...new Set(
        String(process.env.SUDO || "")
            .split(/[;,\\s]+/)
            .map(value => value.replace(/\\D/g, ""))
            .filter(value => /^\\d{8,15}$/.test(value))
    )];
}

function parseAudioData() {
    const parts = String(process.env.AUDIO_DATA || "").split(";");
    return {
        title: (parts[0] || "").trim(),
        body: (parts[1] || "").trim(),
        imageUrl: (parts[2] || "").trim()
    };
}

function detectPlatform() {
    if (process.env.RENDER) return "RENDER";
    if (process.env.RAILWAY_ENVIRONMENT) return "RAILWAY";
    if (process.env.HEROKU_APP_NAME) return "HEROKU";
    if (process.env.VERCEL) return "VERCEL";

    if (process.env.TERMUX_VERSION || process.env.PREFIX?.includes("com.termux")) {
        return "TERMUX";
    }

    if (process.env.ANDROID_ROOT) return "ANDROID";
    if (process.platform === "win32") return "WINDOWS";
    if (process.platform === "darwin") return "MACOS";
    if (process.platform === "linux") return "LINUX";

    return os.platform().toUpperCase();
}

export const config = {
    get botName() {
        return getBotInfo().botName || getSetting("botname", "SPIDER-MD");
    },

    get ownerName() {
        return getBotInfo().ownerName || getSetting("ownername", "BLIX-XER");
    },

    get menuImageUrl() {
        return getBotInfo().menuImageUrl;
    },

    get sudoNumbers() {
        return parseSudoNumbers();
    },

    get audioData() {
        return parseAudioData();
    },

    get alwaysOnline() {
        const value = String(process.env.ALWAYS_ONLINE || "off").trim().toLowerCase();
        return ["on", "true", "yes", "1"].includes(value);
    },

    ownerNumber: "918075298454",

    get prefix() {
        const prefix = getSetting("prefix", ".", 5);

        if (!prefix || /\\s/.test(prefix)) return ".";
        return prefix;
    },

    version: "1.1.1",

    get mode() {
        return String(variablesCache.mode || "private").toLowerCase() === "public"
            ? "public"
            : "private";
    },

    platform: detectPlatform()
};
