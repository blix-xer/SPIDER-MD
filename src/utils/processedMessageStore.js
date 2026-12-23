import fs from "node:fs/promises";
import {
    hasSupabaseRuntimeStorage,
    runtimeTableRequest,
    getRuntimeTenantId
} from "./runtimeStore.js";

const LEDGER_FILE = "data/processed-messages.json";
const MAX_MESSAGES = 10000;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const entries = new Map();

let loaded = false;
let writeQueue = Promise.resolve();

function pruneEntries() {
    const cutoff = Date.now() - RETENTION_MS;

    for (const [key, timestamp] of entries) {
        if (timestamp < cutoff) {
            entries.delete(key);
        }
    }

    while (entries.size > MAX_MESSAGES) {
        const oldestKey = entries.keys().next().value;
        entries.delete(oldestKey);
    }
}

function addValidEntries(messages) {
    const now = Date.now();

    for (const entry of messages) {
        if (
            typeof entry?.key !== "string" ||
            !entry.key ||
            !Number.isFinite(entry.timestamp) ||
            entry.timestamp <= 0 ||
            entry.timestamp > now + 60000
        ) {
            continue;
        }

        entries.set(entry.key, entry.timestamp);
    }

    pruneEntries();
}

async function loadFromLocalFile() {
    let parsed;

    try {
        const content = await fs.readFile(LEDGER_FILE, "utf8");
        parsed = JSON.parse(content);
    } catch (error) {
        if (error.code !== "ENOENT") {
            throw new Error(
                `Cannot safely load processed-message history: ${error.message}`
            );
        }
    }

    if (parsed === undefined) return;

    if (
        !parsed ||
        parsed.version !== 1 ||
        !Array.isArray(parsed.messages)
    ) {
        throw new Error(
            "Processed-message history has an invalid format. Startup stopped to protect against duplicate processing."
        );
    }

    addValidEntries(parsed.messages);
}

export async function loadProcessedMessages() {
    if (loaded) return entries.size;

    if (hasSupabaseRuntimeStorage()) {
        const cutoff = new Date(Date.now() - RETENTION_MS).toISOString();
        const tenantId = getRuntimeTenantId();

        // Import messages written by the previous global ledger during the
        // transition window. The legacy table remains untouched.
        const legacyRows = await runtimeTableRequest("spider_processed_messages", {
            filters: {
                select: "message_key,processed_at",
                processed_at: `gte.${cutoff}`,
                order: "processed_at.desc",
                limit: String(MAX_MESSAGES)
            }
        });

        if (Array.isArray(legacyRows) && legacyRows.length) {
            const batchSize = 500;

            for (let offset = 0; offset < legacyRows.length; offset += batchSize) {
                const batch = legacyRows.slice(offset, offset + batchSize);

                await runtimeTableRequest("spider_bot_processed_messages", {
                    method: "POST",
                    body: batch.map(row => ({
                        tenant_id: tenantId,
                        message_key: row.message_key,
                        processed_at: row.processed_at
                    })),
                    prefer: "resolution=ignore-duplicates,return=minimal"
                });
            }
        }

        const rows = await runtimeTableRequest("spider_bot_processed_messages", {
            filters: {
                select: "message_key,processed_at",
                tenant_id: "eq." + tenantId,
                processed_at: `gte.${cutoff}`,
                order: "processed_at.desc",
                limit: String(MAX_MESSAGES)
            }
        });

        if (Array.isArray(rows) && rows.length > 0) {
            addValidEntries(
                rows.map(row => ({
                    key: row.message_key,
                    timestamp: Date.parse(row.processed_at)
                }))
            );
        } else {
            // First deployment can import a local ledger if one is present.
            await loadFromLocalFile();

            if (entries.size > 0) {
                await runtimeTableRequest("spider_bot_processed_messages", {
                    method: "POST",
                    body: [...entries].map(([messageKey, processedAt]) => ({
                        tenant_id: tenantId,
                        message_key: messageKey,
                        processed_at: new Date(processedAt).toISOString()
                    })),
                    prefer: "resolution=merge-duplicates,return=minimal"
                });
            }
        }

        await runtimeTableRequest("spider_bot_processed_messages", {
            method: "DELETE",
            filters: {
                tenant_id: "eq." + tenantId,
                processed_at: `lt.${cutoff}`
            }
        });
    } else {
        await loadFromLocalFile();
    }

    loaded = true;
    return entries.size;
}

export function getProcessedMessageEntries() {
    if (!loaded) {
        throw new Error(
            "Processed-message history must be loaded before creating the scheduler."
        );
    }

    return [...entries].map(([key, timestamp]) => ({
        key,
        timestamp
    }));
}

export async function markProcessedMessage(key, timestamp = Date.now()) {
    if (!loaded) {
        throw new Error("Processed-message history is not loaded.");
    }

    if (
        typeof key !== "string" ||
        !key ||
        !Number.isFinite(timestamp)
    ) {
        throw new TypeError("Invalid processed-message record.");
    }

    entries.delete(key);
    entries.set(key, timestamp);
    pruneEntries();

    const write = writeQueue.catch(() => {}).then(async () => {
        if (hasSupabaseRuntimeStorage()) {
            await runtimeTableRequest("spider_bot_processed_messages", {
                method: "POST",
                filters: { on_conflict: "tenant_id,message_key" },
                body: {
                    tenant_id: getRuntimeTenantId(),
                    message_key: key,
                    processed_at: new Date(timestamp).toISOString()
                },
                prefer: "resolution=merge-duplicates,return=minimal"
            });
            return;
        }

        const snapshot = {
            version: 1,
            messages: [...entries].map(([messageKey, messageTimestamp]) => ({
                key: messageKey,
                timestamp: messageTimestamp
            }))
        };

        const content = JSON.stringify(snapshot, null, 2) + "\n";
        const temporaryFile = `${LEDGER_FILE}.tmp`;

        await fs.mkdir("data", { recursive: true });

        try {
            await fs.writeFile(temporaryFile, content, {
                encoding: "utf8",
                mode: 0o600
            });

            await fs.rename(temporaryFile, LEDGER_FILE);
        } catch (error) {
            await fs.unlink(temporaryFile).catch(() => {});
            throw error;
        }
    });

    writeQueue = write;
    await write;
}
