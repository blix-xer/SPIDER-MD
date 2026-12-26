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
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    console.log("[SPIDER-MD] Central session API request started:", path);

    try {
        const response = await fetch(SESSION_API_BASE + path, {
            method: "POST",
            headers: {
                Authorization: "Bearer " + sessionId,
                "Content-Type": "application/json",
                Accept: "application/json"
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: controller.signal
        });

        console.log(
            "[SPIDER-MD] Central session API response received:",
            path,
            "HTTP",
            response.status,
            "| Content-Type:",
            response.headers.get("content-type") || "unknown"
        );

        // Keep the timeout active while reading the response body too.
        const responseText = await response.text();
        let result;

        try {
            result = responseText ? JSON.parse(responseText) : {};
        } catch {
            throw new Error(
                "Central SPIDER-API returned invalid JSON at " + path +
                " (HTTP " + response.status + ")."
            );
        }

        if (!response.ok || result.status !== true) {
            const error = new Error(
                result.error || "Central SPIDER-API session request failed (HTTP " + response.status + ")."
            );
            error.statusCode = response.status;
            throw error;
        }

        console.log(
            "[SPIDER-MD] Central session API request completed:",
            path,
            "in",
            Date.now() - startedAt + "ms"
        );

        return result;
    } catch (error) {
        if (controller.signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") {
            const timeoutError = new Error(
                "Central SPIDER-API request timed out at " + path +
                " after " + timeoutMs + "ms (including response-body reading)."
            );
            timeoutError.cause = error;
            console.error("[SPIDER-MD] Central session API timeout:", path, "after", Date.now() - startedAt + "ms");
            throw timeoutError;
        }

        console.error(
            "[SPIDER-MD] Central session API request failed:",
            path,
            "after",
            Date.now() - startedAt + "ms:",
            error?.message || error
        );
        throw error;
    } finally {
        clearTimeout(timeout);
    }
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
            const mutations = [];

            // Stage changes first. Do not alter the live in-memory key store
            // until SPIDER-API confirms the complete atomic database write.
            for (const [type, values] of Object.entries(data)) {
                entries[type] = {};
                for (const [id, value] of Object.entries(values)) {
                    if (value === null) {
                        entries[type][id] = null;
                        mutations.push({ type, id, value: null });
                    } else {
                        const cloned = deserialize(serialize(value));
                        entries[type][id] = JSON.parse(serialize(cloned));
                        mutations.push({ type, id, value: cloned });
                    }
                }
            }

            await sessionApiRequest(
                "/api/session/keys",
                sessionId,
                { entries }
            );

            // The remote transaction succeeded; now commit the same changes
            // to the local key store.
            for (const mutation of mutations) {
                const key = mutation.type + ":" + mutation.id;
                if (mutation.value === null) {
                    keyStore.delete(key);
                } else {
                    keyStore.set(key, mutation.value);
                }
            }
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


const PAIRING_SERVICE_BASE = (
    process.env.PAIRING_SERVICE_URL || "https://blix-xer-pairing.onrender.com"
).replace(/\/+$/, "");

export async function reportPairingSessionLoggedOut(sessionId) {
    if (!/^Blix-xer:[a-fA-F0-9]{10}$/.test(sessionId || "")) {
        throw new Error("Cannot report logout: SESSION_ID format is invalid.");
    }

    const maxAttempts = 3;
    let lastError;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);

        try {
            const response = await fetch(
                PAIRING_SERVICE_BASE + "/api/session/logout",
                {
                    method: "POST",
                    headers: {
                        Authorization: "Bearer " + sessionId,
                        Accept: "application/json"
                    },
                    signal: controller.signal
                }
            );

            const responseText = await response.text();
            let result = {};

            try {
                result = responseText ? JSON.parse(responseText) : {};
            } catch {
                const error = new Error(
                    "Pairing service returned invalid JSON (HTTP " + response.status + ")."
                );
                error.statusCode = response.status;
                throw error;
            }

            if (!response.ok || result.status !== true) {
                const error = new Error(
                    result.error ||
                    "Pairing service logout update failed (HTTP " + response.status + ")."
                );
                error.statusCode = response.status;
                throw error;
            }

            console.log(
                "[SPIDER-MD] Pairing website logout status updated successfully."
            );

            return result;
        } catch (error) {
            lastError = error;
            const statusCode = Number(error?.statusCode) || 0;
            const retryable = !statusCode || statusCode === 429 || statusCode >= 500;

            if (!retryable || attempt === maxAttempts) break;

            console.warn(
                "[SPIDER-MD] Pairing website logout notification failed; retrying:",
                { attempt, maxAttempts, statusCode: statusCode || null }
            );
            await new Promise(resolve => setTimeout(resolve, attempt * 1000));
        } finally {
            clearTimeout(timeout);
        }
    }

    console.error(
        "[SPIDER-MD] Pairing website logout notification failed after retries:",
        lastError?.message || lastError
    );
    throw lastError || new Error("Pairing website logout notification failed.");
}
