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

const image = {
    imageMessage: {
        mediaKey: Buffer.from("media-key"),
        directPath: "/media/path",
        mimetype: "image/jpeg",
        caption: "Test image"
    }
};

const buffer = Buffer.from("media");

let vvPlugin = null;

async function loadVv() {
    if (!vvPlugin) {
        ({ vv: vvPlugin } = await import("../src/plugins/vv.js"));
    }

    return vvPlugin;
}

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

    // Newest five survive: 7, 6, 5, 4, 3.
    assert.equal(getLatestViewOnce("chat@g.us")?.id, "7");
    assert.equal(getLatestViewOnce("chat@g.us", "3")?.id, "3");
    assert.equal(getLatestViewOnce("chat@g.us", "2"), null);
});

test("ignores entries without a buffer", () => {
    clearViewOnceCache();

    assert.equal(rememberViewOnce("chat@g.us", { id: "a", kind: "image" }), null);
    assert.equal(getLatestViewOnce("chat@g.us"), null);
});

test("vv asks for a reply when nothing is cached", async () => {
    clearViewOnceCache();

    const vv = await loadVv();
    const sock = makeSock();

    await vv.execute(sock, makeMessage());

    assert.equal(sock.calls.length, 1);
    assert.match(sock.calls[0].payload.text, /No View Once media found/);
    assert.equal(sock.calls[0].payload.image, undefined);
});

test("vv rejects a reply that is not View Once", async () => {
    clearViewOnceCache();

    const vv = await loadVv();
    const sock = makeSock();

    await vv.execute(
        sock,
        makeQuotedMessage("plain-id", {
            extendedTextMessage: { text: "just text" }
        })
    );

    assert.equal(sock.calls.length, 1);
    assert.match(sock.calls[0].payload.text, /isn't a View Once message/);
});

test("vv resends cached media and drops it afterwards", async () => {
    clearViewOnceCache();

    const vv = await loadVv();
    const sock = makeSock();

    rememberViewOnce("chat@g.us", {
        id: "cached-id",
        kind: "image",
        buffer,
        mimetype: "image/jpeg",
        caption: "Cached caption",
        sender: "sender@s.whatsapp.net"
    });

    await vv.execute(sock, makeQuotedMessage("cached-id", image));

    assert.equal(sock.calls.length, 1);

    const [{ jid, payload, options }] = sock.calls;

    assert.equal(jid, "chat@g.us");
    assert.deepEqual(payload.image, buffer);
    assert.equal(payload.mimetype, "image/jpeg");
    assert.equal(payload.caption, "Cached caption");
    assert.equal(options.quoted.key.remoteJid, "chat@g.us");

    assert.equal(getLatestViewOnce("chat@g.us"), null);
});
