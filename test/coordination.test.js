import test from "node:test";
import assert from "node:assert/strict";
import { normalizeBridgeCode, getReceiptText } from "../src/plugins/coordination.js";

test("bridge codes are normalized and bounded", () => {
    assert.equal(normalizeBridgeCode(" ab-cd 1234 "), "ABCD1234");
    assert.equal(normalizeBridgeCode(""), "");
    assert.equal(normalizeBridgeCode("abcdefghijklmnop"), "ABCDEFGHIJKL");
});

test("receipt text extracts plain text", () => {
    assert.equal(getReceiptText({ conversation: "Please confirm this notice" }), "Please confirm this notice");
});

test("receipt text unwraps ephemeral messages", () => {
    assert.equal(getReceiptText({
        ephemeralMessage: { message: { extendedTextMessage: { text: "Read and acknowledge" } } }
    }), "Read and acknowledge");
});

test("receipt text returns empty for unsupported content", () => {
    assert.equal(getReceiptText({ stickerMessage: {} }), "");
});
