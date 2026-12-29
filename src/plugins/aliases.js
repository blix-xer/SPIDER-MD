import fs from "node:fs/promises";
import { config } from "../config.js";
import path from "node:path";
import { getDatabaseStatus, getDocument, setDocument } from "../database/index.js";

const DOCUMENT_KEY = "command-aliases.json";
const FALLBACK_FILE = path.join(process.cwd(), "data", "command-aliases.json");
const MAX_ALIASES = 50;
const MAX_TARGET_LENGTH = 240;
const ALIAS_PATTERN = /^[a-z][a-z0-9_-]{0,23}$/i;

let cachedAliases = null;
let cacheExpiresAt = 0;
let writeQueue = Promise.resolve();

function normalizeStore(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result = {};
    for (const [name, entry] of Object.entries(value)) {
        const key = String(name).toLowerCase();
        if (!ALIAS_PATTERN.test(key)) continue;
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const target = String(entry.target || "").toLowerCase();
        const args = Array.isArray(entry.args)
            ? entry.args.filter(item => typeof item === "string").slice(0, 20)
            : [];
        if (!/^[a-z][a-z0-9_-]{0,39}$/i.test(target)) continue;
        result[key] = { target, args };
    }
    return result;
}

async function readFallbackFile() {
    try {
        return normalizeStore(JSON.parse(await fs.readFile(FALLBACK_FILE, "utf8")));
    } catch (error) {
        if (error.code === "ENOENT") return {};
        throw error;
    }
}

async function loadAliases(force = false) {
    if (!force && cachedAliases && Date.now() < cacheExpiresAt) return cachedAliases;
    const status = getDatabaseStatus();
    const stored = status.enabled
        ? await getDocument(DOCUMENT_KEY)
        : await readFallbackFile();
    cachedAliases = normalizeStore(stored);
    cacheExpiresAt = Date.now() + 5000;
    return cachedAliases;
}

async function saveAliases(value) {
    const normalized = normalizeStore(value);
    const status = getDatabaseStatus();
    if (status.enabled) {
        await setDocument(DOCUMENT_KEY, normalized);
    } else {
        await fs.mkdir(path.dirname(FALLBACK_FILE), { recursive: true });
        const temporary = `${FALLBACK_FILE}.tmp`;
        await fs.writeFile(temporary, JSON.stringify(normalized, null, 2), "utf8");
        await fs.rename(temporary, FALLBACK_FILE);
    }
    cachedAliases = normalized;
    cacheExpiresAt = Date.now() + 5000;
}

function withAliasLock(work) {
    const next = writeQueue.then(work, work);
    writeQueue = next.catch(() => {});
    return next;
}

function prefix() { return String(config.prefix || "."); }

function reply(sock, message, text) {
    return sock.sendMessage(message.key.remoteJid, { text }, { quoted: message });
}

export function validateAliasName(value) {
    return typeof value === "string" && ALIAS_PATTERN.test(value);
}

export function resolveAliasFromStore(store, command, args = []) {
    const entry = store?.[String(command || "").toLowerCase()];
    if (!entry) return null;
    return {
        command: entry.target,
        args: [...entry.args, ...args]
    };
}

export async function resolveCommandAlias(command, args = []) {
    const aliases = await loadAliases();
    return resolveAliasFromStore(aliases, command, args);
}

export const aliasPlugin = {
    name: "alias",
    aliases: ["aliases"],
    ownerOnly: true,
    category: "OWNER",
    description: "Create persistent shortcuts for existing commands",

    async execute(sock, message, args, context = {}) {
        const action = String(args.shift() || "list").toLowerCase();

        if (action === "list") {
            const aliases = await loadAliases(true);
            const rows = Object.entries(aliases)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([name, entry]) => `${prefix()}${name} → ${prefix()}${entry.target}${entry.args.length ? ` ${entry.args.join(" ")}` : ""}`);
            return reply(
                sock,
                message,
                rows.length
                    ? `SPIDER-MD COMMAND ALIASES ( ${rows.length}/${MAX_ALIASES} )\\n\\n${rows.join("\\n")}`
                    : `No custom aliases have been created yet.\\nUsage: ${prefix()}alias add SHORTCUT COMMAND [default arguments]`
            );
        }

        if (action === "add") {
            const name = String(args.shift() || "").toLowerCase();
            const target = String(args.shift() || "").toLowerCase();
            const targetArgs = args;
            if (!validateAliasName(name) || !/^[a-z][a-z0-9_-]{0,39}$/i.test(target)) {
                return reply(sock, message, `Usage: ${prefix()}alias add SHORTCUT COMMAND [default arguments]\\nShortcut: letters, numbers, _ or -; 24 characters maximum.`);
            }
            const plugins = Array.isArray(context.plugins) ? context.plugins : [];
            const registered = new Set();
            for (const plugin of plugins) {
                if (!plugin) continue;
                if (plugin.name) registered.add(String(plugin.name).toLowerCase());
                for (const item of Array.isArray(plugin.aliases) ? plugin.aliases : []) {
                    registered.add(String(item).toLowerCase());
                }
            }
            if (registered.has(name)) {
                return reply(sock, message, "That shortcut is already a registered SPIDER-MD command.");
            }
            if (!registered.has(target)) {
                return reply(sock, message, `Unknown target command: .${target}\\nChoose an existing SPIDER-MD command.`);
            }
            if (target === "alias" || target === "aliases") {
                return reply(sock, message, "Aliases cannot point to the alias manager.");
            }
            if (targetArgs.join(" ").length > MAX_TARGET_LENGTH || targetArgs.length > 20) {
                return reply(sock, message, "Default arguments are too long.");
            }

            return withAliasLock(async () => {
                const aliases = await loadAliases(true);
                if (!Object.hasOwn(aliases, name) && Object.keys(aliases).length >= MAX_ALIASES) {
                    return reply(sock, message, `Alias limit reached (${MAX_ALIASES}). Remove one before adding another.`);
                }
                aliases[name] = { target, args: targetArgs };
                await saveAliases(aliases);
                return reply(sock, message, `Shortcut created: ${prefix()}${name} → ${prefix()}${target}${targetArgs.length ? ` ${targetArgs.join(" ")}` : ""}`);
            });
        }

        if (["remove", "delete", "del"].includes(action)) {
            const name = String(args.shift() || "").toLowerCase();
            if (!validateAliasName(name)) {
                return reply(sock, message, `Usage: ${prefix()}alias remove SHORTCUT`);
            }
            return withAliasLock(async () => {
                const aliases = await loadAliases(true);
                if (!Object.hasOwn(aliases, name)) {
                    return reply(sock, message, `Shortcut ${prefix()}${name} was not found.`);
                }
                delete aliases[name];
                await saveAliases(aliases);
                return reply(sock, message, `Shortcut ${prefix()}${name} removed.`);
            });
        }

        if (action === "clear") {
            return withAliasLock(async () => {
                await saveAliases({});
                return reply(sock, message, "All custom command shortcuts have been cleared.");
            });
        }

        return reply(
            sock,
            message,
            `SPIDER-MD ALIAS MANAGER\\n\\n${prefix()}alias add SHORTCUT COMMAND [default arguments]\\n${prefix()}alias list\\n${prefix()}alias remove SHORTCUT\\n${prefix()}alias clear`
        );
    }
};
