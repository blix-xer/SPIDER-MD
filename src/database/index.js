import fs from "node:fs/promises";
import path from "node:path";

let database = null;
let databaseStatus = Object.freeze({
    enabled: false,
    type: "json-fallback",
    location: null,
    reason: "Database has not been initialized."
});

function parseDatabaseUrl(value) {
    const configured = String(value || "./data/database.db").trim();
    if (/^postgres(?:ql)?:\/\//i.test(configured)) {
        return { type: "postgres", url: configured };
    }
    if (/^mongodb(?:\+srv)?:\/\//i.test(configured)) {
        return { type: "mongodb", url: configured };
    }

    if (configured === ":memory:") return { type: "sqlite", location: ":memory:" };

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
        return { type: "sqlite", location: ":memory:" };
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(location) && !/^[a-z]:[\\/]/i.test(location)) {
        throw new Error(`Unsupported DATABASE_URL scheme: ${location.split(":")[0]}.`);
    }
    return { type: "sqlite", location: path.resolve(process.cwd(), location) };
}

async function initializeSQLite(location) {
    const { DatabaseSync } = await import("node:sqlite");
    if (location !== ":memory:") {
        await fs.mkdir(path.dirname(location), { recursive: true });
    }
    const db = new DatabaseSync(location);
    db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA foreign_keys = ON;
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS app_documents (
            key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS personal_records (
            jid TEXT NOT NULL, name TEXT NOT NULL, message TEXT NOT NULL,
            status TEXT NOT NULL, updated_at INTEGER NOT NULL,
            PRIMARY KEY (jid, name)
        );
        CREATE INDEX IF NOT EXISTS personal_records_jid_idx ON personal_records (jid);
        CREATE TABLE IF NOT EXISTS scheduled_records (
            id TEXT PRIMARY KEY, jid TEXT NOT NULL, date TEXT NOT NULL,
            content TEXT NOT NULL, status TEXT NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS scheduled_records_date_idx ON scheduled_records (date);
        CREATE INDEX IF NOT EXISTS scheduled_records_jid_idx ON scheduled_records (jid);
        CREATE TABLE IF NOT EXISTS chat_settings (
            jid TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL,
            updated_at INTEGER NOT NULL, PRIMARY KEY (jid, name)
        );
    `);
    return { type: "sqlite", db, location };
}

async function initializePostgres(url) {
    const { Pool } = await import("pg");
    const pool = new Pool({
        connectionString: url,
        ssl: { rejectUnauthorized: false },
        max: 5,
        idleTimeoutMillis: 30000
    });
    try {
        await pool.query("SELECT 1");
        await pool.query(`
        CREATE TABLE IF NOT EXISTS app_documents (
            key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at BIGINT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS personal_records (
            jid TEXT NOT NULL, name TEXT NOT NULL, message TEXT NOT NULL,
            status TEXT NOT NULL, updated_at BIGINT NOT NULL,
            PRIMARY KEY (jid, name)
        );
        CREATE INDEX IF NOT EXISTS personal_records_jid_idx ON personal_records (jid);
        CREATE TABLE IF NOT EXISTS scheduled_records (
            id TEXT PRIMARY KEY, jid TEXT NOT NULL, date TEXT NOT NULL,
            content TEXT NOT NULL, status TEXT NOT NULL, updated_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS scheduled_records_date_idx ON scheduled_records (date);
        CREATE INDEX IF NOT EXISTS scheduled_records_jid_idx ON scheduled_records (jid);
        CREATE TABLE IF NOT EXISTS chat_settings (
            jid TEXT NOT NULL, name TEXT NOT NULL, value JSONB NOT NULL,
            updated_at BIGINT NOT NULL, PRIMARY KEY (jid, name)
        );
        `);
        return { type: "postgres", pool, location: "PostgreSQL" };
    } catch (error) {
        await pool.end().catch(() => {});
        throw error;
    }
}

async function initializeMongo(url) {
    const { MongoClient } = await import("mongodb");
    const client = new MongoClient(url, {
        maxPoolSize: 5,
        serverSelectionTimeoutMS: 10000
    });
    try {
        await client.connect();
        const db = client.db();
        await Promise.all([
        db.collection("app_documents").createIndex({ key: 1 }, { unique: true }),
        db.collection("personal_records").createIndex({ jid: 1, name: 1 }, { unique: true }),
        db.collection("scheduled_records").createIndex({ id: 1 }, { unique: true }),
        db.collection("scheduled_records").createIndex({ jid: 1, date: 1 }),
        db.collection("chat_settings").createIndex({ jid: 1, name: 1 }, { unique: true })
        ]);
        return { type: "mongodb", client, db, location: db.databaseName };
    } catch (error) {
        await client.close().catch(() => {});
        throw error;
    }
}

export async function initializeDatabase(options = {}) {
    await closeDatabase();
    const configuredUrl = options.url ?? process.env.DATABASE_URL ?? "./data/database.db";
    const logger = options.logger || console;

    try {
        const parsed = parseDatabaseUrl(configuredUrl);
        if (parsed.type === "sqlite") database = await initializeSQLite(parsed.location);
        else if (parsed.type === "postgres") database = await initializePostgres(parsed.url);
        else database = await initializeMongo(parsed.url);

        databaseStatus = Object.freeze({
            enabled: true,
            type: database.type,
            location: database.location,
            reason: null
        });
        logger.log(`[SPIDER-MD] ${database.type} database ready: ${database.location}`);
    } catch (error) {
        await closeDatabase().catch(() => {});
        databaseStatus = Object.freeze({
            enabled: false,
            type: "json-fallback",
            location: null,
            reason: error.message
        });
        logger.warn(`[SPIDER-MD] Database unavailable; existing JSON storage remains active: ${error.message}`);
    }
    return databaseStatus;
}

export function getDatabaseStatus() {
    return databaseStatus;
}

export async function getDocument(key) {
    if (!database) return null;
    if (typeof key !== "string" || !key.trim()) throw new TypeError("A document key is required.");

    if (database.type === "sqlite") {
        const row = database.db.prepare("SELECT value FROM app_documents WHERE key = ?").get(key);
        return row ? JSON.parse(row.value) : null;
    }
    if (database.type === "postgres") {
        const result = await database.pool.query("SELECT value FROM app_documents WHERE key = $1", [key]);
        return result.rows[0]?.value ?? null;
    }
    const row = await database.db.collection("app_documents").findOne({ key });
    return row?.value ?? null;
}

export async function setDocument(key, value) {
    if (!database) return false;
    if (typeof key !== "string" || !key.trim()) throw new TypeError("A document key is required.");
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError("Database documents must be JSON serializable.");
    const now = Date.now();

    if (database.type === "sqlite") {
        database.db.prepare(`
            INSERT INTO app_documents (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        `).run(key, serialized, now);
    } else if (database.type === "postgres") {
        await database.pool.query(`
            INSERT INTO app_documents (key, value, updated_at) VALUES ($1, $2::jsonb, $3)
            ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
        `, [key, serialized, now]);
    } else {
        await database.db.collection("app_documents").updateOne(
            { key },
            { $set: { value: JSON.parse(serialized), updatedAt: now } },
            { upsert: true }
        );
    }
    return true;
}

export async function deleteDocument(key) {
    if (!database) return false;
    if (database.type === "sqlite") database.db.prepare("DELETE FROM app_documents WHERE key = ?").run(key);
    else if (database.type === "postgres") await database.pool.query("DELETE FROM app_documents WHERE key = $1", [key]);
    else await database.db.collection("app_documents").deleteOne({ key });
    return true;
}

export async function getPersonalRecord(jid, name) {
    if (!database) return null;
    if (database.type === "sqlite") return database.db.prepare(
        "SELECT jid, name, message, status, updated_at AS updatedAt FROM personal_records WHERE jid = ? AND name = ?"
    ).get(jid, name) || null;
    if (database.type === "postgres") {
        const result = await database.pool.query(
            "SELECT jid, name, message, status, updated_at AS \"updatedAt\" FROM personal_records WHERE jid = $1 AND name = $2",
            [jid, name]
        );
        return result.rows[0] || null;
    }
    const row = await database.db.collection("personal_records").findOne({ jid, name }, { projection: { _id: 0 } });
    return row || null;
}

export async function setPersonalRecord(record) {
    if (!database) return false;
    const { jid, name, message, status = "active" } = record || {};
    if (![jid, name, message].every(value => typeof value === "string" && value.trim())) {
        throw new TypeError("jid, name, and message are required for a personal record.");
    }
    const now = Date.now();
    if (database.type === "sqlite") database.db.prepare(`
        INSERT INTO personal_records (jid, name, message, status, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(jid, name) DO UPDATE SET message = excluded.message, status = excluded.status, updated_at = excluded.updated_at
    `).run(jid, name, message, status, now);
    else if (database.type === "postgres") await database.pool.query(`
        INSERT INTO personal_records (jid, name, message, status, updated_at) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT(jid, name) DO UPDATE SET message = EXCLUDED.message, status = EXCLUDED.status, updated_at = EXCLUDED.updated_at
    `, [jid, name, message, status, now]);
    else await database.db.collection("personal_records").updateOne(
        { jid, name }, { $set: { jid, name, message, status, updatedAt: now } }, { upsert: true }
    );
    return true;
}

export async function listPersonalRecords(jid) {
    if (!database) return [];
    if (database.type === "sqlite") return database.db.prepare(
        "SELECT jid, name, message, status, updated_at AS updatedAt FROM personal_records WHERE jid = ? ORDER BY name"
    ).all(jid);
    if (database.type === "postgres") {
        const result = await database.pool.query(
            'SELECT jid, name, message, status, updated_at AS "updatedAt" FROM personal_records WHERE jid = $1 ORDER BY name',
            [jid]
        );
        return result.rows;
    }
    return database.db.collection("personal_records").find({ jid }, { projection: { _id: 0 } }).sort({ name: 1 }).toArray();
}

export async function saveScheduledRecord(record) {
    if (!database) return false;
    const { id, jid, date, content, status = "pending" } = record || {};
    if (![id, jid, date, content].every(value => typeof value === "string" && value.trim())) {
        throw new TypeError("id, jid, date, and content are required for a scheduled record.");
    }
    const now = Date.now();
    if (database.type === "sqlite") database.db.prepare(`
        INSERT INTO scheduled_records (id, jid, date, content, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET jid = excluded.jid, date = excluded.date, content = excluded.content, status = excluded.status, updated_at = excluded.updated_at
    `).run(id, jid, date, content, status, now);
    else if (database.type === "postgres") await database.pool.query(`
        INSERT INTO scheduled_records (id, jid, date, content, status, updated_at) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT(id) DO UPDATE SET jid = EXCLUDED.jid, date = EXCLUDED.date, content = EXCLUDED.content, status = EXCLUDED.status, updated_at = EXCLUDED.updated_at
    `, [id, jid, date, content, status, now]);
    else await database.db.collection("scheduled_records").updateOne(
        { id }, { $set: { id, jid, date, content, status, updatedAt: now } }, { upsert: true }
    );
    return true;
}

export async function listScheduledRecords(jid) {
    if (!database) return [];
    if (database.type === "sqlite") return database.db.prepare(
        "SELECT id, jid, date, content, status, updated_at AS updatedAt FROM scheduled_records WHERE jid = ? ORDER BY date"
    ).all(jid);
    if (database.type === "postgres") {
        const result = await database.pool.query(
            'SELECT id, jid, date, content, status, updated_at AS "updatedAt" FROM scheduled_records WHERE jid = $1 ORDER BY date',
            [jid]
        );
        return result.rows;
    }
    return database.db.collection("scheduled_records").find({ jid }, { projection: { _id: 0 } }).sort({ date: 1 }).toArray();
}

export async function setChatSetting(jid, name, value) {
    if (!database) return false;
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError("Chat settings must be JSON serializable.");
    const now = Date.now();
    if (database.type === "sqlite") database.db.prepare(`
        INSERT INTO chat_settings (jid, name, value, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(jid, name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(jid, name, serialized, now);
    else if (database.type === "postgres") await database.pool.query(`
        INSERT INTO chat_settings (jid, name, value, updated_at) VALUES ($1, $2, $3::jsonb, $4)
        ON CONFLICT(jid, name) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
    `, [jid, name, serialized, now]);
    else await database.db.collection("chat_settings").updateOne(
        { jid, name }, { $set: { jid, name, value: JSON.parse(serialized), updatedAt: now } }, { upsert: true }
    );
    return true;
}

export async function getChatSetting(jid, name) {
    if (!database) return null;
    if (database.type === "sqlite") {
        const row = database.db.prepare("SELECT value FROM chat_settings WHERE jid = ? AND name = ?").get(jid, name);
        return row ? JSON.parse(row.value) : null;
    }
    if (database.type === "postgres") {
        const result = await database.pool.query("SELECT value FROM chat_settings WHERE jid = $1 AND name = $2", [jid, name]);
        return result.rows[0]?.value ?? null;
    }
    const row = await database.db.collection("chat_settings").findOne({ jid, name });
    return row?.value ?? null;
}

export async function closeDatabase() {
    const current = database;
    database = null;
    if (!current) return;
    if (current.type === "sqlite") current.db.close();
    else if (current.type === "postgres") await current.pool.end();
    else await current.client.close();
}
