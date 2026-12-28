import test from "node:test";
import assert from "node:assert/strict";
import {
    audioSticker,
    buildAudioStickerArgs,
    buildVideoStickerArgs
} from "../src/plugins/audioSticker.js";

test("audio sticker command is registered with the requested short name", () => {
    assert.equal(audioSticker.name, "as");
    assert.ok(audioSticker.aliases.includes("asticker"));
});

test("video sticker conversion is bounded and produces animated WebP", () => {
    const args = buildVideoStickerArgs("input.mp4", "sticker.webp");

    assert.ok(args.includes("-t"));
    assert.equal(args[args.indexOf("-t") + 1], "6");
    assert.ok(args.includes("libwebp"));
    assert.ok(args.includes("-an"));
    assert.equal(args.at(-1), "sticker.webp");
});

test("audio extraction produces bounded Ogg Opus sound", () => {
    const args = buildAudioStickerArgs("input.mp4", "sound.ogg");

    assert.equal(args[args.indexOf("-map") + 1], "0:a:0");
    assert.equal(args[args.indexOf("-t") + 1], "30");
    assert.equal(args[args.indexOf("-c:a") + 1], "libopus");
    assert.equal(args[args.indexOf("-f") + 1], "ogg");
    assert.equal(args.at(-1), "sound.ogg");
});
