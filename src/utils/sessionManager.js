import fs from "node:fs/promises";
import path from "node:path";
import {
    randomBytes,
    createCipheriv,
    createDecipheriv,
    createHash,
    hkdfSync
} from "node:crypto";
import {
    gzipSync,
    gunzipSync
} from "node:zlib";

const GITHUB_API = "https://api.github.com";
const SESSION_PREFIX = "Blix-xer:";
const SESSION_ID_PATTERN = /^Blix-xer:[A-Za-z0-9]{10}$/;

const MAX_SESSION_BYTES = 10 * 1024 * 1024;
const MAX_COMPRESSED_BYTES = 8 * 1024 * 1024;
const CHUNK_SIZE = 400 * 1024;
const MAX_CHUNKS = 100;

async function getGithubToken() {
    if (process.env.GITHUB_TOKEN?.trim()) {
        return process.env.GITHUB_TOKEN.trim();
    }

    try {
        const secretsPath = path.join(
            process.cwd(),
            "data",
            "secrets.json"
        );

        const secrets = JSON.parse(
            await fs.readFile(secretsPath, "utf8")
        );

        if (
            typeof secrets.githubToken === "string" &&
            secrets.githubToken.trim()
        ) {
            return secrets.githubToken.trim();
        }
    } catch {}

    throw new Error(
        "GitHub token not found. Set GITHUB_TOKEN or save githubToken in data/secrets.json."
    );
}

