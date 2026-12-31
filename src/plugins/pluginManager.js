import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { config } from "../config.js";
import { isOwnerMessage } from "../utils/identity.js";
import { getDatabaseStatus, getDocument, setDocument } from "../database/index.js";

const DATA_DIR = path.join(process.cwd(), "data");
const PLUGIN_DIR = path.join(DATA_DIR, "external-plugins");
const REGISTRY_FILE = path.join(DATA_DIR, "external-plugins.json");
const MAX_PLUGIN_BYTES = 256 * 1024;
const GIST_ID_PATTERN = /^[a-f0-9]{32}$/i;
const DATABASE_REGISTRY_KEY = "external-plugins";
const PLUGIN_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;

let commandHooks = null;
const loadedPlugins = new Map();

export function setExternalPluginHooks(hooks) {
    if (
        !hooks ||
        typeof hooks.registerPlugin !== "function" ||
        typeof hooks.unregisterPlugin !== "function"
    ) {
        throw new TypeError("External plugin command hooks are required.");
    }

    commandHooks = hooks;
}

function isOwner(sock, message) {
    return isOwnerMessage(sock, message, config.ownerNumber);
}

async function reply(sock, message, text) {
    await sock.sendMessage(
        message.key.remoteJid,
        { text },
        { quoted: message }
    );
}

function italicLine(value) {
    return `_${String(value).replace(/_/g, "\\_")}_`;
}

function extractArgument(context, args = []) {
    const rawArgs = String(context?.rawArgs || "");
    const remainder = rawArgs.replace(/^\S+\s*/, "").trim();

    if (remainder) {
        const quoted = remainder.match(/^(?:"([^"]+)"|'([^']+)')/);
        if (quoted) return (quoted[1] || quoted[2]).trim();
        return remainder.split(/\s+/)[0].trim();
    }

    return Array.isArray(args) ? String(args[0] || "").trim() : "";
}

function getGistId(value) {
    let parsed;

    try {
        parsed = new URL(String(value || "").trim());
    } catch {
        throw new Error("Send a valid public GitHub Gist URL.");
    }

    if (
        parsed.protocol !== "https:" ||
        parsed.hostname.toLowerCase() !== "gist.github.com"
    ) {
        throw new Error("Only https://gist.github.com links are supported.");
    }

    const id = parsed.pathname.split("/").filter(Boolean).at(-1) || "";
    if (!GIST_ID_PATTERN.test(id)) {
        throw new Error("The Gist URL does not contain a valid Gist ID.");
    }

    return id.toLowerCase();
}

function normalizeGistUrl(value, gistId) {
    const parsed = new URL(String(value).trim());
    const owner = parsed.pathname.split("/").filter(Boolean)[0];
    return owner
        ? `https://gist.github.com/${owner}/${gistId}`
        : `https://gist.github.com/${gistId}`;
}

async function readLocalRegistry() {
    await fs.mkdir(DATA_DIR, { recursive: true });

    try {
        const parsed = JSON.parse(await fs.readFile(REGISTRY_FILE, "utf8"));

        // Older SPIDER-MD builds stored names only; those entries were not
        // executable plugins, so only validated Gist records are retained.
        if (!Array.isArray(parsed)) {
            console.error("[SPIDER-MD] External plugin registry is not an array; ignoring it.");
            return [];
        }

        return parsed.filter(record =>
            record &&
            typeof record === "object" &&
            GIST_ID_PATTERN.test(String(record.gistId || "")) &&
            typeof record.url === "string" &&
            typeof record.pluginName === "string"
        );
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.error("[SPIDER-MD] Could not read external plugin registry:", error?.message || error);
        }
        return [];
    }
}

async function saveRegistry(records) {
    const status = getDatabaseStatus();
    if (!status.enabled) {
        throw new Error("The configured database is unavailable. External plugins were not saved.");
    }

    const persisted = records.map(record => ({
        gistId: record.gistId,
        url: record.url,
        filename: record.filename,
        pluginName: record.pluginName,
        commands: record.commands,
        source: record.source
    }));

    await setDocument(DATABASE_REGISTRY_KEY, persisted);

    // Keep a best-effort local compatibility mirror; the database remains authoritative.
    try {
        await fs.mkdir(DATA_DIR, { recursive: true });
        const temporaryFile = `${REGISTRY_FILE}.tmp`;
        await fs.writeFile(temporaryFile, JSON.stringify(persisted, null, 2), "utf8");
        await fs.rename(temporaryFile, REGISTRY_FILE);
    } catch (error) {
        console.warn("[SPIDER-MD] External plugin database save succeeded; local cache mirror failed:", error?.message || error);
    }
}

