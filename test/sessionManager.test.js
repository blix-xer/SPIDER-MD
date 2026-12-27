import test from "node:test";
import assert from "node:assert/strict";
import { BufferJSON } from "@whiskeysockets/baileys";
import { deserializeStoredKey } from "../src/utils/sessionManager.js";

test("restores persisted Signal sender-key bytes without re-encoding", () => {
    const original = Buffer.from([0, 1, 2, 127, 128, 254, 255]);
    const stored = JSON.parse(JSON.stringify(original, BufferJSON.replacer));

    const restored = deserializeStoredKey(stored);

    assert.ok(Buffer.isBuffer(restored));
    assert.deepEqual(restored, original);
});

test("revives binary values nested inside stored Signal key objects", () => {
    const original = {
        key: new Uint8Array([3, 9, 27, 81, 243]),
        counter: 7
    };
    const stored = JSON.parse(JSON.stringify(original, BufferJSON.replacer));

    const restored = deserializeStoredKey(stored);

    assert.deepEqual(Buffer.from(restored.key), Buffer.from(original.key));
    assert.equal(restored.counter, original.counter);
});
