import test from "node:test";
import assert from "node:assert/strict";
import {
    validateAliasName,
    resolveAliasFromStore,
    resolveCommandAlias,
    aliasPlugin
} from "../src/plugins/aliases.js";
import {
    initializeDatabase,
    getDocument,
    closeDatabase
} from "../src/database/index.js";

test("alias names are constrained and normalized case-insensitively", () => {
    assert.equal(validateAliasName("quick"), true);
    assert.equal(validateAliasName("Quick_1"), true);
    assert.equal(validateAliasName("1quick"), false);
    assert.equal(validateAliasName("quick shortcut"), false);
    assert.equal(validateAliasName("x".repeat(25)), false);
});

test("alias resolution prepends saved arguments without recursively resolving", () => {
    const result = resolveAliasFromStore({
        hi: { target: "alive", args: ["hello", "there"] }
    }, "HI", ["today"]);
    assert.deepEqual(result, {
        command: "alive",
        args: ["hello", "there", "today"]
    });
    assert.equal(resolveAliasFromStore({}, "missing", []), null);
});

test("alias command persists shortcuts in the configured database", async () => {
    await initializeDatabase({ url: ":memory:", logger: { log() {}, warn() {} } });
    const sent = [];
    const sock = { sendMessage: async (_jid, payload) => sent.push(payload.text) };
    const message = { key: { remoteJid: "owner@s.whatsapp.net" } };
    await aliasPlugin.execute(sock, message, ["add", "hello", "alive", "welcome"], {
        plugins: [
            aliasPlugin,
            { name: "alive", aliases: ["online"] }
        ]
    });
    assert.match(sent[0], /Shortcut created/);
    assert.deepEqual(await getDocument("command-aliases.json"), {
        hello: { target: "alive", args: ["welcome"] }
    });
    assert.deepEqual(await resolveCommandAlias("hello", ["today"]), {
        command: "alive",
        args: ["welcome", "today"]
    });
    await closeDatabase();
});
