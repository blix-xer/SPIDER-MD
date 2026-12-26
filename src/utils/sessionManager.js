import {
    BufferJSON,
    makeCacheableSignalKeyStore,
    proto
} from "@whiskeysockets/baileys";
import pino from "pino";

const SESSION_API_BASE = (
    process.env.SPIDER_API_URL || "https://spider-api-0ytw.onrender.com"
).replace(/\/+$/, "");
const sessionLogger = pino({ level: "silent" });

function serialize(value) {
    return JSON.stringify(value, BufferJSON.replacer);
}

function deserialize(value) {
    return JSON.parse(value, BufferJSON.reviver);
}

async function sessionApiRequest(path, sessionId, body, timeoutMs = 30000) {
    const startedAt = Date.now();
    console.log("[SPIDER-MD] Central session API request started:", path);

    let response;
    try {
        response = await fetch(SESSION_API_BASE + path, {
            method: "POST",
            headers: {
                Authorization: "Bearer " + sessionId,
                "Content-Type": "application/json",
                Accept: "application/json"
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (error) {
        if (error?.name === "TimeoutError" || error?.name === "AbortError") {
            throw new Error(
                "Central SPIDER-API request timed out at " + path +
                " after " + timeoutMs + "ms."
            );
        }
        throw error;
    }

    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.status !== true) {
        const error = new Error(
            result.error || "Central SPIDER-API session request failed (HTTP " + response.status + ")."
        );
        error.statusCode = response.status;
        throw error;
    }

    console.log("[SPIDER-MD] Central session API request completed:", path, "in", Date.now() - startedAt + "ms");
    return result;
}

export async function restoreSupabaseSession(sessionId) {
    if (!/^Blix-xer:[a-fA-F0-9]{10}$/.test(sessionId || "")) {
        throw new Error("Invalid Blix-xer SESSION_ID format.");
    }

    console.log("[SPIDER-MD] Restoring encrypted WhatsApp session through central SPIDER-API...");
    const restored = await sessionApiRequest(
        "/api/session/restore",
        sessionId,
        undefined,
        120000
    );

    if (!restored.creds || !Array.isArray(restored.keys)) {
        throw new Error("Central SPIDER-API returned an incomplete WhatsApp session.");
    }

    const creds = deserialize(JSON.stringify(restored.creds));
    const keyStore = new Map();

    for (const row of restored.keys) {
        if (
            !row ||
            typeof row.type !== "string" ||
            typeof row.id !== "string" ||
            !Object.prototype.hasOwnProperty.call(row, "value")
        ) {
            throw new Error("Central SPIDER-API returned an invalid authentication key.");
        }
        keyStore.set(row.type + ":" + row.id, row.value);
    }

    const rawKeys = {
        async get(type, ids) {
            const result = {};
            for (const id of ids) {
                const value = keyStore.get(type + ":" + id);
                if (value === undefined) continue;
                const cloned = deserialize(serialize(value));
                result[id] = type === "app-state-sync-key"
                    ? proto.Message.AppStateSyncKeyData.fromObject(cloned)
                    : cloned;
            }
            return result;
        },

        async set(data) {
            const entries = {};
            for (const [type, values] of Object.entries(data)) {
                entries[type] = {};
                for (const [id, value] of Object.entries(values)) {
                    if (value === null) {
                        keyStore.delete(type + ":" + id);
                        entries[type][id] = null;
                    } else {
                        const cloned = deserialize(serialize(value));
                        keyStore.set(type + ":" + id, cloned);
                        entries[type][id] = JSON.parse(serialize(cloned));
                    }
                }
            }

            await sessionApiRequest(
                "/api/session/keys",
                sessionId,
                { entries }
            );
        }
    };

    const state = {
        creds,
        keys: makeCacheableSignalKeyStore(rawKeys, sessionLogger)
    };

    async function saveCreds() {
        await sessionApiRequest(
            "/api/session/creds",
            sessionId,
            { creds: serialize(creds) }
        );
    }

    console.log(
        "[SPIDER-MD] WhatsApp session restored through central SPIDER-API. Authentication keys loaded:",
        keyStore.size
    );

    return { state, saveCreds };
}
