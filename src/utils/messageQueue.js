const MAX_CONCURRENT_CHATS = 2;
const MAX_PENDING_PER_CHAT = 50;
const MAX_PENDING_GLOBAL = 200;

const MAX_SEEN_MESSAGES = 10000;
const SEEN_MESSAGE_TTL = 10 * 60 * 1000;

export function createMessageQueue({
    isActive,
    processMessage,
    onError,
    onOverflow
}) {
    const chats = new Map();
    const seenMessages = new Map();

    let activeCount = 0;
    let pendingCount = 0;
    let closed = false;

    function pruneSeenMessages() {
        const now = Date.now();

        for (const [id, timestamp] of seenMessages) {
            if (now - timestamp > SEEN_MESSAGE_TTL) {
                seenMessages.delete(id);
            }
        }

        while (seenMessages.size > MAX_SEEN_MESSAGES) {
            const oldest = seenMessages.keys().next().value;
            seenMessages.delete(oldest);
        }
    }

    function reportError(error, details) {
        try {
            const result = onError?.(error, details);

            if (result && typeof result.catch === "function") {
                result.catch(() => {});
            }
        } catch (reportingError) {
            console.error(
                "[SPIDER-MD] Queue error reporter failed:",
                reportingError
            );
        }
    }

    function pump() {
        if (closed) return;

        while (activeCount < MAX_CONCURRENT_CHATS) {
            let selectedJid = null;
            let selectedState = null;

            for (const [jid, state] of chats) {
                if (!state.running && state.items.length > 0) {
                    selectedJid = jid;
                    selectedState = state;
                    break;
                }
            }

            if (!selectedState) break;

            const item = selectedState.items.shift();

            pendingCount--;
            selectedState.running = true;
            activeCount++;

            void execute(
                selectedJid,
                selectedState,
                item
            );
        }
    }

    async function execute(jid, state, item) {
        try {
            if (closed || !isActive()) return;

            await processMessage(
                item.message,
                item.eventType
            );
        } catch (error) {
            if (item.dedupeKey) {
                seenMessages.delete(item.dedupeKey);
            }

            reportError(error, {
                jid,
                messageId: item.message?.key?.id || null,
                eventType: item.eventType
            });
        } finally {
            state.running = false;
            activeCount--;

            if (
                state.items.length === 0 &&
                !state.running
            ) {
                chats.delete(jid);
            }

            pump();
        }
    }

    function enqueue(jid, message, eventType) {
        if (closed || !isActive()) {
            return {
                accepted: false,
                reason: "inactive"
            };
        }

        if (typeof jid !== "string" || !jid) {
            return {
                accepted: false,
                reason: "invalid-jid"
            };
        }

        const messageId = message?.key?.id || "";
        const dedupeKey = messageId
            ? `${jid}:${messageId}`
            : "";

        pruneSeenMessages();

        if (dedupeKey && seenMessages.has(dedupeKey)) {
            return {
                accepted: false,
                reason: "duplicate"
            };
        }

        let state = chats.get(jid);

        if (!state) {
            state = {
                items: [],
                running: false
            };
        }

        if (state.items.length >= MAX_PENDING_PER_CHAT) {
            try {
                onOverflow?.({
                    jid,
                    messageId,
                    reason: "chat-limit",
                    pending: state.items.length
                });
            } catch (error) {
                console.error(
                    "[SPIDER-MD] Queue overflow reporter failed:",
                    error
                );
            }

            return {
                accepted: false,
                reason: "chat-limit"
            };
        }

        if (pendingCount >= MAX_PENDING_GLOBAL) {
            try {
                onOverflow?.({
                    jid,
                    messageId,
                    reason: "global-limit",
                    pending: pendingCount
                });
            } catch (error) {
                console.error(
                    "[SPIDER-MD] Queue overflow reporter failed:",
                    error
                );
            }

            return {
                accepted: false,
                reason: "global-limit"
            };
        }

        if (dedupeKey) {
            seenMessages.set(dedupeKey, Date.now());
        }

        state.items.push({
            message,
            eventType,
            dedupeKey
        });

        chats.set(jid, state);
        pendingCount++;

        pump();

        return {
            accepted: true,
            pending: pendingCount
        };
    }

    function close() {
        if (closed) return;

        closed = true;
        pendingCount = 0;

        for (const [jid, state] of chats) {
            state.items.length = 0;

            if (!state.running) {
                chats.delete(jid);
            }
        }

        seenMessages.clear();
    }

    function getStats() {
        return {
            closed,
            activeChats: activeCount,
            pendingMessages: pendingCount,
            queuedChats: chats.size,
            rememberedMessageIds: seenMessages.size,
            limits: {
                maxConcurrentChats: MAX_CONCURRENT_CHATS,
                maxPendingPerChat: MAX_PENDING_PER_CHAT,
                maxPendingGlobal: MAX_PENDING_GLOBAL
            }
        };
    }

    return {
        enqueue,
        close,
        getStats
    };
}