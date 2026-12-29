const API_URL = "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions";
const MODEL = "Qwen3.5-397B-A17B";
const REQUEST_TIMEOUT_MS = 45000;
const MIN_REQUEST_INTERVAL_MS = 30000;
let nextAllowedAt = 0;

export class AIRequestError extends Error {
    constructor(message, options = {}) {
        super(message);
        this.name = "AIRequestError";
        this.status = options.status || 0;
        this.retryAfterMs = options.retryAfterMs || 0;
    }
}

export async function askSpiderAI(messages) {
    const now = Date.now();
    if (now < nextAllowedAt) {
        throw new AIRequestError("The anonymous AI service is limited to two requests per minute from this server.", {
            status: 429, retryAfterMs: nextAllowedAt - now
        });
    }
    nextAllowedAt = now + MIN_REQUEST_INTERVAL_MS;

    let response;
    try {
        response = await fetch(API_URL, {
            method: "POST",
            headers: { "Accept": "application/json", "Content-Type": "application/json" },
            body: JSON.stringify({ model: MODEL, messages, temperature: 0.65, max_tokens: 1200, stream: false }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
    } catch (error) {
        const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
        throw new AIRequestError(timedOut ? "The AI service request timed out." : "Could not connect to the AI service.");
    }

    if (!response.ok) {
        const body = await response.text().catch(() => "");
        const retryHeader = Number(response.headers.get("retry-after"));
        const retryAfterMs = Number.isFinite(retryHeader) && retryHeader > 0
            ? retryHeader * 1000
            : response.status === 429 ? 60000 : 0;
        throw new AIRequestError(
            response.status === 429
                ? "The free AI service is busy. Please wait before trying again."
                : `The AI service returned HTTP ${response.status}.${body ? ` ${body.slice(0, 180)}` : ""}`,
            { status: response.status, retryAfterMs }
        );
    }

    const payload = await response.json().catch(() => null);
    const content = payload?.choices?.[0]?.message?.content;
    const answer = typeof content === "string" ? content.trim()
        : Array.isArray(content) ? content.map(part => typeof part?.text === "string" ? part.text : "").join("").trim()
        : "";
    if (!answer) throw new AIRequestError("The AI service returned an empty response.");
    return answer;
}
