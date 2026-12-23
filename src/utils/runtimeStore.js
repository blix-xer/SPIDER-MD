import fs from "node:fs/promises";
import path from "node:path";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let runtimeTenantId = null;

export function setRuntimeTenantId(tenantId) {
    if (typeof tenantId !== "string" || !UUID_PATTERN.test(tenantId)) {
        throw new TypeError("A valid verified SPIDER-MD tenant ID is required.");
    }

    runtimeTenantId = tenantId;
}

export function getRuntimeTenantId() {
    if (!runtimeTenantId) {
        throw new Error("SPIDER-MD tenant context has not been initialized.");
    }

    return runtimeTenantId;
}

function getSupabaseConfig() {
    const url = (process.env.SUPABASE_URL || "").trim().replace(/\\/+$/, "");
    const key = (
        process.env.SUPABASE_SECRET_KEY ||
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        ""
    ).trim();

    if (!url && !key) return null;

    if (!/^https:\/\//i.test(url) || !key) {
        throw new Error(
            "Supabase runtime storage requires both SUPABASE_URL and a server-side SUPABASE_SECRET_KEY."
        );
    }

    return { url, key };
}

function makeHeaders(config, body, prefer) {
    const headers = {
        apikey: config.key,
        Authorization: "Bearer " + config.key,
        Accept: "application/json"
    };

    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }

    if (prefer) headers.Prefer = prefer;
    return headers;
}

export async function runtimeTableRequest(table, {
    method = "GET",
    filters = {},
    body,
    prefer
} = {}) {
    const config = getSupabaseConfig();

    if (!config) {
        throw new Error("Supabase runtime storage is not configured.");
    }

    if (!/^[a-z_]+$/.test(table)) {
        throw new TypeError("Invalid Supabase runtime table name.");
    }

    const url = new URL(config.url + "/rest/v1/" + table);

    for (const [key, value] of Object.entries(filters)) {
        url.searchParams.set(key, String(value));
    }

    const response = await fetch(url, {
        method,
        headers: makeHeaders(config, body, prefer),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000)
    });

    const responseText = await response.text();
    let result = null;

    if (responseText) {
        try {
            result = JSON.parse(responseText);
        } catch {
            throw new Error("Supabase runtime storage returned invalid JSON.");
        }
    }

    if (!response.ok) {
        const detail = result?.message || result?.hint || "HTTP " + response.status;
        throw new Error("Supabase runtime storage request failed: " + detail);
    }

    return result;
}

export function hasSupabaseRuntimeStorage() {
    return Boolean(getSupabaseConfig());
}

async function readLocalJson(filePath, fallback, reviver) {
    try {
        const raw = await fs.readFile(filePath, "utf8");
        return { found: true, value: JSON.parse(raw, reviver) };
    } catch (error) {
        if (error.code === "ENOENT") return { found: false, value: fallback };
        throw error;
    }
}

async function writeLocalJson(filePath, value) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });

    const temporaryFile = filePath + "." + process.pid + "." + Date.now() + ".tmp";

    try {
        await fs.writeFile(temporaryFile, JSON.stringify(value, null, 2), "utf8");
        await fs.rename(temporaryFile, filePath);
    } catch (error) {
        await fs.unlink(temporaryFile).catch(() => {});
        throw error;
    }
}

function reviveJson(value, reviver) {
    if (!reviver) return value;
    return JSON.parse(JSON.stringify(value), reviver);
}

function runtimeSettingKey(storeKey) {
    if (typeof storeKey !== "string" || !/^[a-zA-Z0-9_-]{1,120}$/.test(storeKey)) {
        throw new TypeError("Invalid SPIDER-MD runtime setting key.");
    }

    return "runtime." + storeKey;
}

export async function readRuntimeJson(storeKey, filePath, fallback = {}, reviver) {
    const config = getSupabaseConfig();

    if (config) {
        const tenantId = getRuntimeTenantId();
        const rows = await runtimeTableRequest("spider_bot_settings", {
            filters: {
                select: "setting_value",
                tenant_id: "eq." + tenantId,
                setting_key: "eq." + runtimeSettingKey(storeKey),
                limit: "1"
            }
        });

        if (Array.isArray(rows) && rows.length > 0) {
            return reviveJson(rows[0].setting_value, reviver);
        }
    }

    const local = await readLocalJson(filePath, fallback, reviver);

    if (config && local.found) {
        await writeRuntimeJson(storeKey, filePath, local.value);
    }

    return local.value;
}

export async function writeRuntimeJson(storeKey, filePath, value) {
    const config = getSupabaseConfig();

    if (config) {
        const tenantId = getRuntimeTenantId();
        await runtimeTableRequest("spider_bot_settings", {
            method: "POST",
            filters: { on_conflict: "tenant_id,setting_key" },
            body: {
                tenant_id: tenantId,
                setting_key: runtimeSettingKey(storeKey),
                setting_value: value,
                updated_at: new Date().toISOString()
            },
            prefer: "resolution=merge-duplicates,return=minimal"
        });
        return;
    }

    await writeLocalJson(filePath, value);
}

export async function deleteRuntimeJson(storeKey, filePath) {
    const config = getSupabaseConfig();

    if (config) {
        const tenantId = getRuntimeTenantId();
        await runtimeTableRequest("spider_bot_settings", {
            method: "DELETE",
            filters: {
                tenant_id: "eq." + tenantId,
                setting_key: "eq." + runtimeSettingKey(storeKey)
            }
        });

        await fs.unlink(filePath).catch(error => {
            if (error.code !== "ENOENT") throw error;
        });
        return;
    }

    await fs.unlink(filePath).catch(error => {
        if (error.code !== "ENOENT") throw error;
    });
}
