import { config } from "../config.js";
import { ChatGPTWeb } from "@etrnkz/chatgpt/web";

const MAX_PROMPT_LENGTH = 12000;
const MAX_REPLY_LENGTH = 3500;

function unwrapMessage(message) {
    let current = message || {};
    for (let i = 0; i < 8; i++) {
        const next =
            current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message ||
            current.documentWithCaptionMessage?.message;
        if (!next) break;
        current = next;
    }
    return current;
}

function getText(message) {
    const content = unwrapMessage(message);
    return String(
        content.conversation ||
        content.extendedTextMessage?.text ||
        content.imageMessage?.caption ||
        content.videoMessage?.caption ||
        content.documentMessage?.caption ||
        ""
    ).trim();
}

function getQuotedMessage(message) {
    const content = unwrapMessage(message?.message);
    const context =
        content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo ||
        content.buttonsResponseMessage?.contextInfo ||
        content.listResponseMessage?.contextInfo;
    return context?.quotedMessage || null;
}

async function sendText(sock, message, text) {
    return sock.sendMessage(
        message.key.remoteJid,
        { text },
        { quoted: message }
    );
}

export const chatgpt = {
    name: "chatgpt",
    aliases: ["gpt"],
    category: "AI",
    description: "Ask ChatGPT without an API key",

    async execute(sock, message, args = []) {
        const promptText = args.join(" ").trim();
        const quotedText = getText(getQuotedMessage(message));

        let prompt = promptText || quotedText;
        if (promptText && quotedText) {
            prompt = `${promptText}\n\nContext from the replied message:\n${quotedText}`;
        }

        if (!prompt) {
            await sendText(
                sock,
                message,
                `_*CHATGPT PROMPT REQUIRED*_\n\n` +
                `Example: ${config.prefix}chatgpt explain quantum computing\n` +
                `Or reply to a text message with: ${config.prefix}chatgpt summarize this`
            );
            return;
        }

        if (prompt.length > MAX_PROMPT_LENGTH) {
            await sendText(
                sock,
                message,
                "Your prompt is too long. Please keep it under 12,000 characters."
            );
            return;
        }

        try {
            // Anonymous ChatGPT web access: no OpenAI API key or login cookies.
            // A fresh client per command prevents conversation context leaking
            // between different WhatsApp chats or users.
            const client = new ChatGPTWeb({
                maxRetries: 2,
                timeout: 45000
            });
            const answer = await client.ask(prompt);

            if (typeof answer !== "string" || !answer.trim()) {
                await sendText(
                    sock,
                    message,
                    "ChatGPT returned an empty response. Please try again."
                );
                return;
            }

            const cleanAnswer = answer.trim();
            const output = cleanAnswer.length > MAX_REPLY_LENGTH
                ? `${cleanAnswer.slice(0, MAX_REPLY_LENGTH - 40)}\n\n_Response shortened to fit WhatsApp._`
                : cleanAnswer;

            await sendText(sock, message, output);
        } catch (error) {
            console.error(
                "[SPIDER-MD ChatGPT] Anonymous request failed:",
                error?.message || error
            );

            const detail = String(error?.message || "").toLowerCase();
            let reply = "ChatGPT is temporarily unavailable. Please try again later.";

            if (
                detail.includes("cloudflare") ||
                detail.includes("unusual activity") ||
                detail.includes("403") ||
                detail.includes("429")
            ) {
                reply = "ChatGPT is temporarily limiting anonymous requests from this server. Please wait a little and try again.";
            } else if (
                detail.includes("timeout") ||
                detail.includes("aborted")
            ) {
                reply = "ChatGPT took too long to respond. Please try again.";
            }

            await sendText(sock, message, reply);
        }
    }
};
