import test from "node:test";
import assert from "node:assert/strict";
import {
    initializeDatabase,
    getDatabaseStatus,
    getDocument,
    setDocument,
    deleteDocument,
    getPersonalRecord,
    setPersonalRecord,
    listPersonalRecords,
    saveScheduledRecord,
    listScheduledRecords,
    setChatSetting,
    getChatSetting,
    closeDatabase
} from "../src/database/index.js";

test("SQLite document storage persists, updates, and deletes records", async () => {
    const logger = { log() {}, warn() {} };
    const status = await initializeDatabase({ url: ":memory:", logger });

    assert.equal(status.enabled, true);
    assert.equal(status.type, "sqlite");
    assert.equal(getDatabaseStatus().enabled, true);
    assert.equal(await getDocument("scheduled-messages.json"), null);

    assert.equal(await setDocument("scheduled-messages.json", { items: [{ id: "S1" }] }), true);
    assert.deepEqual(await getDocument("scheduled-messages.json"), { items: [{ id: "S1" }] });

    await setDocument("scheduled-messages.json", { items: [{ id: "S2" }] });
    assert.deepEqual(await getDocument("scheduled-messages.json"), { items: [{ id: "S2" }] });

    await deleteDocument("scheduled-messages.json");
    assert.equal(await getDocument("scheduled-messages.json"), null);
    await closeDatabase();
});

test("SQLite supports personal records, scheduled records, and chat settings", async () => {
    const logger = { log() {}, warn() {} };
    await initializeDatabase({ url: ":memory:", logger });

    await setPersonalRecord({ jid: "chat-1", name: "note", message: "Keep this", status: "active" });
    assert.equal((await getPersonalRecord("chat-1", "note")).message, "Keep this");
    assert.equal((await listPersonalRecords("chat-1")).length, 1);

    await saveScheduledRecord({ id: "job-1", jid: "chat-1", date: "2026-12-25T10:00", content: "Hello" });
    assert.equal((await listScheduledRecords("chat-1"))[0].content, "Hello");

    await setChatSetting("chat-1", "prefix", ".");
    assert.equal(await getChatSetting("chat-1", "prefix"), ".");

    await closeDatabase();
});

test("unsupported database URL schemes retain JSON compatibility mode", async () => {
    const logger = { log() {}, warn() {} };
    const status = await initializeDatabase({ url: "redis://localhost:6379", logger });

    assert.equal(status.enabled, false);
    assert.equal(status.type, "json-fallback");
    assert.match(status.reason, /Unsupported DATABASE_URL scheme/);
    await closeDatabase();
});
