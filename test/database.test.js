import test from "node:test";
import assert from "node:assert/strict";
import {
    initializeDatabase,
    getDatabaseStatus,
    getDocument,
    setDocument,
    deleteDocument,
    closeDatabase
} from "../src/database/index.js";

test("SQLite document storage persists and updates records", async () => {
    const logger = { log() {}, warn() {} };
    const status = await initializeDatabase({ url: ":memory:", logger });

    assert.equal(status.enabled, true);
    assert.equal(status.type, "sqlite");
    assert.equal(getDatabaseStatus().enabled, true);
    assert.equal(getDocument("scheduled-messages.json"), null);

    assert.equal(
        setDocument("scheduled-messages.json", { items: [{ id: "S1" }] }),
        true
    );
    assert.deepEqual(
        getDocument("scheduled-messages.json"),
        { items: [{ id: "S1" }] }
    );

    setDocument("scheduled-messages.json", { items: [{ id: "S2" }] });
    assert.deepEqual(
        getDocument("scheduled-messages.json"),
        { items: [{ id: "S2" }] }
    );

    deleteDocument("scheduled-messages.json");
    assert.equal(getDocument("scheduled-messages.json"), null);
    closeDatabase();
});

test("unsupported network database URLs retain JSON compatibility mode", async () => {
    const logger = { log() {}, warn() {} };
    const status = await initializeDatabase({
        url: "postgresql://user:pass@example.invalid/db",
        logger
    });

    assert.equal(status.enabled, false);
    assert.equal(status.type, "json-fallback");
    assert.match(status.reason, /optional network driver/);
    closeDatabase();
});
