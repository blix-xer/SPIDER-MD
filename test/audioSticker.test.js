import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { generateWAMessageContent } from "@whiskeysockets/baileys";
import {
    audioSticker,
    buildVideoMessageArgs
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

function probe(file, ...args) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.env.FFPROBE_PATH || "ffprobe", [
            "-v", "error",
            ...args,
            "-of", "json",
            file
        ], { stdio: ["ignore", "pipe", "pipe"] });

        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
        child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
        child.on("error", reject);
        child.on("close", (code) => {
            if (code === 0) return resolve(JSON.parse(stdout));
            reject(new Error(stderr || `ffprobe exited with code ${code}`));
        });
    });
}

test("as command is registered with its existing short name and alias", () => {
    assert.equal(audioSticker.name, "as");
    assert.ok(audioSticker.aliases.includes("asticker"));
});

test("video conversion keeps both streams and caps output at 30 seconds", () => {
    const args = buildVideoMessageArgs("input.mp4", "output.mp4");

    assert.equal(args[args.indexOf("-t") + 1], "30");
    assert.equal(args[args.indexOf("-map") + 1], "0:v:0");
    assert.equal(args[args.indexOf("-map", args.indexOf("-map") + 1) + 1], "0:a:0");
    assert.ok(args.includes("libx264"));
    assert.ok(args.includes("aac"));
    assert.ok(args.includes("+faststart"));
    assert.equal(args.at(-1), "output.mp4");
});

test("FFmpeg creates a 30-second MP4 with both video and audio for WhatsApp", async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "spider-as-video-test-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));

    const input = path.join(directory, "input.mp4");
    const output = path.join(directory, "output.mp4");

    await run(process.env.FFMPEG_PATH || "ffmpeg", [
        "-y",
        "-f", "lavfi",
        "-i", "testsrc=size=320x240:rate=12",
        "-f", "lavfi",
        "-i", "sine=frequency=440:sample_rate=48000",
        "-t", "32",
        "-c:v", "mpeg4",
        "-q:v", "5",
        "-c:a", "aac",
        "-shortest",
        input
    ]);

    await run(process.env.FFMPEG_PATH || "ffmpeg", buildVideoMessageArgs(input, output));

    const metadata = await probe(output, "-show_streams", "-show_format");
    const streams = metadata.streams || [];
    assert.ok(streams.some((stream) => stream.codec_type === "video"));
    assert.ok(streams.some((stream) => stream.codec_type === "audio"));
    assert.ok(Number(metadata.format.duration) <= 30.1);
    assert.ok(Number(metadata.format.duration) >= 29.8);

    const video = await fs.readFile(output);
    const generated = await generateWAMessageContent(
        { video, mimetype: "video/mp4" },
        {
            upload: async (_buffer, { mediaType }) => ({
                mediaUrl: `https://example.invalid/${mediaType}`,
                directPath: `/${mediaType}`
            }),
            jid: "123@g.us",
            userJid: "1@s.whatsapp.net"
        }
    );

    assert.ok(
        generated.videoMessage,
        "Baileys should wrap the converted MP4 as a normal video message"
    );
    assert.equal(generated.videoMessage.mimetype, "video/mp4");
});
