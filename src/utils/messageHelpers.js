const botSentMessageIds = new Set();
const replySessions = new Map();
const chatQueues = new Map();

const REPLY_SESSION_TTL_MS = 30 * 60 * 1000;

export function trackBotMessage(sent) {
    const id = sent?.key?.id;

    if (!id) return sent;

    botSentMessageIds.add(id);

    while (botSentMessageIds.size > 500) {
        botSentMessageIds.delete(
            botSentMessageIds.values().next().value
        );
    }

    return sent;
}

export function isBotSentMessage(id) {
    return Boolean(id && botSentMessageIds.has(id));
}

function pruneReplySessions() {
    const now = Date.now();

    for (const [key, entry] of replySessions) {
        if (now - entry.createdAt > REPLY_SESSION_TTL_MS) {
            replySessions.delete(key);
        }
    }

    while (replySessions.size > 300) {
        replySessions.delete(
            replySessions.keys().next().value
        );
    }
}

export function setReplySession(jid, messageId, data) {
    if (!jid || !messageId || !data) return;

    pruneReplySessions();

    replySessions.set(`${jid}:${messageId}`, {
        ...data,
        createdAt: Date.now()
    });
}

export function getReplySession(jid, messageId) {
    if (!jid || !messageId) return null;

    pruneReplySessions();

    return replySessions.get(`${jid}:${messageId}`) || null;
}

export function hasReplySession(jid, messageId) {
    return Boolean(getReplySession(jid, messageId));
}

export function deleteReplySession(jid, messageId) {
    if (!jid || !messageId) return;

    replySessions.delete(`${jid}:${messageId}`);
}

/* =========================================================
   MESSAGE QUEUE
========================================================= */

const MAX_PENDING_PER_CHAT = 100;
const MAX_PENDING_GLOBAL = 500;
const MAX_SEEN_MESSAGES = 3000;

const MESSAGE_DEDUPE_TTL_MS = 10 * 60 * 1000;
const QUEUE_WARNING_MS = 30 * 1000;

let totalPendingMessages = 0;

const seenMessages = new Map();

function pruneSeenMessages() {
    const cutoff = Date.now() - MESSAGE_DEDUPE_TTL_MS;

    for (const [id, timestamp] of seenMessages) {
        if (timestamp < cutoff) {
            seenMessages.delete(id);
        } else {
            break;
        }
    }

    while (seenMessages.size > MAX_SEEN_MESSAGES) {
        seenMessages.delete(
            seenMessages.keys().next().value
        );
    }
}

function removeSeenMessage(messageKey) {
    if (messageKey) {
        seenMessages.delete(messageKey);
    }
}

function cleanupQueue(key, state) {
    if (
        state.pending === 0 &&
        chatQueues.get(key) === state
    ) {
        chatQueues.delete(key);
    }
}

export function runInChatQueue(jid, task, messageId = "") {
    if (typeof task !== "function") {
        return Promise.reject(
            new TypeError("Queue task must be a function.")
        );
    }

    const key = jid || "_global";

    const messageKey = messageId
        ? `${key}:${messageId}`
        : "";

    if (messageKey) {
        pruneSeenMessages();

        if (seenMessages.has(messageKey)) {
            return Promise.resolve(false);
        }
    }

    let state = chatQueues.get(key);

    if (!state) {
        state = {
            tail: Promise.resolve(),
            pending: 0,
            running: false
        };
    }

    if (state.pending >= MAX_PENDING_PER_CHAT) {
        return Promise.reject(
            new Error(
                `Chat queue limit reached (${MAX_PENDING_PER_CHAT}).`
            )
        );
    }

    if (totalPendingMessages >= MAX_PENDING_GLOBAL) {
        return Promise.reject(
            new Error(
                `Global message queue limit reached (${MAX_PENDING_GLOBAL}).`
            )
        );
    }

    if (messageKey) {
        seenMessages.set(messageKey, Date.now());
    }

    state.pending += 1;
    totalPendingMessages += 1;

    chatQueues.set(key, state);

    const execute = async () => {
        state.running = true;

        const startedAt = Date.now();

        const warningTimer = setTimeout(() => {
            console.warn(
                `[SPIDER-MD] Queue task running longer than ${QUEUE_WARNING_MS / 1000}s for ${key}.`
            );
        }, QUEUE_WARNING_MS);

        try {
            return await task();
        } catch (error) {
            if (messageKey) {
                removeSeenMessage(messageKey);
            }

            throw error;
        } finally {
            clearTimeout(warningTimer);

            state.running = false;

            const duration = Date.now() - startedAt;

            if (duration >= QUEUE_WARNING_MS) {
                console.warn(
                    `[SPIDER-MD] Queue task completed for ${key} after ${Math.ceil(duration / 1000)}s.`
                );
            }
        }
    };

    const result = state.tail.then(execute);

    const settled = result
        .catch(() => {})
        .finally(() => {
            state.pending -= 1;
            totalPendingMessages -= 1;

            cleanupQueue(key, state);
        });

    state.tail = settled;

    return result;
}
