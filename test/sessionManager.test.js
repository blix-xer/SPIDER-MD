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

test("revives base64 BufferJSON values nested inside stored Signal key objects", () => {
    const original = {
        key: new Uint8Array([3, 9, 27, 81, 243]),
        counter: 7
    };
    const stored = JSON.parse(JSON.stringify(original, BufferJSON.replacer));

    const restored = deserializeStoredKey(stored);

    assert.ok(Buffer.isBuffer(restored.key));
    assert.deepEqual(restored.key, Buffer.from(original.key));
    assert.equal(restored.counter, original.counter);
});


test("revives numeric-key JSON objects as stored binary key bytes", () => {
    const bytes = Array.from({ length: 33 }, (_, index) => (index * 37 + 5) % 256);
    const stored = Object.fromEntries(bytes.map((byte, index) => [String(index), byte]));

    const restored = deserializeStoredKey({ senderKey: stored, untouched: { "0": 7, "1": 9 } });

    assert.ok(Buffer.isBuffer(restored.senderKey));
    assert.deepEqual(restored.senderKey, Buffer.from(bytes));
    assert.deepEqual(restored.untouched, { "0": 7, "1": 9 });
});

test("revives legacy JSONB Buffer objects with numeric byte arrays", () => {
    const stored = {
        key: { type: "Buffer", data: [0, 1, 127, 128, 254, 255] },
        nested: [{ payload: { type: "Buffer", data: [4, 8, 16] } }]
    };

    const restored = deserializeStoredKey(stored);

    assert.ok(Buffer.isBuffer(restored.key));
    assert.deepEqual(restored.key, Buffer.from([0, 1, 127, 128, 254, 255]));
    assert.ok(Buffer.isBuffer(restored.nested[0].payload));
    assert.deepEqual(restored.nested[0].payload, Buffer.from([4, 8, 16]));
});
