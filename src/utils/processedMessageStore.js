import fs from "node:fs/promises";
import {
    hasSupabaseRuntimeStorage,
    runtimeTableRequest
} from "./runtimeStore.js";

const LEDGER_FILE = "data/processed-messages.json";
const MAX_MESSAGES = 10000;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const WRITE_BATCH_DELAY_MS = 25;
const MAX_WRITE_BATCH_SIZE = 100;

const entries = new Map();
const pendingWrites = new Map();

let loaded = false;
let flushTimer = null;
let flushPromise = null;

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

        const rows = await runtimeTableRequest("spider_processed_messages", {
            filters: {
                select: "message_key,processed_at",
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
                await runtimeTableRequest("spider_processed_messages", {
                    method: "POST",
                    body: [...entries].map(([messageKey, processedAt]) => ({
                        message_key: messageKey,
                        processed_at: new Date(processedAt).toISOString()
                    })),
                    prefer: "resolution=merge-duplicates,return=minimal"
                });
            }
        }

        await runtimeTableRequest("spider_processed_messages", {
            method: "DELETE",
            filters: {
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

async function persistBatch(batch) {
    if (hasSupabaseRuntimeStorage()) {
        await runtimeTableRequest("spider_processed_messages", {
            method: "POST",
            filters: { on_conflict: "message_key" },
            body: batch.map(([key, timestamp]) => ({
                message_key: key,
                processed_at: new Date(timestamp).toISOString()
            })),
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
}

function scheduleFlush() {
    if (flushTimer || flushPromise || pendingWrites.size === 0) return;

    flushTimer = setTimeout(() => {
        flushTimer = null;
        void flushProcessedMessages().catch(error => {
            console.error(
                "[SPIDER-MD] Processed-message batch persistence failed:",
                error
            );
        });
    }, WRITE_BATCH_DELAY_MS);
}

export async function flushProcessedMessages() {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }

    if (flushPromise) {
        await flushPromise;
        if (pendingWrites.size > 0) {
            return flushProcessedMessages();
        }
        return;
    }

    if (pendingWrites.size === 0) return;

    const batch = [...pendingWrites].map(([key, item]) => [
        key,
        item.timestamp
    ]);
    const waiters = [...pendingWrites.values()].flatMap(item => item.waiters);
    pendingWrites.clear();

    const currentFlush = persistBatch(batch);
    flushPromise = currentFlush;

    try {
        await currentFlush;
        for (const resolve of waiters) resolve();
    } catch (error) {
        for (const reject of waiters) reject(error);
        throw error;
    } finally {
        if (flushPromise === currentFlush) {
            flushPromise = null;
        }
        scheduleFlush();
    }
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

    return new Promise((resolve, reject) => {
        const pending = pendingWrites.get(key);

        if (pending) {
            pending.timestamp = timestamp;
            pending.waiters.push(resolve);
            pending.rejectors.push(reject);
        } else {
            pendingWrites.set(key, {
                timestamp,
                waiters: [resolve],
                rejectors: [reject]
            });
        }

        if (pendingWrites.size >= MAX_WRITE_BATCH_SIZE) {
            void flushProcessedMessages().catch(error => {
                console.error(
                    "[SPIDER-MD] Processed-message batch persistence failed:",
                    error
                );
            });
        } else {
            scheduleFlush();
        }
    });
}
