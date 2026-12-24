import {
    BufferJSON,
    makeCacheableSignalKeyStore,
    proto
} from "@whiskeysockets/baileys";
import pino from "pino";

import fsSync from "node:fs";
import path from "node:path";
import {
    randomBytes,
    createCipheriv,
    createDecipheriv
} from "node:crypto";

/*
 * Restore the Blix-xer pairing-service session directly from Supabase.
 * This uses the same AES-256-GCM format and AAD contexts as the pairing
 * service; no GitHub token or QR pairing is needed.
 */
const supabaseSessionLogger = pino({ level: "silent" });

function getSupabaseSessionConfig() {
    const url = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
    let savedSecrets = {};
    for (const secretsPath of [
        "/etc/secrets/secrets.json",
        path.join(process.cwd(), "data", "secrets.json")
    ]) {
        try {
            savedSecrets = JSON.parse(
                fsSync.readFileSync(secretsPath, "utf8")
            );
            break;
        } catch {}
    }
    const key = String(savedSecrets.supabaseSecretKey || "").trim();
    const encryptionKey = (
        process.env.SESSION_ENCRYPTION_KEY || ""
    ).trim();

    if (!url || !key) {
        throw new Error(
            "Supabase session restore requires SUPABASE_URL and supabaseSecretKey in the private data/secrets.json file."
        );
    }

    if (!/^[a-fA-F0-9]{64}$/.test(encryptionKey)) {
        throw new Error(
            "SESSION_ENCRYPTION_KEY must be 64 hexadecimal characters."
        );
    }

    return {
        url,
        key,
        encryptionKey: Buffer.from(encryptionKey, "hex")
    };
}

async function supabaseSessionRequest(resource, config, options = {}) {
    const headers = {
        apikey: config.key,
        Authorization: "Bearer " + config.key,
        Accept: "application/json",
        ...(options.headers || {})
    };

    if (options.body !== undefined) {
        headers["Content-Type"] = "application/json";
    }

    const response = await fetch(
        config.url + "/rest/v1/" + resource,
        {
            method: options.method || "GET",
            headers,
            body: options.body === undefined
                ? undefined
                : JSON.stringify(options.body)
        }
    );

    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
            "Supabase session request failed (" +
            response.status +
            "): " +
            detail.slice(0, 240)
        );
    }

    if (response.status === 204) return null;

    const body = await response.text();
    return body ? JSON.parse(body) : null;
}

function decryptSupabaseSessionValue(payload, context, config) {
    const parts = String(payload || "").split(".");

    if (parts.length !== 4 || parts[0] !== "v1") {
        throw new Error("Unsupported Supabase session encryption format.");
    }

    const decipher = createDecipheriv(
        "aes-256-gcm",
        config.encryptionKey,
        Buffer.from(parts[1], "base64")
    );

    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(Buffer.from(parts[2], "base64"));

    return Buffer.concat([
        decipher.update(Buffer.from(parts[3], "base64")),
        decipher.final()
    ]).toString("utf8");
}

function encryptSupabaseSessionValue(plainText, context, config) {
    const iv = randomBytes(12);
    const cipher = createCipheriv(
        "aes-256-gcm",
        config.encryptionKey,
        iv
    );

    cipher.setAAD(Buffer.from(context, "utf8"));

    const encrypted = Buffer.concat([
        cipher.update(plainText, "utf8"),
        cipher.final()
    ]);

    return [
        "v1",
        iv.toString("base64"),
        cipher.getAuthTag().toString("base64"),
        encrypted.toString("base64")
    ].join(".");
}

function cloneSupabaseAuthValue(value) {
    return JSON.parse(
        JSON.stringify(value, BufferJSON.replacer),
        BufferJSON.reviver
    );
}