async function githubRequest(url, options = {}) {
    const token = await getGithubToken();

    const response = await fetch(url, {
        ...options,
        headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${token}`,
            "X-GitHub-Api-Version": "2022-11-28",
            ...(options.headers || {})
        }
    });

    if (!response.ok) {
        const detail = await response.text().catch(() => "");

        throw new Error(
            `GitHub API error (${response.status}): ${detail.slice(0, 500)}`
        );
    }

    return response;
}

function deriveKey(sessionId, token) {
    return Buffer.from(
        hkdfSync(
            "sha256",
            Buffer.from(sessionId, "utf8"),
            Buffer.from(token, "utf8"),
            Buffer.from(
                "SPIDER-MD encrypted WhatsApp session v2",
                "utf8"
            ),
            32
        )
    );
}

function makeSessionId() {
    const alphabet =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

    const bytes = randomBytes(10);
    let id = "";

    for (const byte of bytes) {
        id += alphabet[byte % alphabet.length];
    }

    return SESSION_PREFIX + id;
}

async function collectFiles(root, current = root, output = []) {
    const entries = await fs.readdir(current, {
        withFileTypes: true
    });

    for (const entry of entries) {
        const fullPath = path.join(current, entry.name);

        if (entry.isSymbolicLink()) continue;

        if (entry.isDirectory()) {
            await collectFiles(root, fullPath, output);
        } else if (entry.isFile()) {
            const relativePath = path
                .relative(root, fullPath)
                .split(path.sep)
                .join("/");

            const content = await fs.readFile(fullPath);

            output.push({
                path: relativePath,
                content: content.toString("base64")
            });
        }
    }

    return output;
}

function encryptSession(sessionId, token, files) {
    const plaintext = Buffer.from(
        JSON.stringify({
            version: 2,
            files
        }),
        "utf8"
    );

    const compressed = gzipSync(plaintext, {
        level: 6
    });

    if (compressed.length > MAX_COMPRESSED_BYTES) {
        throw new Error(
            "Compressed session exceeds the 8 MB backup safety limit."
        );
    }

    const iv = randomBytes(12);

    const cipher = createCipheriv(
        "aes-256-gcm",
        deriveKey(sessionId, token),
        iv
    );

    const encrypted = Buffer.concat([
        cipher.update(compressed),
        cipher.final()
    ]);

    const chunkCount = Math.ceil(
        encrypted.length / CHUNK_SIZE
    );

    if (!chunkCount || chunkCount > MAX_CHUNKS) {
        throw new Error(
            "Session backup requires too many Gist chunks."
        );
    }

    const shortId = sessionId.slice(
        SESSION_PREFIX.length
    );

    const baseFilename = `spider-md-session-${shortId}`;

    const chunks = {};

    for (let index = 0; index < chunkCount; index++) {
        const start = index * CHUNK_SIZE;
        const end = Math.min(
            start + CHUNK_SIZE,
            encrypted.length
        );

        const chunk = encrypted.subarray(start, end);

        const filename =
            `${baseFilename}.part-${String(index).padStart(3, "0")}.txt`;

        chunks[filename] = {
            content: chunk.toString("base64")
        };
    }

    const manifest = {
        version: 2,
        sessionId,
        compression: "gzip",
        encryption: "aes-256-gcm",
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        chunkCount,
        encryptedBytes: encrypted.length,
        sha256: createHash("sha256")
            .update(encrypted)
            .digest("hex")
    };

    const manifestFilename =
        `${baseFilename}.manifest.json`;

    return {
        manifestFilename,
        manifest,
        chunks
    };
}

function decryptSession(sessionId, token, manifest, encrypted) {
    if (
        manifest.version !== 2 ||
        manifest.sessionId !== sessionId ||
        manifest.compression !== "gzip" ||
        manifest.encryption !== "aes-256-gcm"
    ) {
        throw new Error(
            "Invalid or incompatible SPIDER-MD backup manifest."
        );
    }

    if (
        !Number.isInteger(manifest.encryptedBytes) ||
        manifest.encryptedBytes !== encrypted.length
    ) {
        throw new Error(
            "Encrypted session backup has an invalid size."
        );
    }

    const digest = createHash("sha256")
        .update(encrypted)
        .digest("hex");

    if (digest !== manifest.sha256) {
        throw new Error(
            "Session backup integrity verification failed."
        );
    }

    const decipher = createDecipheriv(
        "aes-256-gcm",
        deriveKey(sessionId, token),
        Buffer.from(manifest.iv, "base64")
    );

    decipher.setAuthTag(
        Buffer.from(manifest.tag, "base64")
    );

    const compressed = Buffer.concat([
        decipher.update(encrypted),
        decipher.final()
    ]);

    const plaintext = gunzipSync(compressed);

    const payload = JSON.parse(
        plaintext.toString("utf8")
    );

    if (
        payload.version !== 2 ||
        !Array.isArray(payload.files)
    ) {
        throw new Error(
            "Invalid SPIDER-MD session payload."
        );
    }

    return payload.files;
}

export async function createSessionBackup(
    sessionDirectory = "./session"
) {
    const sessionId = makeSessionId();
    const token = await getGithubToken();

    const files = await collectFiles(
        path.resolve(sessionDirectory)
    );

    if (!files.length) {
        throw new Error(
            "No WhatsApp session files were found to back up."
        );
    }

    const totalBytes = files.reduce(
        (sum, file) =>
            sum + Buffer.from(file.content, "base64").length,
        0
    );

    if (totalBytes > MAX_SESSION_BYTES) {
        throw new Error(
            "WhatsApp session is larger than the 10 MB safety limit."
        );
    }

    const backup = encryptSession(
        sessionId,
        token,
        files
    );

    const gistFiles = {
        [backup.manifestFilename]: {
            content: JSON.stringify(backup.manifest, null, 2)
        },
        ...backup.chunks
    };

    const response = await githubRequest(
        `${GITHUB_API}/gists`,
        {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                description:
                    `SPIDER-MD encrypted session backup | ${sessionId}`,
                public: false,
                files: gistFiles
            })
        }
    );

    const gist = await response.json();

    if (!gist.id) {
        throw new Error(
            "GitHub did not return a Gist ID."
        );
    }

    return sessionId;
}

export async function restoreSession(
    sessionId,
    sessionDirectory = "./session"
) {
    if (!SESSION_ID_PATTERN.test(sessionId || "")) {
        throw new Error(
            "Invalid SESSION_ID. Expected format: Blix-xer:xxxxxxxxxx"
        );
    }

    const token = await getGithubToken();

    const shortId = sessionId.slice(
        SESSION_PREFIX.length
    );

    const baseFilename = `spider-md-session-${shortId}`;
    const manifestFilename =
        `${baseFilename}.manifest.json`;

    let gist = null;

    for (let page = 1; page <= 10; page++) {
        const response = await githubRequest(
            `${GITHUB_API}/gists?per_page=100&page=${page}`
        );

        const gists = await response.json();

        gist = gists.find(
            item =>
                item.files &&
                item.files[manifestFilename]
        );

        if (gist || gists.length < 100) break;
    }

    if (!gist) {
        throw new Error(
            "No Gist was found for this SESSION_ID."
        );
    }

    const detailResponse = await githubRequest(
        `${GITHUB_API}/gists/${gist.id}`
    );

    const detail = await detailResponse.json();

    const manifestUrl =
        detail.files?.[manifestFilename]?.raw_url;

    if (!manifestUrl) {
        throw new Error(
            "The session backup manifest is missing."
        );
    }

    const manifestResponse = await githubRequest(
        manifestUrl
    );

    const manifest = await manifestResponse.json();

    if (
        manifest.version !== 2 ||
        manifest.sessionId !== sessionId ||
        !Number.isInteger(manifest.chunkCount) ||
        manifest.chunkCount < 1 ||
        manifest.chunkCount > MAX_CHUNKS
    ) {
        throw new Error(
            "Invalid SPIDER-MD session backup manifest."
        );
    }

    const encryptedChunks = [];

    for (
        let index = 0;
        index < manifest.chunkCount;
        index++
    ) {
        const filename =
            `${baseFilename}.part-${String(index).padStart(3, "0")}.txt`;

        const rawUrl = detail.files?.[filename]?.raw_url;

        if (!rawUrl) {
            throw new Error(
                `Session backup chunk is missing: ${filename}`
            );
        }

        const chunkResponse = await githubRequest(rawUrl);
        const chunkText = await chunkResponse.text();

        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(chunkText)) {
            throw new Error(
                `Invalid Base64 data in backup chunk ${index + 1}.`
            );
        }

        encryptedChunks.push(
            Buffer.from(chunkText, "base64")
        );
    }

    const encrypted = Buffer.concat(encryptedChunks);

    const files = decryptSession(
        sessionId,
        token,
        manifest,
        encrypted
    );

    const target = path.resolve(sessionDirectory);

    await fs.mkdir(target, {
        recursive: true
    });

    const existing = await fs.readdir(target);

    if (existing.length) {
        throw new Error(
            "The local session folder is not empty. Move or back it up before restoring SESSION_ID."
        );
    }

    const validatedFiles = [];

    for (const file of files) {
        if (
            !file ||
            typeof file.path !== "string" ||
            typeof file.content !== "string" ||
            !file.path ||
            file.path.includes("\\") ||
            path.isAbsolute(file.path) ||
            !/^[A-Za-z0-9+/]*={0,2}$/.test(file.content)
        ) {
            throw new Error(
                "The session backup contains an invalid file entry."
            );
        }

        const destination = path.resolve(
            target,
            file.path
        );

        if (
            destination === target ||
            !destination.startsWith(target + path.sep)
        ) {
            throw new Error(
                "Unsafe file path found in the session backup."
            );
        }

        validatedFiles.push({
            destination,
            content: Buffer.from(file.content, "base64")
        });
    }

    for (const file of validatedFiles) {
        await fs.mkdir(
            path.dirname(file.destination),
            { recursive: true }
        );

        await fs.writeFile(
            file.destination,
            file.content,
            { mode: 0o600 }
        );
    }

    return files.length;
}