import {
    BufferJSON,
    proto
} from "@whiskeysockets/baileys";
import { randomUUID } from "node:crypto";

const configuredSessionApiBase = (
    process.env.SPIDER_API_URL || "https://spider-api-6414.onrender.com"
).replace(/\/+$/, "");

// The previous Render SPIDER-API service URL was retired when the service was
// recreated. Keep existing deployments with that exact legacy value working.
const SESSION_API_BASE = configuredSessionApiBase.replace(
    /^https:\/\/spider-api-0ytw\.onrender\.com(?=\/|$)/i,
    "https://spider-api-6414.onrender.com"
);
let activeLeaseOwner = null;
let leaseHeartbeatTimer = null;

function serialize(value) {
    return JSON.stringify(value, BufferJSON.replacer);
}

function deserialize(value) {
    return JSON.parse(value, BufferJSON.reviver);
}

async function sessionApiRequest(path, sessionId, body, timeoutMs = 90000, extraHeaders = {}) {
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const maxAttempts = 3;
    const retryableStatuses = new Set([408, 425, 429, 500, 502, 503, 504]);
    let lastError;

    console.log("[SPIDER-MD] Central session API request started:", path, "| API host:", new URL(SESSION_API_BASE).host);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
            throw lastError || new Error("Central SPIDER-API request timed out at " + path + ".");
        }

        const controller = new AbortController();
        const attemptTimeoutMs = Math.min(30000, remainingMs);
        const timeout = setTimeout(() => controller.abort(), attemptTimeoutMs);
        let retryAfterMs = 0;

        try {
            const response = await fetch(SESSION_API_BASE + path, {
                method: "POST",
                headers: {
                    Authorization: "Bearer " + sessionId,
                    "Content-Type": "application/json",
                    Accept: "application/json",
                    ...(activeLeaseOwner ? { "X-SPIDER-Session-Lease": activeLeaseOwner } : {}),
                    ...extraHeaders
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
                const parseError = new Error(
                    "Central SPIDER-API returned invalid JSON at " + path +
                    " (HTTP " + response.status + ")."
                );
                parseError.statusCode = response.status;
                throw parseError;
            }

            if (!response.ok || result.status !== true) {
                const error = new Error(
                    result.error || "Central SPIDER-API session request failed (HTTP " + response.status + ")."
                );
                error.statusCode = response.status;
                retryAfterMs = Math.min(
                    Number(response.headers.get("retry-after")) * 1000 || 0,
                    5000
                );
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
            lastError = error;

            if (controller.signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") {
                lastError = new Error(
                    "Central SPIDER-API attempt timed out at " + path +
                    " after " + attemptTimeoutMs + "ms."
                );
                lastError.cause = error;
            }

            const statusCode = Number(lastError?.statusCode) || 0;
            const retryable = !statusCode || retryableStatuses.has(statusCode);
            const timeRemaining = deadline - Date.now();

            if (!retryable || attempt >= maxAttempts || timeRemaining <= 0) {
                console.error(
                    "[SPIDER-MD] Central session API request failed:",
                    path,
                    "after",
                    Date.now() - startedAt + "ms:",
                    lastError?.message || lastError
                );
                throw lastError;
            }

            // Respect the API's Retry-After window. Retrying a shared or
            // session-scoped 429 after only five seconds causes another burst
            // before the limiter resets and can interrupt credential persistence.
            const delayMs = Math.min(
                retryAfterMs || attempt * 750,
                60000,
                Math.max(0, timeRemaining)
            );

            console.warn(
                "[SPIDER-MD] Central session API request failed temporarily; retrying:",
                {
                    path,
                    attempt,
                    maxAttempts,
                    statusCode: statusCode || null,
                    delayMs
                }
            );

            await new Promise(resolve => setTimeout(resolve, delayMs));
        } finally {
            clearTimeout(timeout);
        }
    }

    throw lastError || new Error("Central SPIDER-API request failed at " + path + ".");
}

export async function acquireSessionLease(sessionId, maxWaitMs = 180000) {
    if (activeLeaseOwner) return activeLeaseOwner;
    if (!/^Blix-xer:[a-fA-F0-9]{10}$/.test(sessionId || "")) {
        throw new Error("Cannot acquire a runtime lease: SESSION_ID format is invalid.");
    }

    const owner = randomUUID();
    const deadline = Date.now() + maxWaitMs;
    let conflictLogged = false;

    while (Date.now() < deadline) {
        try {
            await sessionApiRequest(
                "/api/session/lease/acquire",
                sessionId,
                { owner },
                15000
            );
            activeLeaseOwner = owner;
            console.log("[SPIDER-MD] Exclusive WhatsApp session runtime lease acquired.");
            return owner;
        } catch (error) {
            if (Number(error?.statusCode) !== 409) throw error;
            if (!conflictLogged) {
                console.warn("[SPIDER-MD] This WhatsApp session is active on another SPIDER-MD instance; waiting for its runtime lease to be released.");
                conflictLogged = true;
            }
            await new Promise(resolve => setTimeout(resolve, 5000));
        }
    }

    throw new Error("The WhatsApp session is still active on another SPIDER-MD instance. This instance did not start to avoid logging the linked device out.");
}

export function startSessionLeaseHeartbeat(sessionId, onLost) {
    if (!activeLeaseOwner || leaseHeartbeatTimer) return;

    let inFlight = false;
    let consecutiveFailures = 0;
    leaseHeartbeatTimer = setInterval(async () => {
        if (inFlight || !activeLeaseOwner) return;
        inFlight = true;
        try {
            await sessionApiRequest(
                "/api/session/lease/renew",
                sessionId,
                { owner: activeLeaseOwner },
                15000
            );
            consecutiveFailures = 0;
        } catch (error) {
            consecutiveFailures++;
            const statusCode = Number(error?.statusCode) || 0;
            if (statusCode === 401 || statusCode === 409 || consecutiveFailures >= 3) {
                clearInterval(leaseHeartbeatTimer);
                leaseHeartbeatTimer = null;
                console.error("[SPIDER-MD] WhatsApp session runtime lease could not be confirmed. This instance is stopping before the lease expires to prevent concurrent connections.");
                onLost?.(error);
            } else {
                console.error("[SPIDER-MD] WhatsApp session runtime lease renewal failed temporarily:", {
                    consecutiveFailures,
                    error: error?.message || error
                });
            }
        } finally {
            inFlight = false;
        }
    }, 20000);

    leaseHeartbeatTimer.unref?.();
}

export async function releaseSessionLease(sessionId) {
    if (leaseHeartbeatTimer) {
        clearInterval(leaseHeartbeatTimer);
        leaseHeartbeatTimer = null;
    }

    const owner = activeLeaseOwner;
    if (!owner || !sessionId) return;

    try {
        await sessionApiRequest(
            "/api/session/lease/release",
            sessionId,
            { owner },
            15000
        );
        console.log("[SPIDER-MD] WhatsApp session runtime lease released.");
    } catch (error) {
        console.warn("[SPIDER-MD] Runtime lease release was not confirmed; it will expire automatically:", error?.message || error);
    } finally {
        activeLeaseOwner = null;
    }
}

// SPIDER-API can return both BufferJSON base64 strings and legacy JSONB
// Buffer objects whose data is a numeric byte array. Normalize both forms
// recursively into real Buffers before handing Signal records to Baileys.
export function deserializeStoredKey(value) {
    function revive(item) {
        if (Array.isArray(item)) {
            return item.map(revive);
        }
        if (!item || typeof item !== "object") {
            return item;
        }

        if (
            item.type === "Buffer" &&
            (Array.isArray(item.data) || typeof item.data === "string")
        ) {
            return typeof item.data === "string"
                ? Buffer.from(item.data, "base64")
                : Buffer.from(item.data);
        }

        // Some JSONB/JSON serializers turn a Buffer into an object with
        // contiguous numeric keys ("0", "1", ...) instead of BufferJSON.
        // Only accept byte-sized values and a key-like minimum length so
        // ordinary small numeric-property objects are left untouched.
        const numericKeys = Object.keys(item);
        if (
            numericKeys.length >= 16 &&
            numericKeys.every((key, index) => key === String(index)) &&
            numericKeys.every(key =>
                Number.isInteger(item[key]) && item[key] >= 0 && item[key] <= 255
            )
        ) {
            return Buffer.from(numericKeys.map(key => item[key]));
        }

        const result = {};
        for (const [key, nested] of Object.entries(item)) {
            result[key] = revive(nested);
        }
        return result;
    }

    return revive(value);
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
                const cloned = deserializeStoredKey(value);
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

    // Baileys adds its transaction layer around this store internally.
    // Keep the raw store as the only cache: it is updated only after the
    // central API confirms the durable database write. An additional
    // makeCacheableSignalKeyStore layer caches mutations before persistence
    // and can retain uncommitted Signal keys after a failed remote write.
    const state = {
        creds,
        keys: rawKeys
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
