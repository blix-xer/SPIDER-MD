import fs from "node:fs/promises";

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

export async function loadProcessedMessages() {
    if (loaded) return entries.size;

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

    if (parsed !== undefined) {
        if (
            !parsed ||
            parsed.version !== 1 ||
            !Array.isArray(parsed.messages)
        ) {
            throw new Error(
                "Processed-message history has an invalid format. Startup stopped to protect against duplicate processing."
            );
        }

        const now = Date.now();

        for (const entry of parsed.messages) {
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
    }

    pruneEntries();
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

    const snapshot = {
        version: 1,
        messages: [...entries].map(([messageKey, messageTimestamp]) => ({
            key: messageKey,
            timestamp: messageTimestamp
        }))
    };

    const content = JSON.stringify(snapshot, null, 2) + "\n";
    const temporaryFile = `${LEDGER_FILE}.tmp`;

    const write = writeQueue.catch(() => {}).then(async () => {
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