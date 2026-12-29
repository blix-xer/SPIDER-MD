import test from "node:test";
import assert from "node:assert/strict";
import {
    normalizeShieldText,
    detectShieldViolation,
    countMentions
} from "../src/plugins/shield.js";
import {
    parseFlowRule,
    findFlowMatch
} from "../src/plugins/flow.js";

test("Shield normalizes duplicate text without preserving changing URLs", () => {
    assert.equal(normalizeShieldText("Hello  https://example.com/a  WORLD"), "hello <url> world");
});

test("Shield only flags enabled protections at their thresholds", () => {
    assert.equal(detectShieldViolation({ text: "https://example.com", options: { links: false } }), null);
    assert.equal(detectShieldViolation({ text: "https://example.com", options: { links: true } }), "link");
    assert.equal(detectShieldViolation({ text: "hi", mentions: 5, options: { mentionSpam: true } }), null);
    assert.equal(detectShieldViolation({ text: "hi", mentions: 6, options: { mentionSpam: true } }), "mention-spam");
    assert.equal(detectShieldViolation({ text: "same", duplicateCount: 3, options: { duplicates: true } }), "duplicate");
});

test("Shield counts WhatsApp mention metadata", () => {
    assert.equal(countMentions({ message: { extendedTextMessage: { contextInfo: { mentionedJid: ["a", "b"] } } } }), 2);
    assert.equal(countMentions({ message: { conversation: "hello" } }), 0);
});

test("Flow parses bounded trigger-response rules", () => {
    assert.deepEqual(parseFlowRule("hello | Welcome to the group"), {
        trigger: "hello",
        response: "Welcome to the group"
    });
    assert.equal(parseFlowRule("missing separator"), null);
    assert.equal(parseFlowRule("   | response"), null);
    assert.equal(parseFlowRule("hello | "), null);
    assert.equal(parseFlowRule(".menu | reply"), null);
});

test("Flow finds the first enabled case-insensitive trigger", () => {
    const rules = [
        { id: "F1", trigger: "paused", enabled: false },
        { id: "F2", trigger: "hello", enabled: true, response: "Hi" }
    ];
    assert.equal(findFlowMatch(rules, "Well HELLO there").id, "F2");
    assert.equal(findFlowMatch(rules, "paused"), null);
    assert.equal(findFlowMatch(rules, ""), null);
});
