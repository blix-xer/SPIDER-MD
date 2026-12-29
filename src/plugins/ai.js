import { getChatSetting, setChatSetting } from "../database/index.js";
import { askSpiderAI, AIRequestError } from "../utils/aiInference.js";

const MAX_PROMPT_LENGTH = 6000;
const MAX_REPLY_LENGTH = 3500;
const MAX_HISTORY_MESSAGES = 10;
const HISTORY_SETTING = "ai_history";

function unwrapMessage(message) {
    let current = message || {};
    for (let i = 0; i < 8; i++) {
        const next = current.ephemeralMessage?.message ||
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
    return String(content.conversation || content.extendedTextMessage?.text ||
        content.imageMessage?.caption || content.videoMessage?.caption ||
        content.documentMessage?.caption || "").trim();
}

function getQuotedText(message) {
    const content = unwrapMessage(message?.message);
    const context = content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo || content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo;
    return getText(context?.quotedMessage);
}

function getUserKey(message) {
    const key = message?.key || {};
    return String(key.participant || key.participantAlt || key.remoteJid || "").trim();
}

async function sendText(sock, message, text) {
    return sock.sendMessage(message.key.remoteJid, { text }, { quoted: message });
}

function cleanHistory(value) {
    if (!Array.isArray(value)) return [];
    return value.filter(item => item &&
        (item.role === "user" || item.role === "assistant") &&
        typeof item.content === "string")
        .slice(-MAX_HISTORY_MESSAGES)
        .map(item => ({ role: item.role, content: item.content.slice(0, MAX_PROMPT_LENGTH) }));
}

export const ai = {
    name: "ai",
    aliases: [],
    category: "AI",
    description: "Chat with AI and keep separate conversation history for each user",

    async execute(sock, message, args = []) {
        const userKey = getUserKey(message);
        if (!userKey) {
            await sendText(sock, message, "I couldn't identify your WhatsApp account for AI history.");
            return;
        }

        const action = String(args[0] || "").toLowerCase();
        if (action === "reset" || action === "clear") {
            await setChatSetting(userKey, HISTORY_SETTING, []);
            await sendText(sock, message, "Your AI conversation history has been cleared.");
            return;
        }

        const savedHistory = cleanHistory(await getChatSetting(userKey, HISTORY_SETTING));
        if (action === "history") {
            const turns = savedHistory.filter(item => item.role === "user").length;
            await sendText(sock, message,
                "Your AI history is saved. Recent messages kept: " + savedHistory.length +
                " (" + turns + " user prompts).\nUse .ai reset to clear it.");
            return;
        }

        const promptText = args.join(" ").trim();
        const quotedText = getQuotedText(message);
        let prompt = promptText || quotedText;
        if (promptText && quotedText) {
            prompt = promptText + "\n\nContext from the replied message:\n" + quotedText;
        }
        if (!prompt) {
            await sendText(sock, message,
                "_*AI PROMPT REQUIRED*_\n\n" +
                "Example: .ai explain how solar panels work\n" +
                "Reply to a text message with .ai to ask about it.\n\n" +
                ".ai history — check saved history\n.ai reset — clear your history");
            return;
        }
        if (prompt.length > MAX_PROMPT_LENGTH) {
            await sendText(sock, message, "Your prompt is too long. Please keep it under 6,000 characters.");
            return;
        }

        const messages = [{
            role: "system",
            content: "You are SPIDER-MD AI, a helpful, accurate assistant. Answer clearly and concisely. Do not claim live web access or current information unless the user supplies it. If uncertain, say so. Keep answers appropriate and safe."
        }, ...savedHistory, { role: "user", content: prompt }];

        try {
            const answer = await askSpiderAI(messages);
            const output = answer.length > MAX_REPLY_LENGTH
                ? answer.slice(0, MAX_REPLY_LENGTH - 42) + "\n\n_Reply shortened to fit WhatsApp._"
                : answer;
            const updatedHistory = [...savedHistory,
                { role: "user", content: prompt },
                { role: "assistant", content: answer }
            ].slice(-MAX_HISTORY_MESSAGES);
            await setChatSetting(userKey, HISTORY_SETTING, updatedHistory);
            await sendText(sock, message, output);
        } catch (error) {
            console.error("[SPIDER-MD AI] Request failed:", error?.message || error);
            if (error instanceof AIRequestError && error.status === 429) {
                const waitSeconds = Math.max(1, Math.ceil((error.retryAfterMs || 60000) / 1000));
                await sendText(sock, message, "The free AI service is rate-limited. Please try again in about " + waitSeconds + " seconds.");
            } else if (error instanceof AIRequestError && /timed out/i.test(error.message)) {
                await sendText(sock, message, "The AI service took too long to respond. Please try again later.");
            } else {
                await sendText(sock, message, "The AI service is temporarily unavailable. Your conversation history has not been changed. Please try again later.");
            }
        }
    }
};
