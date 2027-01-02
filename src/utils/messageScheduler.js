const DEFAULTS = {
    // Keep each chat FIFO while allowing more chats to execute in parallel.
    maxConcurrent: 4,
    maxPendingPerChat: 200,
    maxPendingGlobal: 1000,
    maxRememberedMessages: 10000,
    seenMessageTtl: 30 * 24 * 60 * 60 * 1000,
    yieldEvery: 10,
    maxLiveBurst: 5,
    processingTimeoutMs: 300000
};

function validateConfig(config) {
    const positiveIntegers = [
        "maxConcurrent",
        "maxPendingPerChat",
        "maxPendingGlobal",
        "maxRememberedMessages",
        "yieldEvery",
        "maxLiveBurst"
    ];

    for (const name of positiveIntegers) {
        if (
            !Number.isSafeInteger(config[name]) ||
            config[name] <= 0
        ) {
            throw new RangeError(
                `${name} must be a positive safe integer`
            );
        }
    }

    if (
        !Number.isFinite(config.seenMessageTtl) ||
        config.seenMessageTtl <= 0
    ) {
        throw new RangeError(
            "seenMessageTtl must be a positive finite number"
        );
    }

    if (
        !Number.isFinite(config.processingTimeoutMs) ||
        config.processingTimeoutMs < 0
    ) {
        throw new RangeError(
            "processingTimeoutMs must be a non-negative finite number"
        );
    }
}

