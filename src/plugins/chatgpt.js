import { config } from "../config.js";

const API_URL = "https://api.openai.com/v1/responses";
const DEFAULT_MODEL = "gpt-4.1-mini";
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

function extractResponse(data) {
    if (typeof data?.output_text === "string" && data.output_text.trim()) {
        return data.output_text.trim();
    }

    const parts = [];
    for (const item of data?.output || []) {
        if (item?.type !== "message" || item?.role !== "assistant") continue;
        for (const part of item.content || []) {
            if (part?.type === "output_text" && typeof part.text === "string") {
                parts.push(part.text);
            }
        }
    }
    return parts.join("\n").trim();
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
    description: "Ask ChatGPT a question or reply to a message with a prompt",

    async execute(sock, message, args) {
        const jid = message.key.remoteJid;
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
                `Example: ${config.prefix}chatgpt create a simple HTML page\n` +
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

        const apiKey = String(process.env.OPENAI_API_KEY || "").trim();
        if (!apiKey) {
            await sendText(
                sock,
                message,
                "ChatGPT is not configured yet. The bot owner must add the OPENAI_API_KEY environment variable to the SPIDER-MD service."
            );
            return;
        }

        const model = String(process.env.OPENAI_MODEL || DEFAULT_MODEL).trim();
        try {
            const response = await fetch(API_URL, {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    model,
                    input: prompt,
                    max_output_tokens: 1200
                }),
                signal: AbortSignal.timeout(60000)
            });

            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                const detail = data?.error?.message;
                console.error(
                    "[SPIDER-MD ChatGPT] API request failed:",
                    response.status,
                    detail || "No error detail returned"
                );
                if (response.status === 401 || response.status === 403) {
                    await sendText(sock, message, "ChatGPT authentication failed. The bot owner needs to check the OpenAI API key and account access.");
                    return;
                }
                if (response.status === 429) {
                    await sendText(sock, message, "ChatGPT is temporarily rate-limited or the API quota is unavailable. Please try again later.");
                    return;
                }
                await sendText(sock, message, "ChatGPT could not complete the request right now. Please try again later.");
                return;
            }

            const answer = extractResponse(data);
            if (!answer) {
                await sendText(sock, message, "ChatGPT returned an empty response. Please try a different prompt.");
                return;
            }

            const output = answer.length > MAX_REPLY_LENGTH
                ? `${answer.slice(0, MAX_REPLY_LENGTH - 40)}\n\n_Response shortened to fit WhatsApp._`
                : answer;

            await sendText(sock, message, output);
        } catch (error) {
            console.error(
                "[SPIDER-MD ChatGPT] Request failed:",
                error?.name || "Error",
                error?.message || error
            );
            await sendText(
                sock,
                message,
                error?.name === "TimeoutError" || error?.name === "AbortError"
                    ? "ChatGPT took too long to respond. Please try again."
                    : "ChatGPT is temporarily unavailable. Please try again later."
            );
        }
    }
};
