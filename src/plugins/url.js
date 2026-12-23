import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import {
    SPIDER_API_URL,
    SPIDER_API_KEY
} from "../spiderApiConfig.js";

function unwrapMessage(message) {
    let content = message;

    while (content) {
        if (content.ephemeralMessage?.message) {
            content = content.ephemeralMessage.message;
        } else if (content.viewOnceMessage?.message) {
            content = content.viewOnceMessage.message;
        } else if (content.viewOnceMessageV2?.message) {
            content = content.viewOnceMessageV2.message;
        } else if (content.viewOnceMessageV2Extension?.message) {
            content = content.viewOnceMessageV2Extension.message;
        } else if (content.documentWithCaptionMessage?.message) {
            content = content.documentWithCaptionMessage.message;
        } else {
            break;
        }
    }

    return content || {};
}

function runFFmpeg(args) {
    return new Promise((resolve, reject) => {
        const process = spawn("ffmpeg", args, {
            stdio: ["ignore", "ignore", "pipe"]
        });

        let errorOutput = "";

        process.stderr.on("data", chunk => {
            errorOutput += chunk.toString();
        });

        process.on("error", reject);

        process.on("close", code => {
            if (code === 0) return resolve();

            reject(new Error(
                errorOutput.slice(-1200) || \`FFmpeg exited with code \${code}\`
            ));
        });
    });
}

function getMediaDetails(message) {
    const content = unwrapMessage(message);

    for (const [key, value] of Object.entries(content)) {
        if (!value || typeof value !== "object") continue;

        if (key === "imageMessage") {
            return {
                type: "image",
                mime: value.mimetype || "image/jpeg",
                extension: "jpg"
            };
        }

        if (key === "videoMessage") {
            return {
                type: "video",
                mime: value.mimetype || "video/mp4",
                extension: "mp4"
            };
        }

        if (key === "audioMessage") {
            return {
                type: "audio",
                mime: value.mimetype || "audio/ogg",
                extension: "ogg"
            };
        }

        if (key === "stickerMessage") {
            return {
                type: "sticker",
                mime: "image/webp",
                extension: "webp"
            };
        }

        if (key === "documentMessage") {
            const mime = value.mimetype || "";
            const filename = value.fileName || "";
            const extension =
                path.extname(filename).replace(".", "").toLowerCase();

            if (mime.startsWith("image/")) {
                return {
                    type: "image",
                    mime,
                    extension: extension || "jpg"
                };
            }

            if (mime.startsWith("video/")) {
                return {
                    type: "video",
                    mime,
                    extension: extension || "mp4"
                };
            }

            if (mime.startsWith("audio/")) {
                return {
                    type: "audio",
                    mime,
                    extension: extension || "ogg"
                };
            }
        }
    }

    return null;
}

export const urlPlugin = {
    name: "url",
    aliases: [],
    category: "TOOLS",
    description: "Upload replied media and generate a public URL.",

    async execute(sock, message) {
        const jid = message.key.remoteJid;
        const context =
            message.message?.extendedTextMessage?.contextInfo;

        if (!context?.quotedMessage || !context?.stanzaId) {
            return sock.sendMessage(jid, {
                text: "Reply to an image, video, audio or sticker with .url"
            }, { quoted: message });
        }

        if (!SPIDER_API_KEY) {
            return sock.sendMessage(jid, {
                text: "SPIDER-API key is not configured."
            }, { quoted: message });
        }

        const details = getMediaDetails(context.quotedMessage);

        if (!details) {
            return sock.sendMessage(jid, {
                text: "Unsupported media. Reply to an image, video, audio or sticker."
            }, { quoted: message });
        }

        const quotedKey = {
            remoteJid: jid,
            id: context.stanzaId,
            fromMe: !context.participant,
            ...(context.participant
                ? { participant: context.participant }
                : {})
        };

        const tempDir = await fs.mkdtemp(
            path.join(os.tmpdir(), "spider-url-")
        );

        const inputPath = path.join(
            tempDir,
            \`input.\${details.extension}\`
        );

        const outputPath = path.join(tempDir, "output.mp4");

        try {
            const mediaBuffer = await downloadMediaMessage(
                {
                    key: quotedKey,
                    message: context.quotedMessage
                },
                "buffer",
                {},
                {
                    reuploadRequest: sock.updateMediaMessage
                }
            );

            if (!mediaBuffer?.length) {
                throw new Error("Could not download the quoted media.");
            }

            await fs.writeFile(inputPath, mediaBuffer);

            let uploadBuffer;
            let uploadMime;
            let uploadFilename;

            if (details.type === "image") {
                const imageExtensions = {
                    "image/jpeg": "jpg",
                    "image/png": "png",
                    "image/webp": "webp"
                };

                const extension = imageExtensions[details.mime];

                if (!extension) {
                    throw new Error("Only JPG, PNG and WEBP images are supported.");
                }

                uploadBuffer = mediaBuffer;
                uploadMime = details.mime;
                uploadFilename = \`image.\${extension}\`;

            } else if (details.type === "audio") {
                await runFFmpeg([
                    "-f", "lavfi",
                    "-i", "color=c=black:s=640x360:r=25",
                    "-i", inputPath,
                    "-map", "0:v:0",
                    "-map", "1:a:0",
                    "-c:v", "libx264",
                    "-preset", "ultrafast",
                    "-pix_fmt", "yuv420p",
                    "-c:a", "aac",
                    "-b:a", "128k",
                    "-shortest",
                    "-movflags", "+faststart",
                    "-y", outputPath
                ]);

                uploadBuffer = await fs.readFile(outputPath);
                uploadMime = "video/mp4";
                uploadFilename = "audio.mp4";

            } else if (details.type === "sticker") {
                await runFFmpeg([
                    "-stream_loop", "-1",
                    "-i", inputPath,
                    "-t", "3",
                    "-vf",
                    "scale=640:640:force_original_aspect_ratio=decrease," +
                    "pad=640:640:(ow-iw)/2:(oh-ih)/2:color=black,fps=25",
                    "-an",
                    "-c:v", "libx264",
                    "-preset", "ultrafast",
                    "-pix_fmt", "yuv420p",
                    "-movflags", "+faststart",
                    "-y", outputPath
                ]);

                uploadBuffer = await fs.readFile(outputPath);
                uploadMime = "video/mp4";
                uploadFilename = "sticker.mp4";

            } else {
                await runFFmpeg([
                    "-i", inputPath,
                    "-map", "0:v:0",
                    "-map", "0:a?",
                    "-c:v", "libx264",
                    "-preset", "ultrafast",
                    "-crf", "23",
                    "-pix_fmt", "yuv420p",
                    "-c:a", "aac",
                    "-b:a", "128k",
                    "-movflags", "+faststart",
                    "-y", outputPath
                ]);

                uploadBuffer = await fs.readFile(outputPath);
                uploadMime = "video/mp4";
                uploadFilename = "video.mp4";
            }

            const form = new FormData();

            form.append(
                "media",
                new Blob([uploadBuffer], { type: uploadMime }),
                uploadFilename
            );

            form.append("kind", "video");

            const response = await fetch(
                \`\${SPIDER_API_URL}/api/url/upload\`,
                {
                    method: "POST",
                    headers: {
                        "x-api-key": SPIDER_API_KEY
                    },
                    body: form,
                    signal: AbortSignal.timeout(180000)
                }
            );

            let result;
            try {
                result = await response.json();
            } catch {
                throw new Error("SPIDER-API returned an invalid response.");
            }

            if (!response.ok || !result.status || !result.url) {
                throw new Error(
                    result.error || \`Upload failed (\${response.status}).\`
                );
            }

            await sock.sendMessage(jid, {
                text: result.url
            }, { quoted: message });

        } catch (error) {
            console.error("[SPIDER-MD URL]", error);

            await sock.sendMessage(jid, {
                text: \`URL upload failed: \${error.message}\`
            }, { quoted: message });

        } finally {
            await fs.rm(tempDir, {
                recursive: true,
                force: true
            });
        }
    }
};