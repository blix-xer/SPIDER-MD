import { randomUUID } from "node:crypto";

const BASE_URL = "https://android.chat.openai.com";
const USER_AGENT = "ChatGPT/1.2026.181 (Android 16; Neo/1.0; build 2222222)";
const TIMEOUT_MS = 60000;

function baseHeaders(deviceId) {
    return {
        "User-Agent": USER_AGENT,
        "OAI-Package-Name": "com.openai.chatgpt",
        "OAI-Client-Type": "android",
        "OAI-Device-Id": deviceId,
        "Accept-Language": "id-ID,in;q=0.9",
        "X-Device-Tier": "upper_mid",
        "ChatGPT-Residency-Region": "Asia/Makassar"
    };
}

async function readError(response) {
    let body = "";
    try {
        body = await response.text();
    } catch {}
    return `ChatGPT request failed (HTTP ${response.status})${body ? `: ${body.slice(0, 500)}` : ""}`;
}

async function createAnonymousSession(deviceId) {
    const response = await fetch(
        `${BASE_URL}/backend-anon/sentinel/chat-requirements`,
        {
            method: "POST",
            headers: {
                ...baseHeaders(deviceId),
                "X-OpenAI-Target-Path": "/backend-anon/sentinel/chat-requirements",
                "ChatGPT-Account-Id": "none",
                "Accept": "application/json",
                "Content-Type": "application/json"
            },
            body: "{}",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        }
    );

    if (!response.ok) throw new Error(await readError(response));

    const cookieParts = typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie") || ""];
    const cookies = cookieParts
        .map(value => String(value).split(";")[0].trim())
        .filter(Boolean);
    const payload = await response.json().catch(() => ({}));

    if (payload?.token && !cookies.some(value => value.startsWith("oai-sc="))) {
        cookies.push(`oai-sc=0${payload.token}`);
    }

    return {
        deviceId,
        cookie: cookies.join("; "),
        parentMessageId: randomUUID()
    };
}

function extractAssistantText(events) {
    let answer = "";
    let assistantMessageId = null;

    for (const event of events) {
        if (!event || typeof event !== "object") continue;
        const operation = event.o;
        const path = event.p || "";

        if (
            operation === "replace" &&
            event.v?.message?.author?.role === "assistant"
        ) {
            assistantMessageId = event.v.message.id || assistantMessageId;
            const parts = event.v.message.content?.parts;
            if (Array.isArray(parts) && typeof parts[0] === "string") {
                answer = parts[0];
            }
            continue;
        }

        if (operation === "append" && typeof event.v === "string") {
            if (String(path).includes("/message/content/parts/")) {
                answer += event.v;
            }
            continue;
        }

        if (operation === "append" && Array.isArray(event.v)) {
            for (const patch of event.v) {
                if (
                    patch?.o === "append" &&
                    typeof patch.v === "string" &&
                    String(patch.p || "").includes("/message/content/parts/")
                ) {
                    answer += patch.v;
                } else if (
                    patch?.o === "replace" &&
                    patch.v?.message?.author?.role === "assistant"
                ) {
                    assistantMessageId = patch.v.message.id || assistantMessageId;
                    const parts = patch.v.message.content?.parts;
                    if (Array.isArray(parts) && typeof parts[0] === "string") {
                        answer = parts[0];
                    }
                }
            }
        }
    }

    return { answer, assistantMessageId };
}

async function readSse(response) {
    if (!response.body) throw new Error("ChatGPT returned an empty response stream.");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const events = [];

    while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";

        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const data = trimmed.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            try {
                events.push(JSON.parse(data));
            } catch {}
        }
    }

    if (buffer.trim().startsWith("data:")) {
        const data = buffer.trim().slice(5).trim();
        if (data && data !== "[DONE]") {
            try {
                events.push(JSON.parse(data));
            } catch {}
        }
    }

    return extractAssistantText(events).answer.trim();
}

export async function askSpiderChatGPT(prompt) {
    const deviceId = randomUUID();
    const session = await createAnonymousSession(deviceId);
    const messageId = randomUUID();

    const response = await fetch(
        `${BASE_URL}/backend-anon/conversation`,
        {
            method: "POST",
            headers: {
                ...baseHeaders(session.deviceId),
                "X-OpenAI-Target-Path": "/backend-anon/conversation",
                "ChatGPT-Account-Id": "none",
                "Content-Type": "application/json",
                "Accept": "text/event-stream",
                "Cookie": session.cookie,
                "X-Sentinel-Payload": JSON.stringify({
                    bot_token: {
                        failure_reason: "no_constraint",
                        failure_detail: "auto"
                    }
                })
            },
            body: JSON.stringify({
                action: "next",
                messages: [{
                    id: messageId,
                    author: { role: "user" },
                    content: { content_type: "text", parts: [prompt] },
                    status: "finished_successfully",
                    recipient: "all"
                }],
                model: "default",
                history_and_training_disabled: false,
                fork_from_shared_post: false,
                enable_message_followups: true,
                force_use_sse: true,
                force_use_search: null,
                force_paragen: false,
                supported_encodings: ["v1"],
                supports_buffering: true,
                timezone: "Asia/Makassar",
                timezone_offset_min: -360,
                system_hints: [],
                is_onboarding_conversation: false,
                no_auth_ad_preferences: {
                    personalization_enabled: true,
                    history_enabled: true
                },
                client_prepare_state: "no_constraint",
                stream: true
            }),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        }
    );

    if (!response.ok) throw new Error(await readError(response));
    const answer = await readSse(response);
    if (!answer) throw new Error("ChatGPT returned no answer in its response stream.");
    return answer;
}
