import test from "node:test";
import assert from "node:assert/strict";
import { parseScheduleInput, matchFilter } from "../src/plugins/advancedUtilities.js";

test("parses future scheduled text messages", () => {
    const now = Date.parse("2026-12-24T00:00:00Z");
    const parsed = parseScheduleInput("2026-12-25T10:30 | Hello there", now);
    assert.equal(parsed.dueAt, Date.parse("2026-12-25T10:30:00"));
    assert.equal(parsed.message, "Hello there");
});

test("rejects invalid, past and empty schedules", () => {
    const now = Date.parse("2026-12-24T00:00:00Z");
    assert.equal(parseScheduleInput("tomorrow hello", now), null);
    assert.equal(parseScheduleInput("2026-12-23T10:30 | Past", now), null);
    assert.equal(parseScheduleInput("2026-12-25T10:30 | ", now), null);
});

test("matches case-insensitive literal filters", () => {
    assert.equal(matchFilter("hello", "Well HELLO there"), true);
    assert.equal(matchFilter("hello", "goodbye"), false);
});

test("handles invalid regular expressions safely", () => {
    assert.equal(matchFilter("[", "anything", true), false);
});
