import test from "node:test";
import assert from "node:assert/strict";
import {
    extractViewOnce,
    hasViewOnceContent
} from "../src/utils/viewOnce.js";

const image = {
    imageMessage: {
        mediaKey: Buffer.from("media-key"),
        directPath: "/media/path",
        mimetype: "image/jpeg",
        caption: "Test image"
    }
};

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
