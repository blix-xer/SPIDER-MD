import {
    BufferJSON,
    makeCacheableSignalKeyStore,
    proto
} from "@whiskeysockets/baileys";
import pino from "pino";
import * as cryptoModule from "node:crypto";

const logger = pino({ level: "silent" });
const SESSION_CODE_PATTERN = /^Blix-xer:[a-f0-9]{10}$/;

function getConfiguration() {
    const sessionCode = (process.env.PAIRING_SESSION_ID || "").trim();
    const supabaseUrl = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
    const supabaseKey = (
        process.env.SUPABASE_SECRET_KEY ||
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        ""
    ).trim();
    const encryptionKey = (process.env.SESSION_ENCRYPTION_KEY || "").trim();

    if (!SESSION_CODE_PATTERN.test(sessionCode)) {
        throw new Error(
            "PAIRING_SESSION_ID is invalid. Use the Session ID delivered by the pairing website."
        );
    }
    if (!/^https:\/\//i.test(supabaseUrl)) {
        throw new Error("SUPABASE_URL must be a valid HTTPS URL.");
    }
    if (!supabaseKey) {
        throw new Error(
            "SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY is required for pairing-session authentication."
        );
    }
    if (!/^[a-fA-F0-9]{64}$/.test(encryptionKey)) {
        throw new Error(
            "SESSION_ENCRYPTION_KEY must contain exactly 64 hexadecimal characters."
        );
    }

    return {
        sessionCode,
        supabaseUrl,
        supabaseKey,
        encryptionKey: Buffer.from(encryptionKey, "hex")
    };
}

function makeRestUrl(baseUrl, table, filters = {}) {
    const url = new URL(`${baseUrl}/rest/v1/${table}`);
    for (const [key, value] of Object.entries(filters)) {
        url.searchParams.set(key, value);
    }
    return url;
}

async function supabaseRequest(config, table, {
    method = "GET",
    filters = {},
    body,
    prefer
} = {}) {
    const url = makeRestUrl(config.supabaseUrl, table, filters);
    const headers = {
        apikey: config.supabaseKey,
        Authorization: `Bearer ${config.supabaseKey}`,
        Accept: "application/json"
    };

    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }
    if (prefer) headers.Prefer = prefer;

    const response = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000)
    });

    const text = await response.text();
    let result = null;

    if (text) {
        try {
            result = JSON.parse(text);
        } catch {
            throw new Error("Supabase returned an invalid response.");
        }
    }

    if (!response.ok) {
        const detail = result?.message || result?.hint || `HTTP ${response.status}`;
        throw new Error(`Supabase session request failed: ${detail}`);
    }

    return result;
}

function decryptText(config, payload, additionalData) {
    const parts = String(payload || "").split(".");
    if (parts.length !== 4 || parts[0] !== "v1") {
        throw new Error("Unsupported encrypted WhatsApp session format.");
    }

    const iv = Buffer.from(parts[1], "base64");
    const tag = Buffer.from(parts[2], "base64");
    const encrypted = Buffer.from(parts[3], "base64");

    if (iv.length !== 12 || tag.length !== 16) {
        throw new Error("Encrypted WhatsApp session has invalid parameters.");
    }

    const decipher = cryptoModule.createDecipheriv(
        "aes-256-gcm",
        config.encryptionKey,
        iv
    );
    decipher.setAAD(Buffer.from(additionalData, "utf8"));
    decipher.setAuthTag(tag);

    return Buffer.concat([
        decipher.update(encrypted),
        decipher.final()
    ]).toString("utf8");
}


function serialize(value) {
    return JSON.stringify(value, BufferJSON.replacer);
}

function deserialize(value) {
    return JSON.parse(value, BufferJSON.reviver);
}

