import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { generateWAMessageContent } from "@whiskeysockets/baileys";
import {
    audioSticker,
    buildAudioStickerArgs,
    buildVideoStickerArgs,
    VIDEO_STICKER_PROFILES
} from "../src/plugins/audioSticker.js";

function run(command, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";

        child.stderr.on("data", (chunk) => {
            stderr += chunk.toString();
            if (stderr.length > 8000) stderr = stderr.slice(-8000);
        });

        child.on("error", reject);
        child.on("close", (code) => {
            if (code === 0) return resolve();
            reject(new Error(stderr || `${command} exited with code ${code}`));
        });
    });
}

test("audio sticker command is registered with the requested short name", () => {
    assert.equal(audioSticker.name, "as");
    assert.ok(audioSticker.aliases.includes("asticker"));
});

test("video sticker conversion is bounded and produces animated WebP", () => {
    const args = buildVideoStickerArgs("input.mp4", "sticker.webp");

    assert.ok(args.includes("-t"));
    assert.equal(args[args.indexOf("-t") + 1], "30");
    assert.equal(args[args.indexOf("-stream_loop") + 1], "-1");
    assert.ok(args.includes("libwebp"));
    assert.ok(args.includes("-an"));
    assert.equal(args.at(-1), "sticker.webp");
});


test("video sticker has progressively smaller profiles to stay below WhatsApp's 1 MB limit", () => {
    assert.deepEqual(VIDEO_STICKER_PROFILES.map(({ fps, size, quality }) => [fps, size, quality]), [
        [8, 512, 35],
        [6, 384, 30],
        [4, 320, 25],
        [3, 256, 20],
        [2, 256, 15],
        [1, 256, 10]
    ]);

    const lowest = buildVideoStickerArgs("input.mp4", "small.webp", VIDEO_STICKER_PROFILES.at(-1));
    assert.ok(lowest.includes("fps=1,scale=256:256:force_original_aspect_ratio=decrease,pad=256:256:(ow-iw)/2:(oh-ih)/2:color=0x00000000"));
    assert.equal(lowest[lowest.indexOf("-q:v") + 1], "10");
    assert.equal(lowest[lowest.indexOf("-t") + 1], "30");
});

test("audio extraction produces bounded Ogg Opus sound", () => {
    const args = buildAudioStickerArgs("input.mp4", "sound.ogg");

    assert.equal(args[args.indexOf("-map") + 1], "0:a:0");
    assert.equal(args[args.indexOf("-t") + 1], "29");
    assert.equal(args[args.indexOf("-stream_loop") + 1], "-1");
    assert.equal(args[args.indexOf("-c:a") + 1], "libopus");
    assert.equal(args[args.indexOf("-f") + 1], "ogg");
    assert.equal(args.at(-1), "sound.ogg");
});

test("FFmpeg outputs can be sent by Baileys as a sound sticker", async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "spider-audio-sticker-test-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));

    const input = path.join(directory, "input.mp4");
    const stickerPath = path.join(directory, "sticker.webp");
    const audioPath = path.join(directory, "sound.ogg");

    await run(process.env.FFMPEG_PATH || "ffmpeg", [
        "-y",
        "-f", "lavfi",
        "-i", "testsrc=size=320x240:rate=12",
        "-f", "lavfi",
        "-i", "sine=frequency=440:sample_rate=48000",
        "-t", "2",
        "-c:v", "mpeg4",
        "-q:v", "5",
        "-c:a", "aac",
        "-shortest",
        input
    ]);

    await Promise.all([
        run(process.env.FFMPEG_PATH || "ffmpeg", buildVideoStickerArgs(input, stickerPath)),
        run(process.env.FFMPEG_PATH || "ffmpeg", buildAudioStickerArgs(input, audioPath))
    ]);

    const [sticker, sound] = await Promise.all([
        fs.readFile(stickerPath),
        fs.readFile(audioPath)
    ]);

    assert.equal(sticker.toString("ascii", 0, 4), "RIFF");
    assert.equal(sticker.toString("ascii", 8, 12), "WEBP");
    assert.equal(sound.toString("ascii", 0, 4), "OggS");
    assert.ok(sound.subarray(0, 512).includes("OpusHead"));
    assert.ok(sound.length <= 1_000_000);

    const upload = async (_buffer, { mediaType }) => ({
        mediaUrl: `https://example.invalid/${mediaType}`,
        directPath: `/${mediaType}`
    });

    const generated = await generateWAMessageContent(
        { sticker, sound },
        { upload, jid: "123@g.us", userJid: "1@s.whatsapp.net" }
    );

    const wrappedSticker =
        generated.audioStickerMessage?.message?.stickerMessage ||
        generated.soundStickerMessage?.message?.stickerMessage ||
        generated.stickerMessage;
    assert.ok(wrappedSticker, "Baileys should generate a sticker message");
    assert.equal(wrappedSticker.mimetype, "image/webp");
    assert.equal(wrappedSticker.audioMessage?.mimetype, "audio/ogg; codecs=opus");
});
