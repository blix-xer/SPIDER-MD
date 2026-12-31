import test from "node:test";
import assert from "node:assert/strict";
import {
    extractViewOnce,
    hasViewOnceContent
} from "../src/utils/viewOnce.js";
import {
    rememberViewOnce,
    getLatestViewOnce,
    forgetViewOnce,
    clearViewOnceCache
} from "../src/utils/viewOnceCache.js";
import { vv } from "../src/plugins/vv.js";

const image = {
    imageMessage: {
        mediaKey: Buffer.from("media-key"),
        directPath: "/media/path",
        mimetype: "image/jpeg",
        caption: "Test image"
    }
};

const buffer = Buffer.from("media");

function makeMessage(overrides = {}) {
    return {
        key: {
            remoteJid: "chat@g.us",
            id: "command-id",
            fromMe: false
        },
        message: { conversation: ".vv" },
        ...overrides
    };
}

function makeQuotedMessage(stanzaId, quotedMessage) {
    return makeMessage({
        message: {
            extendedTextMessage: {
                text: ".vv",
                contextInfo: {
                    stanzaId,
                    participant: "sender@s.whatsapp.net",
                    quotedMessage
                }
            }
        }
    });
}

function makeSock() {
    const calls = [];

    return {
        calls,
        async sendMessage(jid, payload, options) {
            calls.push({ jid, payload, options });
            return { key: { id: "sent-id" } };
        },
        async updateMediaMessage(message) {
            return message;
        }
    };
}

/* ---------- extractViewOnce ---------- */

test("extracts a standard View Once v2 image", () => {
    const result = extractViewOnce({
        viewOnceMessageV2: { message: image }
    });

    assert.equal(result?.type, "imageMessage");
    assert.equal(result?.message.imageMessage.viewOnce, undefined);
    assert.equal(hasViewOnceContent(result), true);
});

test("extracts View Once media nested inside an ephemeral message", () => {
    const result = extractViewOnce({
        ephemeralMessage: {
            message: {
                viewOnceMessageV2: { message: image }
            }
        }
    });

    assert.equal(result?.type, "imageMessage");
    assert.equal(hasViewOnceContent(result), true);
});

test("extracts View Once media when an ephemeral wrapper is inside View Once", () => {
    const result = extractViewOnce({
        viewOnceMessageV2Extension: {
            message: {
                ephemeralMessage: { message: image }
            }
        }
    });

    assert.equal(result?.type, "imageMessage");
    assert.equal(hasViewOnceContent(result), true);
});

test("extracts a legacy View Once flag without a wrapper", () => {
    const result = extractViewOnce({
        videoMessage: {
            viewOnce: true,
            mediaKey: Buffer.from("media-key"),
            directPath: "/video/path"
        }
    });

    assert.equal(result?.type, "videoMessage");
    assert.equal(result?.message.videoMessage.viewOnce, undefined);
});

test("does not treat an ordinary image as View Once", () => {
    assert.equal(extractViewOnce(image), null);
});

test("rejects a View Once wrapper without downloadable media data", () => {
    const result = extractViewOnce({
        viewOnceMessage: {
            message: { imageMessage: { caption: "Missing media key" } }
        }
    });

    assert.equal(hasViewOnceContent(result), false);
});

/* ---------- viewOnceCache ---------- */

test("caches and returns the latest View Once entry per chat", () => {
    clearViewOnceCache();

    rememberViewOnce("chat@g.us", { id: "a", kind: "image", buffer });
    rememberViewOnce("chat@g.us", { id: "b", kind: "video", buffer });

    assert.equal(getLatestViewOnce("chat@g.us")?.id, "b");
    assert.equal(getLatestViewOnce("chat@g.us", "a")?.id, "a");
    assert.equal(getLatestViewOnce("other@g.us"), null);
});

test("forgets a single entry and drops the empty chat", () => {
    clearViewOnceCache();

    rememberViewOnce("chat@g.us", { id: "a", kind: "image", buffer });
    forgetViewOnce("chat@g.us", "a");

    assert.equal(getLatestViewOnce("chat@g.us"), null);
});

test("caps the cache at five entries per chat", () => {
    clearViewOnceCache();

    for (let i = 0; i < 8; i++) {
        rememberViewOnce("chat@g.us", { id: String(i), kind: "image", buffer });
    }

    assert.equal(getLatestViewOnce("chat@g.us")?.id, "7");
    assert.equal(getLatestViewOnce("chat@g.us", "3"), null);
});

test("ignores entries without a buffer", () => {
    clearViewOnceCache();

    assert.equal(rememberViewOnce("chat@g.us", { id: "a", kind: "image" }), null);
    assert.equal(getLatestViewOnce("chat@g.us"), null);
});