export function createMessageScheduler(options = {}) {
    const config = {
        ...DEFAULTS,
        ...Object.fromEntries(
            Object.keys(DEFAULTS)
                .filter(key => options[key] !== undefined)
                .map(key => [key, options[key]])
        )
    };

    validateConfig(config);

    const {
        isActive = () => true,
        processMessage,
        onError,
        onOverflow,
        onMessageComplete,
        onStall,
        initialSeenMessages = []
    } = options;

    if (typeof processMessage !== "function") {
        throw new TypeError("processMessage must be a function");
    }

    if (typeof isActive !== "function") {
        throw new TypeError("isActive must be a function");
    }

    if (
        typeof initialSeenMessages[Symbol.iterator] !== "function"
    ) {
        throw new TypeError(
            "initialSeenMessages must be iterable"
        );
    }

    for (const [name, callback] of Object.entries({
        onError,
        onOverflow,
        onMessageComplete,
        onStall
    })) {
        if (
            callback !== undefined &&
            typeof callback !== "function"
        ) {
            throw new TypeError(`${name} must be a function`);
        }
    }

    const chats = new Map();

    const readyLiveChats = [];
    const readyBacklogChats = [];

    const seenMessages = new Map();

    let activeCount = 0;
    let pendingCount = 0;
    let closed = false;
    let pumpScheduled = false;

    let consecutiveLiveDispatches = 0;

    let completed = 0;
    let failed = 0;
    let skipped = 0;
    let duplicates = 0;
    let overflow = 0;
    let stalled = 0;

    const eventDispatchSamples = [];
    const queueWaitSamples = [];
    const processingSamples = [];
    const MAX_LATENCY_SAMPLES = 256;

    function recordLatency(samples, duration) {
        samples.push(Math.max(0, duration));
        if (samples.length > MAX_LATENCY_SAMPLES) samples.shift();
    }

    function summarizeLatency(samples) {
        if (samples.length === 0) {
            return { samples: 0, lastMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
        }

        const sorted = [...samples].sort((a, b) => a - b);
        const percentile = fraction =>
            sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];

        return {
            samples: sorted.length,
            lastMs: samples[samples.length - 1],
            p50Ms: percentile(0.50),
            p95Ms: percentile(0.95),
            maxMs: sorted[sorted.length - 1]
        };
    }

    const pendingByType = {
        notify: 0,
        append: 0,
        other: 0
    };

    function getType(eventType) {
        return eventType === "notify" || eventType === "append"
            ? eventType
            : "other";
    }

    function reportError(error, details) {
        try {
            const result = onError?.(error, details);

            if (result && typeof result.catch === "function") {
                result.catch(reportingError => {
                    console.error(
                        "[SPIDER-MD] Scheduler error reporter failed:",
                        reportingError
                    );
                });
            }
        } catch (reportingError) {
            console.error(
                "[SPIDER-MD] Scheduler error reporter failed:",
                reportingError
            );
        }
    }

    function reportOverflow(details) {
        overflow++;

        try {
            const result = onOverflow?.(details);

            if (result && typeof result.catch === "function") {
                result.catch(error => {
                    console.error(
                        "[SPIDER-MD] Scheduler overflow reporter failed:",
                        error
                    );
                });
            }
        } catch (error) {
            console.error(
                "[SPIDER-MD] Scheduler overflow reporter failed:",
                error
            );
        }
    }

    function reportStall(details) {
        stalled++;

        if (!onStall) {
            console.warn(
                "[SPIDER-MD] Message processing is taking unusually long:",
                details
            );
            return;
        }

        try {
            const result = onStall(details);

            if (result && typeof result.catch === "function") {
                result.catch(error => {
                    console.error(
                        "[SPIDER-MD] Scheduler stall reporter failed:",
                        error
                    );
                });
            }
        } catch (error) {
            console.error(
                "[SPIDER-MD] Scheduler stall reporter failed:",
                error
            );
        }
    }

    function pruneSeenMessages() {
        const now = Date.now();

        while (seenMessages.size > 0) {
            const oldest = seenMessages.entries().next().value;

            if (
                !oldest ||
                now - oldest[1] <= config.seenMessageTtl
            ) {
                break;
            }

            seenMessages.delete(oldest[0]);
        }

        while (
            seenMessages.size > config.maxRememberedMessages
        ) {
            const oldestKey = seenMessages.keys().next().value;
            seenMessages.delete(oldestKey);
        }
    }

    for (const entry of initialSeenMessages) {
        if (
            typeof entry?.key === "string" &&
            entry.key &&
            Number.isFinite(entry.timestamp)
        ) {
            seenMessages.set(entry.key, entry.timestamp);
        }
    }

    pruneSeenMessages();

    function makeReady(jid, state) {
        if (
            closed ||
            state.running ||
            state.ready ||
            state.items.length === 0
        ) {
            return;
        }

        state.ready = true;

        const firstItem = state.items[0];

        if (firstItem.type === "append") {
            readyBacklogChats.push(jid);
        } else {
            readyLiveChats.push(jid);
        }
    }

    function schedulePump() {
        if (closed || pumpScheduled) return;

        pumpScheduled = true;

        setImmediate(() => {
            pumpScheduled = false;
            pump();
        });
    }

    function pump() {
        if (closed) return;

        let dispatched = 0;

        while (
            activeCount < config.maxConcurrent &&
            (
                readyLiveChats.length > 0 ||
                readyBacklogChats.length > 0
            ) &&
            dispatched < config.yieldEvery
        ) {
            const backlogWaiting =
                readyBacklogChats.length > 0;

            const useBacklog =
                backlogWaiting &&
                (
                    readyLiveChats.length === 0 ||
                    consecutiveLiveDispatches >= config.maxLiveBurst
                );

            const queue = useBacklog
                ? readyBacklogChats
                : readyLiveChats.length > 0
                    ? readyLiveChats
                    : readyBacklogChats;

            const jid = queue.shift();
            const state = chats.get(jid);

            if (!state) continue;

            state.ready = false;

            if (state.running || state.items.length === 0) {
                continue;
            }

            if (useBacklog) {
                consecutiveLiveDispatches = 0;
            } else if (backlogWaiting) {
                consecutiveLiveDispatches++;
            } else {
                consecutiveLiveDispatches = 0;
            }

            const item = state.items.shift();

            pendingCount--;
            pendingByType[item.type]--;

            state.running = true;
            activeCount++;
            dispatched++;

            void execute(jid, state, item);
        }

        if (
            (
                readyLiveChats.length > 0 ||
                readyBacklogChats.length > 0
            ) &&
            activeCount < config.maxConcurrent
        ) {
            schedulePump();
        }
    }

    async function execute(jid, state, item) {
        let watchdog = null;
        let stage = "process-message";
        const startedAt = Date.now();
        const eventDispatchMs = Math.max(0, startedAt - item.receivedAt);
        const queueWaitMs = Math.max(0, startedAt - item.queuedAt);
        recordLatency(eventDispatchSamples, eventDispatchMs);
        recordLatency(queueWaitSamples, queueWaitMs);

        try {
            if (closed || !isActive()) {
                skipped++;
                return;
            }

            if (config.processingTimeoutMs > 0) {
                watchdog = setTimeout(() => {
                    if (closed) return;

                    reportStall({
                        jid,
                        messageId: item.message?.key?.id || null,
                        eventType: item.eventType,
                        stage,
                        elapsedMs: Date.now() - startedAt,
                        timeoutMs: config.processingTimeoutMs
                    });
                }, config.processingTimeoutMs);

                watchdog.unref?.();
            }

            const processingResult = await processMessage(
                item.message,
                item.eventType
            );

            if (processingResult === false && item.dedupeKey) {
                seenMessages.delete(item.dedupeKey);
            }

            if (
                processingResult !== false &&
                item.dedupeKey &&
                typeof onMessageComplete === "function"
            ) {
                stage = "persist-completion";

                try {
                    await onMessageComplete(
                        item.dedupeKey,
                        Date.now()
                    );
                } catch (error) {
                    reportError(error, {
                        jid,
                        messageId: item.message?.key?.id || null,
                        eventType: item.eventType,
                        stage: "persist-completion"
                    });
                }
            }

            completed++;
        } catch (error) {
            failed++;

            if (item.dedupeKey) {
                seenMessages.delete(item.dedupeKey);
            }

            reportError(error, {
                jid,
                messageId: item.message?.key?.id || null,
                eventType: item.eventType,
                stage
            });
        } finally {
            if (watchdog) {
                clearTimeout(watchdog);
            }

            recordLatency(processingSamples, Date.now() - startedAt);

            state.running = false;
            activeCount--;

            if (closed || state.items.length === 0) {
                chats.delete(jid);
            } else {
                makeReady(jid, state);
            }

            schedulePump();
        }
    }

    function enqueue(jid, message, eventType = "unknown", receivedAt = Date.now()) {
        if (closed || !isActive()) {
            return { accepted: false, reason: "inactive" };
        }

        if (typeof jid !== "string" || !jid) {
            return { accepted: false, reason: "invalid-jid" };
        }

        if (!Number.isFinite(receivedAt)) {
            receivedAt = Date.now();
        }

        const messageId = message?.key?.id || "";
        const dedupeKey = messageId
            ? `${jid}:${messageId}`
            : "";

        pruneSeenMessages();

        if (dedupeKey && seenMessages.has(dedupeKey)) {
            duplicates++;

            return {
                accepted: false,
                reason: "duplicate"
            };
        }

        let state = chats.get(jid);

        if (!state) {
            state = {
                items: [],
                running: false,
                ready: false
            };
        }

        if (state.items.length >= config.maxPendingPerChat) {
            reportOverflow({
                jid,
                messageId,
                reason: "chat-limit",
                pending: state.items.length
            });

            return {
                accepted: false,
                reason: "chat-limit"
            };
        }

        if (pendingCount >= config.maxPendingGlobal) {
            reportOverflow({
                jid,
                messageId,
                reason: "global-limit",
                pending: pendingCount
            });

            return {
                accepted: false,
                reason: "global-limit"
            };
        }

        const type = getType(eventType);

        if (dedupeKey) {
            seenMessages.set(dedupeKey, Date.now());
        }

        state.items.push({
            message,
            eventType,
            type,
            dedupeKey,
            receivedAt,
            queuedAt: Date.now()
        });

        chats.set(jid, state);

        pendingCount++;
        pendingByType[type]++;

        makeReady(jid, state);
        schedulePump();

        return {
            accepted: true,
            pending: pendingCount
        };
    }

    function close() {
        if (closed) return;

        closed = true;

        readyLiveChats.length = 0;
        readyBacklogChats.length = 0;

        for (const state of chats.values()) {
            for (const item of state.items) {
                pendingByType[item.type]--;
            }

            state.items.length = 0;
            state.ready = false;
        }

        pendingCount = 0;
        seenMessages.clear();

        for (const [jid, state] of chats) {
            if (!state.running) {
                chats.delete(jid);
            }
        }
    }

    function getStats() {
        let oldestPendingAge = 0;
        const now = Date.now();

        for (const state of chats.values()) {
            for (const item of state.items) {
                oldestPendingAge = Math.max(
                    oldestPendingAge,
                    now - item.queuedAt
                );
            }
        }

        return {
            closed,
            active: activeCount,
            pending: pendingCount,
            queuedChats: chats.size,
            readyChats:
                readyLiveChats.length + readyBacklogChats.length,
            readyLiveChats: readyLiveChats.length,
            readyBacklogChats: readyBacklogChats.length,
            pendingByType: { ...pendingByType },
            oldestPendingAge,
            rememberedMessageIds: seenMessages.size,
            completed,
            failed,
            skipped,
            duplicates,
            overflow,
            stalled,
            latency: {
                eventDispatch: summarizeLatency(eventDispatchSamples),
                queueWait: summarizeLatency(queueWaitSamples),
                processing: summarizeLatency(processingSamples)
            },
            consecutiveLiveDispatches,
            limits: {
                maxConcurrent: config.maxConcurrent,
                maxPendingPerChat: config.maxPendingPerChat,
                maxPendingGlobal: config.maxPendingGlobal,
                yieldEvery: config.yieldEvery,
                maxLiveBurst: config.maxLiveBurst,
                processingTimeoutMs: config.processingTimeoutMs
            }
        };
    }

    return {
        enqueue,
        close,
        getStats
    };
}