async function readRegistry() {
    const status = getDatabaseStatus();
    if (status.enabled) {
        const stored = await getDocument(DATABASE_REGISTRY_KEY);
        if (Array.isArray(stored)) {
            return stored.filter(record =>
                record &&
                typeof record === "object" &&
                GIST_ID_PATTERN.test(String(record.gistId || "")) &&
                typeof record.url === "string" &&
                typeof record.pluginName === "string" &&
                typeof record.source === "string"
            );
        }

        // One-time migration from the previous local-file registry.
        const legacy = await readLocalRegistry();
        if (legacy.length) {
            const migrated = [];
            for (const record of legacy) {
                const filePath = path.join(PLUGIN_DIR, `${record.gistId}.mjs`);
                try {
                    const source = await fs.readFile(filePath, "utf8");
                    migrated.push({ ...record, source });
                } catch (error) {
                    if (error.code !== "ENOENT") throw error;
                }
            }
            if (migrated.length) {
                await setDocument(DATABASE_REGISTRY_KEY, migrated);
                return migrated;
            }
        }
        return [];
    }

    return readLocalRegistry();
}

function validatePlugin(candidate) {
    const plugin = candidate?.default ?? candidate;

    if (
        !plugin ||
        typeof plugin !== "object" ||
        !PLUGIN_NAME_PATTERN.test(String(plugin.name || "")) ||
        typeof plugin.execute !== "function"
    ) {
        throw new Error(
            "Invalid plugin format. Export a default object with a valid name and an execute(sock, message, args) function."
        );
    }

    const aliases = Array.isArray(plugin.aliases) ? plugin.aliases : [];
    if (
        aliases.some(alias => !PLUGIN_NAME_PATTERN.test(String(alias))) ||
        new Set([plugin.name, ...aliases].map(name => String(name).toLowerCase())).size !== aliases.length + 1
    ) {
        throw new Error("Plugin aliases must be valid and unique.");
    }

    return plugin;
}

async function fetchGistSource(gistId) {
    const response = await fetch(
        `https://api.github.com/gists/${gistId}`,
        {
            headers: {
                Accept: "application/vnd.github+json",
                "User-Agent": "SPIDER-MD-external-plugin-loader"
            },
            signal: AbortSignal.timeout(15000)
        }
    );

    if (!response.ok) {
        throw new Error(
            response.status === 404
                ? "Gist not found. Make sure it is public."
                : `GitHub Gist request failed (HTTP ${response.status}).`
        );
    }

    const gist = await response.json();
    const files = Object.entries(gist.files || {}).filter(([filename, file]) =>
        typeof filename === "string" &&
        file &&
        typeof file === "object"
    );

    if (!files.length) {
        throw new Error("The Gist does not contain a readable plugin source file.");
    }

    // Gist filenames are labels, not module types. The source is saved locally
    // as .mjs before import, so extensionless Jarvis-style filenames work too.
    const preferred = files.filter(([filename]) =>
        /^(?:plugin|index)(?:\.[^/]*)?$/i.test(filename)
    );

    if (files.length > 1 && preferred.length !== 1) {
        throw new Error(
            "The Gist must contain one plugin source file, or clearly name it plugin/index."
        );
    }

    const [filename, file] = preferred[0] || files[0];
    let source = file.content;

    if (typeof source !== "string" && file.raw_url) {
        const rawResponse = await fetch(file.raw_url, {
            headers: { "User-Agent": "SPIDER-MD-external-plugin-loader" },
            signal: AbortSignal.timeout(15000)
        });

        if (!rawResponse.ok) {
            throw new Error("Could not download the Gist's JavaScript file.");
        }

        source = await rawResponse.text();
    }

    if (typeof source !== "string" || !source.trim()) {
        throw new Error("The Gist's JavaScript file is empty or unavailable.");
    }

    if (Buffer.byteLength(source, "utf8") > MAX_PLUGIN_BYTES) {
        throw new Error("Plugin files must be 256 KB or smaller.");
    }

    return { filename, source };
}

async function importPluginFile(filePath) {
    const imported = await import(
        `${pathToFileURL(filePath).href}?loaded=${Date.now()}-${Math.random()}`
    );
    return validatePlugin(imported.default);
}

export async function loadExternalPlugins() {
    if (!commandHooks) {
        throw new Error("External plugin command hooks have not been configured.");
    }

    await fs.mkdir(PLUGIN_DIR, { recursive: true });
    const records = await readRegistry();

    for (const record of records) {
        const filePath = path.join(PLUGIN_DIR, `${record.gistId}.mjs`);

        try {
            if (typeof record.source === "string" && record.source.trim()) {
                await fs.writeFile(filePath, record.source, "utf8");
            } else {
                await fs.access(filePath);
            }
            const plugin = await importPluginFile(filePath);
            commandHooks.registerPlugin(plugin);
            loadedPlugins.set(record.gistId, plugin);
            console.log(
                `[SPIDER-MD] External plugin loaded: ${plugin.name} (${record.gistId})`
            );
        } catch (error) {
            console.error(
                `[SPIDER-MD] External plugin load failed (${record.gistId}):`,
                error?.message || error
            );
        }
    }

    return loadedPlugins.size;
}