async function getPairingSession(config) {
    const sessions = await supabaseRequest(config, "whatsapp_sessions", {
        filters: {
            select: "id,status,session_id_delivered,encrypted_creds",
            session_code: `eq.${config.sessionCode}`,
            limit: "1"
        }
    });

    const session = Array.isArray(sessions) ? sessions[0] : null;
    if (!session) {
        throw new Error(
            "PAIRING_SESSION_ID was not found in the pairing website database."
        );
    }
    if (session.status !== "connected" || session.session_id_delivered !== true) {
        throw new Error(
            "The pairing website has not confirmed delivery of this Session ID yet."
        );
    }
    if (!session.encrypted_creds) {
        throw new Error("The pairing website has no saved WhatsApp credentials for this Session ID.");
    }

    await supabaseRequest(config, "spider_bot_tenants", {
        method: "POST",
        filters: { on_conflict: "id" },
        body: { id: session.id, status: "active" },
        prefer: "resolution=ignore-duplicates,return=minimal"
    });

    const tenantRows = await supabaseRequest(config, "spider_bot_tenants", {
        filters: {
            select: "id,legacy_import_pending",
            id: `eq.${session.id}`,
            limit: "1"
        }
    });

    if (Array.isArray(tenantRows) && tenantRows[0]?.legacy_import_pending === true) {
        const legacyRows = await supabaseRequest(config, "spider_runtime_store", {
            filters: {
                select: "store_key,store_value"
            }
        });

        for (const row of Array.isArray(legacyRows) ? legacyRows : []) {
            await supabaseRequest(config, "spider_bot_settings", {
                method: "POST",
                filters: { on_conflict: "tenant_id,setting_key" },
                body: {
                    tenant_id: session.id,
                    setting_key: "runtime." + row.store_key,
                    setting_value: row.store_value,
                    updated_at: new Date().toISOString()
                },
                prefer: "resolution=merge-duplicates,return=minimal"
            });
        }

        const legacyProcessedRows = await supabaseRequest(
            config,
            "spider_processed_messages",
            {
                filters: {
                    select: "message_key,processed_at",
                    order: "processed_at.desc",
                    limit: "10000"
                }
            }
        );

        const processedBatchSize = 500;
        const processedRows = Array.isArray(legacyProcessedRows)
            ? legacyProcessedRows
            : [];

        for (
            let offset = 0;
            offset < processedRows.length;
            offset += processedBatchSize
        ) {
            const batch = processedRows.slice(
                offset,
                offset + processedBatchSize
            );

            await supabaseRequest(config, "spider_bot_processed_messages", {
                method: "POST",
                body: batch.map(row => ({
                    tenant_id: session.id,
                    message_key: row.message_key,
                    processed_at: row.processed_at
                })),
                prefer: "resolution=ignore-duplicates,return=minimal"
            });
        }

        await supabaseRequest(config, "spider_bot_tenants", {
            method: "PATCH",
            filters: { id: `eq.${session.id}` },
            body: {
                legacy_import_pending: false,
                updated_at: new Date().toISOString()
            },
            prefer: "return=minimal"
        });
    }

    return session;
}

export async function resolvePairingTenantId() {
    const config = getConfiguration();
    const session = await getPairingSession(config);
    return session.id;
}

export async function createPairingAuthState() {
    const config = getConfiguration();
    const session = await getPairingSession(config);

    const sessionId = session.id;
    const creds = deserialize(
        decryptText(config, session.encrypted_creds, `${sessionId}:creds`)
    );

    const keyStore = {
        async get(type, ids) {
            if (!Array.isArray(ids) || ids.length === 0) return {};

            const quotedIds = ids.map(id =>
                `"${String(id).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
            ).join(",");

            const rows = await supabaseRequest(config, "whatsapp_session_keys", {
                filters: {
                    select: "key_id,encrypted_value",
                    session_id: `eq.${sessionId}`,
                    key_type: `eq.${type}`,
                    key_id: `in.(${quotedIds})`
                }
            });

            const result = {};
            for (const row of Array.isArray(rows) ? rows : []) {
                let value = deserialize(
                    decryptText(
                        config,
                        row.encrypted_value,
                        `${sessionId}:key:${type}:${row.key_id}`
                    )
                );

                if (type === "app-state-sync-key") {
                    value = proto.Message.AppStateSyncKeyData.fromObject(value);
                }
                result[row.key_id] = value;
            }
            return result;
        },

        async set(data) {
            for (const [type, entries] of Object.entries(data || {})) {
                for (const [keyId, value] of Object.entries(entries || {})) {
                    const filters = {
                        session_id: `eq.${sessionId}`,
                        key_type: `eq.${type}`,
                        key_id: `eq.${keyId}`
                    };

                    if (value === null) {
                        await supabaseRequest(config, "whatsapp_session_keys", {
                            method: "DELETE",
                            filters
                        });
                        continue;
                    }

                    const encryptedValue = encryptText(
                        config,
                        serialize(value),
                        `${sessionId}:key:${type}:${keyId}`
                    );

                    await supabaseRequest(config, "whatsapp_session_keys", {
                        method: "POST",
                        filters: { on_conflict: "session_id,key_type,key_id" },
                        body: {
                            session_id: sessionId,
                            key_type: type,
                            key_id: keyId,
                            encrypted_value: encryptedValue,
                            updated_at: new Date().toISOString()
                        },
                        prefer: "resolution=merge-duplicates,return=minimal"
                    });
                }
            }
        },

        async clear() {
            await supabaseRequest(config, "whatsapp_session_keys", {
                method: "DELETE",
                filters: { session_id: `eq.${sessionId}` }
            });
        }
    };

    return {
        tenantId: sessionId,
        state: {
            creds,
            keys: makeCacheableSignalKeyStore(keyStore, logger)
        },
        async saveCreds() {
            const encryptedCreds = encryptText(
                config,
                serialize(creds),
                `${sessionId}:creds`
            );

            await supabaseRequest(config, "whatsapp_sessions", {
                method: "PATCH",
                filters: { id: `eq.${sessionId}` },
                body: {
                    encrypted_creds: encryptedCreds,
                    updated_at: new Date().toISOString()
                }
            });
        }
    };
}

function encryptText(config, plainText, additionalData) {
    const iv = cryptoModule.randomBytes(12);
    const cipher = cryptoModule.createCipheriv(
        "aes-256-gcm",
        config.encryptionKey,
        iv
    );
    cipher.setAAD(Buffer.from(additionalData, "utf8"));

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
