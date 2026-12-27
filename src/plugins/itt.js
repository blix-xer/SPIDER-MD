import { downloadMediaMessage } from "@whiskeysockets/baileys";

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
        current.imageMessage?.contextInfo ||
        current.videoMessage?.contextInfo;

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

            const image = await downloadMediaMessage(
                imageMessage,
                "buffer",
                {}
            );

            if (!image?.length) {
                throw new Error("I couldn't download the replied image.");
            }
            if (image.length > 10 * 1024 * 1024) {
                throw new Error("The image is larger than the 10 MB OCR limit.");
            }

            const form = new FormData();
            form.append(
                "file",
                new Blob([image], { type: "application/octet-stream" }),
                "image"
            );
            form.append("language", "auto");
            form.append("isOverlayRequired", "false");
            form.append("OCREngine", "2");
            form.append("scale", "true");

            const response = await fetch(
                "https://api.ocr.space/parse/image",
                {
                    method: "POST",
                    headers: { apikey: process.env.OCR_SPACE_API_KEY || "helloworld" },
                    body: form,
                    signal: AbortSignal.timeout(90000)
                }
            );

            if (!response.ok) {
                throw new Error(`OCR service returned HTTP ${response.status}.`);
            }

            const result = await response.json();
            if (result.IsErroredOnProcessing) {
                const detail = Array.isArray(result.ErrorMessage)
                    ? result.ErrorMessage.join(" ")
                    : result.ErrorMessage;
                throw new Error(detail || "The image text could not be recognized.");
            }

            const extracted = (result.ParsedResults || [])
                .map(item => item.ParsedText || "")
                .filter(Boolean)
                .join("\n")
                .trim();

            if (!extracted) {
                return reply("No readable text was found in that image.");
            }

            await reply(extracted);
        } catch (error) {
            console.error("[SPIDER-MD] ITT OCR error:", error?.message || error);
            await reply(
                "Text extraction failed. Please try another clear image.\n" +
                (error?.message || "OCR service unavailable.")
            );
        }
    }
};
