import fs from "node:fs/promises";
import path from "node:path";

let database = null;
let databaseStatus = Object.freeze({
    enabled: false,
    type: "json-fallback",
    location: null,
    reason: "Database has not been initialized."
});

function resolveSQLiteLocation(value) {
    const configured = String(value || "./data/database.db").trim();

    if (/^(postgres|postgresql|mongodb|mongodb\+srv):\/\//i.test(configured)) {
        return {
            supported: false,
            reason: "This database URL needs its optional network driver; JSON compatibility mode remains active."
        };
    }

    let location = configured;

    if (location.startsWith("sqlite://")) {
        location = decodeURIComponent(location.slice("sqlite://".length));
        if (!location.startsWith("/")) location = `./${location}`;
    } else if (location.startsWith("sqlite:")) {
        location = decodeURIComponent(location.slice("sqlite:".length));
    } else if (location.startsWith("file://")) {
        location = decodeURIComponent(location.slice("file://".length));
    }

    if (!location || location === ":memory:") {
        return { supported: true, location: ":memory:" };
    }

    if (/^[a-z][a-z0-9+.-]*:/i.test(location) && !/^[a-z]:[\\/]/i.test(location)) {
        return {
            supported: false,
            reason: `Unsupported DATABASE_URL scheme: ${location.split(":")[0]}.`
        };
    }

    return {
        supported: true,
        location: path.resolve(process.cwd(), location)
    };
}

export async function initializeDatabase(options = {}) {
    if (database) {
        database.close();
        database = null;
    }

    const configuredUrl = options.url ?? process.env.DATABASE_URL ?? "./data/database.db";
    const resolved = resolveSQLiteLocation(configuredUrl);

    if (!resolved.supported) {
        databaseStatus = Object.freeze({
            enabled: false,
            type: "json-fallback",
            location: null,
            reason: resolved.reason
        });
        (options.logger || console).warn(`[SPIDER-MD] ${resolved.reason}`);
        return databaseStatus;
    }

    try {
        const { DatabaseSync } = await import("node:sqlite");

        if (resolved.location !== ":memory:") {
            await fs.mkdir(path.dirname(resolved.location), { recursive: true });
        }

        database = new DatabaseSync(resolved.location);
        database.exec(`
            PRAGMA busy_timeout = 5000;
            PRAGMA foreign_keys = ON;
            PRAGMA journal_mode = WAL;

            CREATE TABLE IF NOT EXISTS app_documents (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS personal_records (
                jid TEXT NOT NULL,
                name TEXT NOT NULL,
                message TEXT NOT NULL,
                status TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (jid, name)
            );
            CREATE INDEX IF NOT EXISTS personal_records_jid_idx
                ON personal_records (jid);

            CREATE TABLE IF NOT EXISTS scheduled_records (
                id TEXT PRIMARY KEY,
                jid TEXT NOT NULL,
                date TEXT NOT NULL,
                content TEXT NOT NULL,
                status TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS scheduled_records_date_idx
                ON scheduled_records (date);
            CREATE INDEX IF NOT EXISTS scheduled_records_jid_idx
                ON scheduled_records (jid);

            CREATE TABLE IF NOT EXISTS chat_settings (
                jid TEXT NOT NULL,
                name TEXT NOT NULL,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (jid, name)
            );
        `);

        databaseStatus = Object.freeze({
            enabled: true,
            type: "sqlite",
            location: resolved.location,
            reason: null
        });
        (options.logger || console).log(
            `[SPIDER-MD] SQLite database ready: ${resolved.location}`
        );
    } catch (error) {
        database?.close();
        database = null;
        databaseStatus = Object.freeze({
            enabled: false,
            type: "json-fallback",
            location: null,
            reason: error.message
        });
        (options.logger || console).warn(
            `[SPIDER-MD] Database unavailable; existing JSON storage remains active: ${error.message}`
        );
    }

    return databaseStatus;
}

export function getDatabaseStatus() {
    return databaseStatus;
}

export function getDocument(key) {
    if (!database) return null;
    if (typeof key !== "string" || !key.trim()) {
        throw new TypeError("A document key is required.");
    }

    const row = database.prepare(
        "SELECT value FROM app_documents WHERE key = ?"
    ).get(key);

    return row ? JSON.parse(row.value) : null;
}

export function setDocument(key, value) {
    if (!database) return false;
    if (typeof key !== "string" || !key.trim()) {
        throw new TypeError("A document key is required.");
    }

    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
        throw new TypeError("Database documents must be JSON serializable.");
    }

    database.prepare(`
        INSERT INTO app_documents (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
            value = excluded.value,
            updated_at = excluded.updated_at
    `).run(key, serialized, Date.now());

    return true;
}

export function deleteDocument(key) {
    if (!database) return false;
    database.prepare("DELETE FROM app_documents WHERE key = ?").run(key);
    return true;
}

export function closeDatabase() {
    if (database) {
        database.close();
        database = null;
    }
}
