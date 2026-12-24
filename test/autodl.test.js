import assert from "node:assert/strict";
import { test } from "node:test";

import { extractAutoDownloadUrl } from "../src/plugins/autodl.js";

test("normalizes supported YouTube links", () => {
    assert.equal(
        extractAutoDownloadUrl("Watch https://youtu.be/abcdefghijk?t=20"),
        "https://www.youtube.com/watch?v=abcdefghijk"
    );
    assert.equal(
        extractAutoDownloadUrl("https://www.youtube.com/shorts/abcdefghijk"),
        "https://www.youtube.com/watch?v=abcdefghijk"
    );
});

test("ignores non-YouTube and invalid YouTube links", () => {
    assert.equal(extractAutoDownloadUrl("https://example.com/video"), null);
    assert.equal(extractAutoDownloadUrl("https://youtube.com/watch?v=short"), null);
    assert.equal(extractAutoDownloadUrl("no link here"), null);
});

test("finds the first supported YouTube URL in a message", () => {
    assert.equal(
        extractAutoDownloadUrl("https://example.com/a https://youtu.be/abcdefghijk"),
        "https://www.youtube.com/watch?v=abcdefghijk"
    );
});
