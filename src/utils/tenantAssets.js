import {
    getRuntimeTenantId,
    runtimeTableRequest
} from "./runtimeStore.js";

const BUCKET = "spider-user-assets-private";
const MAX_ASSET_SIZE = 25 * 1024 * 1024;

const MIME_EXTENSIONS = Object.freeze({
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "video/mp4": "mp4",
    "audio/mpeg": "mp3",
    "audio/ogg": "ogg",
    "audio/mp4": "m4a"
});

function getStorageConfig() {
    const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
    const key = (
        process.env.SUPABASE_SECRET_KEY ||
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        ""
    ).trim();

    if (!/^https:\/\//i.test(url) || !key) {
        throw new Error("Tenant asset storage requires server-side Supabase credentials.");
    }

    return { url, key };
}

function encodeObjectPath(objectPath) {
    return objectPath.split("/").map(encodeURIComponent).join("/");
}

function storageHeaders(config, mimeType) {
    return {
        apikey: config.key,
        Authorization: "Bearer " + config.key,
        ...(mimeType ? { "Content-Type": mimeType } : {})
    };
}

async function getAssetRow(assetKey) {
    const tenantId = getRuntimeTenantId();
    const rows = await runtimeTableRequest("spider_bot_assets", {
        filters: {
            select: "asset_key,object_path,mime_type,file_size_bytes",
            tenant_id: "eq." + tenantId,
            asset_key: "eq." + assetKey,
            limit: "1"
        }
    });

    return Array.isArray(rows) ? rows[0] || null : null;
}

async function removeStorageObject(config, objectPath) {
    const response = await fetch(
        config.url + "/storage/v1/object/" + BUCKET,
        {
            method: "DELETE",
            headers: {
                ...storageHeaders(config, "application/json")
            },
            body: JSON.stringify({
                prefixes: [objectPath]
            }),
            signal: AbortSignal.timeout(20000)
        }
    );

    if (!response.ok && response.status !== 404) {
        const detail = await response.text().catch(() => "");
        throw new Error(
            "Tenant asset deletion failed: " +
            (detail.slice(0, 300) || "HTTP " + response.status)
        );
    }
}

export async function uploadTenantAsset(assetKey, inputBuffer, inputMimeType) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(assetKey)) {
        throw new TypeError("Invalid tenant asset key.");
    }

    const buffer = Buffer.isBuffer(inputBuffer)
        ? inputBuffer
        : Buffer.from(inputBuffer || []);

    if (!buffer.length || buffer.length > MAX_ASSET_SIZE) {
        throw new Error("Tenant asset must be between 1 byte and 25 MB.");
    }

    let mimeType = String(inputMimeType || "").toLowerCase().split(";")[0].trim();
    if (mimeType === "image/jpg") mimeType = "image/jpeg";

    const extension = MIME_EXTENSIONS[mimeType];
    if (!extension) {
        throw new Error("Unsupported tenant asset type.");
    }

    const config = getStorageConfig();
    const tenantId = getRuntimeTenantId();
    const oldAsset = await getAssetRow(assetKey);
    const objectPath = tenantId + "/" + assetKey + "." + extension;
    const encodedPath = encodeObjectPath(objectPath);

    const response = await fetch(
        config.url + "/storage/v1/object/" + BUCKET + "/" + encodedPath,
        {
            method: "POST",
            headers: {
                ...storageHeaders(config, mimeType),
                "x-upsert": "true"
            },
            body: buffer,
            signal: AbortSignal.timeout(30000)
        }
    );

    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
            "Tenant asset upload failed: " +
            (detail.slice(0, 300) || "HTTP " + response.status)
        );
    }

    try {
        await runtimeTableRequest("spider_bot_assets", {
            method: "POST",
            filters: { on_conflict: "tenant_id,asset_key" },
            body: {
                tenant_id: tenantId,
                asset_key: assetKey,
                object_path: objectPath,
                mime_type: mimeType,
                file_size_bytes: buffer.length
            },
            prefer: "resolution=merge-duplicates,return=minimal"
        });
    } catch (error) {
        if (!oldAsset || oldAsset.object_path !== objectPath) {
            await removeStorageObject(config, objectPath).catch(() => {});
        }
        throw error;
    }

    if (oldAsset?.object_path && oldAsset.object_path !== objectPath) {
        await removeStorageObject(config, oldAsset.object_path);
    }

    return {
        assetKey,
        objectPath,
        mimeType,
        fileSizeBytes: buffer.length
    };
}

export async function downloadTenantAsset(assetKey) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(assetKey)) {
        throw new TypeError("Invalid tenant asset key.");
    }

    const asset = await getAssetRow(assetKey);
    if (!asset) return null;

    const config = getStorageConfig();
    const response = await fetch(
        config.url + "/storage/v1/object/authenticated/" +
        BUCKET + "/" + encodeObjectPath(asset.object_path),
        {
            headers: storageHeaders(config),
            signal: AbortSignal.timeout(20000)
        }
    );

    if (response.status === 404) return null;

    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
            "Tenant asset download failed: " +
            (detail.slice(0, 300) || "HTTP " + response.status)
        );
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > MAX_ASSET_SIZE) {
        throw new Error("Stored tenant asset has an invalid size.");
    }

    return {
        buffer,
        mimeType: asset.mime_type,
        fileSizeBytes: buffer.length
    };
}

export async function deleteTenantAsset(assetKey) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(assetKey)) {
        throw new TypeError("Invalid tenant asset key.");
    }

    const asset = await getAssetRow(assetKey);
    if (!asset) return false;

    const config = getStorageConfig();
    await removeStorageObject(config, asset.object_path);

    const tenantId = getRuntimeTenantId();
    await runtimeTableRequest("spider_bot_assets", {
        method: "DELETE",
        filters: {
            tenant_id: "eq." + tenantId,
            asset_key: "eq." + assetKey
        }
    });

    return true;
}
