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
        return getBooleanEnv("ALWAYS_ONLINE", false);
    },

    get botName() {
        return getSetting("botname", "SPIDER-MD");
    },

    get ownerName() {
        return getSetting("ownername", "BLIX-XER");
    },

    ownerNumber: "918075298454",

    get prefix() {
        const prefix = getSetting("prefix", ".", 5);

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
        return String(variablesCache.mode || "private").toLowerCase() === "public"
            ? "public"
            : "private";
    },
    platform: detectPlatform()
};
