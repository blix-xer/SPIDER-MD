import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { downloadMediaMessage } from "@whiskeysockets/baileys";

function unwrap(content) {
    let value = content || {};
    for (let i = 0; i < 10; i++) {
        const next = value.ephemeralMessage?.message || value.viewOnceMessage?.message ||
            value.viewOnceMessageV2?.message || value.viewOnceMessageV2Extension?.message ||
            value.documentWithCaptionMessage?.message;
        if (!next) break;
        value = next;
    }
    return value;
}
function getTarget(message) {
    const current = unwrap(message.message);
    const direct = ["imageMessage", "videoMessage", "audioMessage"].find(k => current[k]);
    if (direct) return { key: message.key, message: current, type: direct, node: current[direct] };
    const ctx = current.extendedTextMessage?.contextInfo || current.imageMessage?.contextInfo ||
        current.videoMessage?.contextInfo || current.audioMessage?.contextInfo || current.documentMessage?.contextInfo;
    if (!ctx?.quotedMessage || !ctx.stanzaId) return null;
    const quoted = unwrap(ctx.quotedMessage);
    const type = ["imageMessage", "videoMessage", "audioMessage", "documentMessage"].find(k => quoted[k]);
    return type ? {
        key: { remoteJid: message.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant, fromMe: false },
        message: quoted, type, node: quoted[type]
    } : null;
}
async function download(sock, target) {
    const buffer = await downloadMediaMessage(target, "buffer", {}, { reuploadRequest: sock.updateMediaMessage });
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Unable to download the replied media.");
    return buffer;
}
function reply(sock, message, text) {
    return sock.sendMessage(message.key.remoteJid, { text }, { quoted: message });
}
function ffmpeg(args) {
    return new Promise((resolve, reject) => {
        const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.on("data", part => { stderr = (stderr + part.toString()).slice(-5000); });
        child.once("error", error => reject(new Error(error.code === "ENOENT" ? "FFmpeg is not installed." : error.message)));
        child.once("close", code => code === 0 ? resolve() : reject(new Error(stderr.trim() || `FFmpeg exited with code ${code}.`)));
    });
}
async function withTemp(callback) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "spider-media-"));
    try { return await callback(dir); }
    finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
async function ptv(sock, message) {
    const target = getTarget(message);
    if (!target || target.type !== "videoMessage") return reply(sock, message, "Reply to a video with .ptv");
    return sock.sendMessage(message.key.remoteJid, { video: await download(sock, target), mimetype: "video/mp4", ptv: true }, { quoted: message });
}
async function doc(sock, message, args) {
    const target = getTarget(message);
    if (!target || !["imageMessage", "videoMessage", "audioMessage"].includes(target.type)) return reply(sock, message, "Reply to an image, video, or audio with .doc");
    const buffer = await download(sock, target);
    const mime = target.node.mimetype || ({ imageMessage: "image/jpeg", videoMessage: "video/mp4", audioMessage: "audio/ogg" })[target.type];
    const ext = ({ "image/jpeg": "jpg", "image/png": "png", "video/mp4": "mp4", "audio/ogg": "ogg", "audio/mpeg": "mp3" })[mime] || "bin";
    const name = (args.join(" ").trim() || "converted-media").replace(/[^a-z0-9_-]/gi, "-").slice(0, 60);
    return sock.sendMessage(message.key.remoteJid, { document: buffer, mimetype: mime, fileName: `${name}.${ext}` }, { quoted: message });
}
async function tovv(sock, message) {
    const target = getTarget(message);
    if (!target || !["imageMessage", "videoMessage", "audioMessage"].includes(target.type)) return reply(sock, message, "Reply to an image, video, or audio with .tovv");
    const buffer = await download(sock, target);
    const mime = target.node.mimetype || ({ imageMessage: "image/jpeg", videoMessage: "video/mp4", audioMessage: "audio/ogg; codecs=opus" })[target.type];
    const key = target.type === "imageMessage" ? "image" : target.type === "videoMessage" ? "video" : "audio";
    return sock.sendMessage(message.key.remoteJid, { [key]: buffer, mimetype: mime, viewOnce: true, ...(key === "audio" ? { ptt: target.node.ptt === true } : {}) }, { quoted: message });
}
async function wave(sock, message) {
    const target = getTarget(message);
    if (!target || !["audioMessage", "videoMessage"].includes(target.type)) return reply(sock, message, "Reply to audio or video with .wave");
    return withTemp(async dir => {
        const input = path.join(dir, "input");
        const output = path.join(dir, "voice.ogg");
        await fs.writeFile(input, await download(sock, target));
        await ffmpeg(["-y", "-i", input, "-vn", "-c:a", "libopus", "-b:a", "64k", "-vbr", "on", output]);
        return sock.sendMessage(message.key.remoteJid, { audio: await fs.readFile(output), mimetype: "audio/ogg; codecs=opus", ptt: true }, { quoted: message });
    });
}
async function black(sock, message) {
    const target = getTarget(message);
    if (!target || !["audioMessage", "videoMessage"].includes(target.type)) return reply(sock, message, "Reply to audio or video with .black");
    return withTemp(async dir => {
        const input = path.join(dir, "input");
        const output = path.join(dir, "black.mp4");
        await fs.writeFile(input, await download(sock, target));
        await ffmpeg(["-y", "-f", "lavfi", "-i", "color=c=black:s=640x360:r=25", "-i", input, "-shortest", "-map", "0:v:0", "-map", "1:a:0", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", output]);
        return sock.sendMessage(message.key.remoteJid, { video: await fs.readFile(output), mimetype: "video/mp4" }, { quoted: message });
    });
}
export const mediaConverterPlugins = [
    { name: "ptv", category: "CONVERTER", description: "Send a replied video as a video note", execute: ptv },
    { name: "doc", category: "CONVERTER", description: "Send replied media as a document", execute: doc },
    { name: "tovv", category: "CONVERTER", description: "Send replied media as view once", execute: tovv },
    { name: "wave", category: "CONVERTER", description: "Convert replied audio or video to a voice note", execute: wave },
    { name: "black", category: "CONVERTER", description: "Create a black-background video from audio or video", execute: black }
];
