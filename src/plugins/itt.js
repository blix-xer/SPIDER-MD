import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const execFileAsync = promisify(execFile);
const MAX_IMAGE_SIZE = 10 * 1024 * 1024;
const MAX_TEXT_LENGTH = 60000;

function unwrap(content) {
    let current = content || {};
    for (let i = 0; i < 10; i++) {
        const wrapped =
            current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message ||
            current.documentWithCaptionMessage?.message;
        if (!wrapped) break;
        current = wrapped;
    }
    return current;
}

function findRepliedImage(message) {
    const current = unwrap(message?.message);
    const context =
        current.extendedTextMessage?.contextInfo ||
        current.imageMessage?.contextInfo;

    if (!context?.quotedMessage) return null;

    const quoted = {
        key: {
            remoteJid: message.key.remoteJid,
            id: context.stanzaId,
            participant: context.participant || context.participantAlt,
            fromMe: false
        },
        message: context.quotedMessage
    };

    return unwrap(quoted.message).imageMessage ? quoted : null;
}

function getImageExtension(mimetype = "") {
    const type = mimetype.toLowerCase().split(";")[0].trim();
    const extensions = {
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp",
        "image/tiff": ".tiff",
        "image/bmp": ".bmp",
        "image/gif": ".gif"
    };
    return extensions[type] || ".img";
}

async function extractText(imageMessage) {
    const image = await downloadMediaMessage(imageMessage, "buffer", {});
    if (!image?.length) {
        throw new Error("I couldn't download the replied image.");
    }
    if (image.length > MAX_IMAGE_SIZE) {
        throw new Error("The image is larger than the 10 MB limit.");
    }

    const directory = await mkdtemp(path.join(tmpdir(), "spider-itt-"));
    const imagePath = path.join(
        directory,
        `image${getImageExtension(imageMessage.message?.imageMessage?.mimetype)}`
    );

    try {
        await writeFile(imagePath, image, { flag: "wx", mode: 0o600 });
        const { stdout } = await execFileAsync(
            "tesseract",
            [imagePath, "stdout", "-l", "eng+hin+mal", "--psm", "3"],
            {
                timeout: 60000,
                maxBuffer: 2 * 1024 * 1024,
                windowsHide: true
            }
        );
        return String(stdout || "").replace(/\r\n/g, "\n").trim();
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

export const itt = {
    name: "itt",
    aliases: [],
    category: "TOOLS",
    description: "Extract text from a replied image",

    async execute(sock, message) {
        const jid = message.key.remoteJid;
        const reply = text =>
            sock.sendMessage(jid, { text }, { quoted: message });

        try {
            const imageMessage = findRepliedImage(message);
            if (!imageMessage) {
                return reply("Reply to an image with .itt to extract its text.");
            }

            const extracted = await extractText(imageMessage);
            if (!extracted) {
                return reply("No readable text was found in that image.");
            }

            await reply(
                extracted.length > MAX_TEXT_LENGTH
                    ? extracted.slice(0, MAX_TEXT_LENGTH) + "\n\n[Text truncated]"
                    : extracted
            );
        } catch (error) {
            console.error("[SPIDER-MD] ITT OCR error:", error?.message || error);
            await reply(
                "Text extraction failed. Please try another clear image.\n" +
                (error?.message || "Local OCR is unavailable.")
            );
        }
    }
};
