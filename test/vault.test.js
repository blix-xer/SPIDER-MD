import test from "node:test";
import assert from "node:assert/strict";
import {
    extractVaultText,
    parseVaultSaveInput,
    findVaultItems
} from "../src/plugins/vault.js";

test("vault extracts ordinary and wrapped WhatsApp text", () => {
    assert.equal(extractVaultText({ conversation: "hello" }), "hello");
    assert.equal(extractVaultText({
        ephemeralMessage: { message: { extendedTextMessage: { text: "wrapped text" } } }
    }), "wrapped text");
});

test("vault extracts captions and ignores empty quoted content", () => {
    assert.equal(extractVaultText({ imageMessage: { caption: "photo note" } }), "photo note");
    assert.equal(extractVaultText({ imageMessage: {} }), "");
});

test("vault save parser supports quoted text and direct text", () => {
    assert.deepEqual(parseVaultSaveInput("project note", "remember this"), {
        label: "project note",
        text: "remember this"
    });
    assert.deepEqual(parseVaultSaveInput("idea | build a better bot"), {
        label: "idea",
        text: "build a better bot"
    });
    assert.deepEqual(parseVaultSaveInput("", "quoted text"), {
        label: "Saved message",
        text: "quoted text"
    });
});

test("vault save parser enforces text length and normalizes labels", () => {
    assert.equal(parseVaultSaveInput("label", ""), null);
    assert.equal(parseVaultSaveInput("label", "x".repeat(4001)), null);
    assert.equal(parseVaultSaveInput("line\nbreak", "text").label, "line break");
});

test("vault search matches labels and saved text without case sensitivity", () => {
    const items = [
        { id: "V1", label: "Project Plan", text: "launch checklist" },
        { id: "V2", label: "Recipe", text: "tomato soup" }
    ];
    assert.deepEqual(findVaultItems(items, "PROJECT").map(item => item.id), ["V1"]);
    assert.deepEqual(findVaultItems(items, "TOMATO").map(item => item.id), ["V2"]);
    assert.deepEqual(findVaultItems(items, ""), []);
});
