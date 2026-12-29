import test from "node:test";
import assert from "node:assert/strict";
import {
    parseSlowmodeSeconds,
    normalizeLanguageCode
} from "../src/plugins/advancedCommands.js";

test("slowmode accepts supported whole-second intervals", () => {
    assert.equal(parseSlowmodeSeconds("3"), 3);
    assert.equal(parseSlowmodeSeconds("60"), 60);
    assert.equal(parseSlowmodeSeconds("3600"), 3600);
});

test("slowmode rejects unsafe or unsupported intervals", () => {
    for (const value of ["", "2", "3601", "3.5", "-5", "NaN", "1e3"]) {
        assert.equal(parseSlowmodeSeconds(value), null, String(value));
    }
});

test("translation accepts ISO language codes with optional region", () => {
    assert.equal(normalizeLanguageCode("hi"), "hi");
    assert.equal(normalizeLanguageCode("pt-BR"), "pt-br");
    assert.equal(normalizeLanguageCode("en-us"), "en-us");
});

test("translation rejects malformed language codes", () => {
    for (const value of ["", "english", "en|hi", "h", "123", "en-USA"]) {
        assert.equal(normalizeLanguageCode(value), null, String(value));
    }
});