export async function restoreSupabaseSession(sessionId) {
    if (!/^Blix-xer:[A-Za-z0-9]{10}$/.test(sessionId || "")) {
        throw new Error("Invalid Blix-xer SESSION_ID format.");
    }

    const config = getSupabaseSessionConfig();
    const sessionQuery = new URLSearchParams({
        select: "id,session_code,status,session_id_delivered,encrypted_creds",
        session_code: "eq." + sessionId,
        status: "eq.connected",
        session_id_delivered: "eq.true",
        limit: "2"
    });

    const sessions = await supabaseSessionRequest(
        "whatsapp_sessions?" + sessionQuery.toString(),
        config
    );

    if (!Array.isArray(sessions) || sessions.length !== 1) {
        throw new Error(
            "No unique connected Supabase session matches SESSION_ID."
        );
    }

    const session = sessions[0];

    if (
        session.session_code !== sessionId ||
        !session.encrypted_creds
    ) {
        throw new Error(
            "The saved Supabase session is incomplete or does not match SESSION_ID."
        );
    }

    const creds = JSON.parse(
        decryptSupabaseSessionValue(
            session.encrypted_creds,
            session.id + ":creds",
            config
        ),
        BufferJSON.reviver
    );

    const keyStore = new Map();
    let offset = 0;
    const pageSize = 1000;

    while (true) {
        const keyQuery = new URLSearchParams({
            select: "key_type,key_id,encrypted_value",
            session_id: "eq." + session.id,
            order: "key_type.asc,key_id.asc",
            limit: String(pageSize),
            offset: String(offset)
        });

        const rows = await supabaseSessionRequest(
            "whatsapp_session_keys?" + keyQuery.toString(),
            config
        );

        if (!Array.isArray(rows)) {
            throw new Error("Supabase returned an invalid session-key list.");
        }

        for (const row of rows) {
            const context =
                session.id + ":key:" + row.key_type + ":" + row.key_id;

            const value = JSON.parse(
                decryptSupabaseSessionValue(
                    row.encrypted_value,
                    context,
                    config
                ),
                BufferJSON.reviver
            );

            keyStore.set(
                row.key_type + ":" + row.key_id,
                value
            );
        }

        if (rows.length < pageSize) break;
        offset += rows.length;
    }

    const rawKeys = {
        store: keyStore,

        async get(type, ids) {
            const result = {};

            for (const id of ids) {
                const value = keyStore.get(type + ":" + id);

                if (value === undefined) continue;

                const cloned = cloneSupabaseAuthValue(value);

                result[id] = type === "app-state-sync-key"
                    ? proto.Message.AppStateSyncKeyData.fromObject(cloned)
                    : cloned;
            }

            return result;
        },

        async set(data) {
            const upserts = [];

            for (const [type, entries] of Object.entries(data)) {
                for (const [keyId, value] of Object.entries(entries)) {
                    const mapKey = type + ":" + keyId;

                    if (value === null) {
                        keyStore.delete(mapKey);

                        const deleteQuery = new URLSearchParams({
                            session_id: "eq." + session.id,
                            key_type: "eq." + type,
                            key_id: "eq." + keyId
                        });

                        await supabaseSessionRequest(
                            "whatsapp_session_keys?" + deleteQuery.toString(),
                            config,
                            { method: "DELETE" }
                        );

                        continue;
                    }

                    keyStore.set(
                        mapKey,
                        cloneSupabaseAuthValue(value)
                    );

                    const context =
                        session.id + ":key:" + type + ":" + keyId;

                    upserts.push({
                        session_id: session.id,
                        key_type: type,
                        key_id: keyId,
                        encrypted_value: encryptSupabaseSessionValue(
                            JSON.stringify(value, BufferJSON.replacer),
                            context,
                            config
                        ),
                        updated_at: new Date().toISOString()
                    });
                }
            }

            if (upserts.length) {
                const upsertQuery = new URLSearchParams({
                    on_conflict: "session_id,key_type,key_id"
                });

                await supabaseSessionRequest(
                    "whatsapp_session_keys?" + upsertQuery.toString(),
                    config,
                    {
                        method: "POST",
                        body: upserts,
                        headers: {
                            Prefer: "resolution=merge-duplicates,return=minimal"
                        }
                    }
                );
            }
        }
    };

    const state = {
        creds,
        keys: makeCacheableSignalKeyStore(
            rawKeys,
            supabaseSessionLogger
        )
    };

    async function saveCreds() {
        const encryptedCreds = encryptSupabaseSessionValue(
            JSON.stringify(creds, BufferJSON.replacer),
            session.id + ":creds",
            config
        );

        const updateQuery = new URLSearchParams({
            id: "eq." + session.id
        });

        await supabaseSessionRequest(
            "whatsapp_sessions?" + updateQuery.toString(),
            config,
            {
                method: "PATCH",
                body: {
                    encrypted_creds: encryptedCreds,
                    updated_at: new Date().toISOString()
                },
                headers: {
                    Prefer: "return=minimal"
                }
            }
        );
    }

    console.log(
        "[SPIDER-MD] Supabase session restored. Authentication keys loaded:",
        keyStore.size
    );

    return { state, saveCreds };
}
