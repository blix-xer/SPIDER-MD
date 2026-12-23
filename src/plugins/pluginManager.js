import fs from "node:fs/promises";
import path from "node:path";

import { config } from "../config.js";
import { isOwnerMessage } from "../utils/identity.js";
import {
    getRuntimeTenantId,
    runtimeTableRequest
} from "../utils/runtimeStore.js";

const DATA_DIR = path.join(process.cwd(), "data");
const REGISTRY_FILE = path.join(
    DATA_DIR,
    "external-plugins.json"
);

async function listPluginRows() {
    const tenantId = getRuntimeTenantId();
    const rows = await runtimeTableRequest("spider_bot_plugins", {
        filters: {
            select: "plugin_name,enabled,review_status,settings",
            tenant_id: "eq." + tenantId,
            order: "plugin_name.asc"
        }
    });

    return Array.isArray(rows) ? rows : [];
}

async function registerPlugin(name) {
    const tenantId = getRuntimeTenantId();

    await runtimeTableRequest("spider_bot_plugins", {
        method: "POST",
        filters: { on_conflict: "tenant_id,plugin_name" },
        body: {
            tenant_id: tenantId,
            plugin_name: name,
            enabled: false,
            review_status: "pending",
            settings: {}
        },
        prefer: "resolution=ignore-duplicates,return=minimal"
    });
}

async function readLegacyRegistry() {
    await fs.mkdir(DATA_DIR, { recursive: true });

    try {
        const content = await fs.readFile(REGISTRY_FILE, "utf8");
        const data = JSON.parse(content);

        if (!Array.isArray(data)) {
            throw new Error("Legacy external plugin registry must be an array.");
        }

        return data.filter(
            name =>
                typeof name === "string" &&
                /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name)
        );
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
    }
}

async function readRegistry() {
    const rows = await listPluginRows();

    if (rows.length) {
        return rows.map(row => row.plugin_name);
    }

    const legacyNames = await readLegacyRegistry();

    for (const name of legacyNames) {
        await registerPlugin(name);
    }

    return legacyNames;
}

async function getPlugin(name) {
    const tenantId = getRuntimeTenantId();
    const rows = await runtimeTableRequest("spider_bot_plugins", {
        filters: {
            select: "plugin_name,enabled,review_status,settings",
            tenant_id: "eq." + tenantId,
            plugin_name: "eq." + name,
            limit: "1"
        }
    });

    return Array.isArray(rows) ? rows[0] || null : null;
}

async function savePluginSettings(name, settings) {
    const tenantId = getRuntimeTenantId();

    await runtimeTableRequest("spider_bot_plugins", {
        method: "PATCH",
        filters: {
            tenant_id: "eq." + tenantId,
            plugin_name: "eq." + name
        },
        body: {
            settings,
            updated_at: new Date().toISOString()
        },
        prefer: "return=minimal"
    });
}

function isOwner(sock, message) {
    return isOwnerMessage(
        sock,
        message,
        config.ownerNumber
    );
}

async function reply(sock, message, text) {
    await sock.sendMessage(
        message.key.remoteJid,
        { text },
        { quoted: message }
    );
}

const validPluginName = name =>
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name);

export const pluginManagerPlugins = [
    {
        name: "plugin",
        category: "OWNER",
        description: "Register an external plugin",

        async execute(sock, message, args) {
            if (!isOwner(sock, message)) {
                return reply(
                    sock,
                    message,
                    "This command is restricted to the bot owner."
                );
            }

            const action = (
                args.shift() || ""
            ).toLowerCase();

            if (action === "config") {
                const name = args.shift();

                if (!name || !validPluginName(name)) {
                    return reply(
                        sock,
                        message,
                        "Usage: .plugin config <name> <JSON settings>"
                    );
                }

                const existing = await getPlugin(name);

                if (!existing) {
                    return reply(
                        sock,
                        message,
                        `Plugin "${name}" is not registered.`
                    );
                }

                const rawSettings = args.join(" ").trim();

                if (!rawSettings) {
                    return reply(
                        sock,
                        message,
                        JSON.stringify(existing.settings || {}, null, 2)
                    );
                }

                if (rawSettings.length > 8000) {
                    return reply(
                        sock,
                        message,
                        "Plugin settings are limited to 8 KB."
                    );
                }

                let settings;

                try {
                    settings = JSON.parse(rawSettings);
                } catch {
                    return reply(
                        sock,
                        message,
                        "Invalid JSON. Send a JSON object."
                    );
                }

                if (
                    !settings ||
                    typeof settings !== "object" ||
                    Array.isArray(settings)
                ) {
                    return reply(
                        sock,
                        message,
                        "Plugin settings must be a JSON object."
                    );
                }

                await savePluginSettings(name, settings);

                return reply(
                    sock,
                    message,
                    `Settings saved for plugin "${name}".`
                );
            }

            if (action !== "add") {
                return reply(
                    sock,
                    message,
                    "Usage: .plugin add <name>\\n.plugin config <name> <JSON settings>\\nExample: .plugin add weather"
                );
            }

            const name = args[0];

            if (!name || !validPluginName(name)) {
                return reply(
                    sock,
                    message,
                    "Invalid plugin name.\nUse letters, numbers, _ or - (maximum 40 characters)."
                );
            }

            const registered = await readRegistry();

            if (
                registered.some(
                    item =>
                        item.toLowerCase() === name.toLowerCase()
                )
            ) {
                return reply(
                    sock,
                    message,
                    `Plugin "${name}" is already registered.`
                );
            }

            await registerPlugin(name);

            return reply(
                sock,
                message,
                `External plugin "${name}" registered successfully.\n\nNote: Registration is saved only. Plugin execution will be added later.`
            );
        }
    },

    {
        name: "plugins",
        category: "OWNER",
        description: "List registered external plugins",

        async execute(sock, message) {
            if (!isOwner(sock, message)) {
                return reply(
                    sock,
                    message,
                    "This command is restricted to the bot owner."
                );
            }

            const registered = await readRegistry();

            if (registered.length === 0) {
                return reply(
                    sock,
                    message,
                    "╭━━〔 EXTERNAL PLUGINS 〕━━╮\n┃\n┃ No external plugins added yet.\n┃\n╰━━━━━━━━━━━━━━━━━━━━╯"
                );
            }

            let output =
                "╭━━〔 EXTERNAL PLUGINS 〕━━╮\n";

            output += `┃ Total: ${registered.length}\n`;
            output += "┃\n";

            registered.forEach((name, index) => {
                output += `┃ ${index + 1}. ${name}\n`;
            });

            output += "┃\n";
            output += "╰━━━━━━━━━━━━━━━━━━━━╯";

            return reply(sock, message, output);
        }
    }
];