async function installFromGist(sock, message, gistUrl) {
    const gistId = getGistId(gistUrl);
    const records = await readRegistry();

    if (records.some(record => record.gistId.toLowerCase() === gistId)) {
        throw new Error("This Gist is already installed. Use .remove with the same Gist URL first.");
    }

    const { filename, source } = await fetchGistSource(gistId);
    await fs.mkdir(PLUGIN_DIR, { recursive: true });

    const filePath = path.join(PLUGIN_DIR, `${gistId}.mjs`);
    const temporaryPath = `${filePath}.tmp`;

    await fs.writeFile(temporaryPath, source, "utf8");
    await fs.rename(temporaryPath, filePath);

    let plugin;

    try {
        plugin = await importPluginFile(filePath);
        commandHooks.registerPlugin(plugin);

        const record = {
            gistId,
            url: normalizeGistUrl(gistUrl, gistId),
            filename,
            pluginName: plugin.name,
            commands: [plugin.name, ...(plugin.aliases || [])],
            source
        };

        try {
            await saveRegistry([...records, record]);
        } catch (error) {
            commandHooks.unregisterPlugin(plugin);
            throw error;
        }

        loadedPlugins.set(gistId, plugin);
        return record;
    } catch (error) {
        await fs.unlink(filePath).catch(() => {});
        await fs.unlink(temporaryPath).catch(() => {});
        throw error;
    }
}

async function removeByGist(gistUrl) {
    const gistId = getGistId(gistUrl);
    const records = await readRegistry();
    const record = records.find(item => item.gistId.toLowerCase() === gistId);

    if (!record) {
        throw new Error("No installed plugin matches that Gist URL.");
    }

    await saveRegistry(records.filter(item => item.gistId.toLowerCase() !== gistId));

    const loaded = loadedPlugins.get(gistId);
    if (loaded) {
        commandHooks.unregisterPlugin(loaded);
        loadedPlugins.delete(gistId);
    }

    await fs.unlink(path.join(PLUGIN_DIR, `${gistId}.mjs`)).catch(error => {
        if (error.code !== "ENOENT") {
            console.error("[SPIDER-MD] Could not remove external plugin file:", error);
        }
    });

    return record;
}

export const pluginManagerPlugins = [
    {
        name: "plugin",
        ownerOnly: true,
        category: "OWNER",
        description: "Install an external plugin from a public GitHub Gist",

        async execute(sock, message, args, context) {
            if (!isOwner(sock, message)) return;

            const gistUrl = extractArgument(context, args);
            if (!gistUrl) {
                return reply(
                    sock,
                    message,
                    italicLine("Usage: .plugin \"Gist URL\"")
                );
            }

            try {
                const record = await installFromGist(sock, message, gistUrl);
                return reply(
                    sock,
                    message,
                    italicLine(
                        `New plugin installed : ${[
                            ...(record.commands || []).filter(name => name !== record.pluginName),
                            record.pluginName
                        ].join(", ")}`
                    )
                );
            } catch (error) {
                return reply(sock, message, italicLine(error?.message || "Plugin installation failed."));
            }
        }
    },
    {
        name: "remove",
        ownerOnly: true,
        category: "OWNER",
        description: "Remove an external plugin by its Gist URL",

        async execute(sock, message, args, context) {
            if (!isOwner(sock, message)) return;

            const gistUrl = extractArgument(context, args);
            if (!gistUrl) {
                return reply(
                    sock,
                    message,
                    italicLine("Usage: .remove \"Gist URL\"")
                );
            }

            try {
                const record = await removeByGist(gistUrl);
                return reply(
                    sock,
                    message,
                    italicLine(`Plugin ${record.pluginName} removed successfully.`)
                );
            } catch (error) {
                return reply(sock, message, italicLine(error?.message || "Plugin removal failed."));
            }
        }
    },
    {
        name: "plugins",
        ownerOnly: true,
        category: "OWNER",
        description: "List installed external plugins",

        async execute(sock, message) {
            if (!isOwner(sock, message)) return;

            try {
                const records = await readRegistry();

                if (!records.length) {
                    return reply(sock, message, italicLine("No plugin installed"));
                }

                const lines = [
                    italicLine(`Total plugins: ${records.length}`),
                    ...records.map(record =>
                        italicLine(`${record.pluginName}: ${record.url}`)
                    )
                ];

                return reply(sock, message, lines.join("\n"));
            } catch (error) {
                return reply(sock, message, italicLine(error?.message || "Could not read installed plugins."));
            }
        }
    }
];
