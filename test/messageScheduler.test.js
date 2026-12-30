import test from "node:test";
import assert from "node:assert/strict";

import {
    createMessageScheduler
} from "../src/utils/messageScheduler.js";

function waitFor(condition, timeout = 3000) {
    return new Promise((resolve, reject) => {
        const started = Date.now();

        function check() {
            if (condition()) {
                resolve();
                return;
            }

            if (Date.now() - started >= timeout) {
                reject(new Error("Timed out waiting for condition"));
                return;
            }

            setTimeout(check, 5);
        }

        check();
    });
}

function message(id) {
    return { key: { id } };
}

test("preserves FIFO order within each chat", async () => {
    const processed = [];

    const scheduler = createMessageScheduler({
        processMessage: async msg => {
            processed.push(msg.key.id);
        }
    });

    scheduler.enqueue("chat-A", message("A1"), "notify");
    scheduler.enqueue("chat-A", message("A2"), "append");
    scheduler.enqueue("chat-A", message("A3"), "notify");

    await waitFor(() => processed.length === 3);

    assert.deepEqual(processed, ["A1", "A2", "A3"]);
    scheduler.close();
});

test("prioritises LIVE messages while respecting the live burst limit", async () => {
    const processed = [];

    let releaseBlocker;
    let blockerStartedResolve;

    const blockerStarted = new Promise(resolve => {
        blockerStartedResolve = resolve;
    });

    const blocker = new Promise(resolve => {
        releaseBlocker = resolve;
    });

    const scheduler = createMessageScheduler({
        maxConcurrent: 1,
        maxLiveBurst: 5,
        processMessage: async msg => {
            if (msg.key.id === "BLOCKER") {
                blockerStartedResolve();
                await blocker;
            }

            processed.push(msg.key.id);
        }
    });

    scheduler.enqueue("chat-blocker", message("BLOCKER"), "notify");
    await blockerStarted;

    scheduler.enqueue("chat-backlog", message("BACKLOG"), "append");
    scheduler.enqueue("chat-live", message("LIVE"), "notify");

    releaseBlocker();

    await waitFor(() => processed.length === 3);

    assert.deepEqual(processed, [
        "BLOCKER",
        "LIVE",
        "BACKLOG"
    ]);

    scheduler.close();
});

test("does not let a new LIVE message overtake older messages in the same chat", async () => {
    const processed = [];

    let releaseBlocker;
    let blockerStartedResolve;

    const blockerStarted = new Promise(resolve => {
        blockerStartedResolve = resolve;
    });

    const blocker = new Promise(resolve => {
        releaseBlocker = resolve;
    });

    const scheduler = createMessageScheduler({
        maxConcurrent: 1,
        processMessage: async msg => {
            if (msg.key.id === "BLOCKER") {
                blockerStartedResolve();
                await blocker;
            }

            processed.push(msg.key.id);
        }
    });

    scheduler.enqueue("chat-blocker", message("BLOCKER"), "notify");
    await blockerStarted;

    scheduler.enqueue("chat-A", message("OLDER-APPEND"), "append");
    scheduler.enqueue("chat-A", message("NEWER-NOTIFY"), "notify");
    scheduler.enqueue("chat-B", message("OTHER-LIVE"), "notify");

    releaseBlocker();

    await waitFor(() => processed.length === 4);

    assert.deepEqual(processed, [
        "BLOCKER",
        "OTHER-LIVE",
        "OLDER-APPEND",
        "NEWER-NOTIFY"
    ]);

    scheduler.close();
});

test("backlog receives a turn during continuous LIVE traffic", async () => {
    const processed = [];

    let releaseBlocker;
    let blockerStartedResolve;

    const blockerStarted = new Promise(resolve => {
        blockerStartedResolve = resolve;
    });

    const blocker = new Promise(resolve => {
        releaseBlocker = resolve;
    });

    const scheduler = createMessageScheduler({
        maxConcurrent: 1,
        maxLiveBurst: 3,
        processMessage: async msg => {
            if (msg.key.id === "BLOCKER") {
                blockerStartedResolve();
                await blocker;
            }

            processed.push(msg.key.id);
        }
    });

    scheduler.enqueue("blocker", message("BLOCKER"), "notify");
    await blockerStarted;

    scheduler.enqueue("backlog", message("BACKLOG"), "append");

    for (let i = 1; i <= 6; i++) {
        scheduler.enqueue(
            `live-${i}`,
            message(`LIVE-${i}`),
            "notify"
        );
    }

    releaseBlocker();

    await waitFor(() => processed.length === 8);

    assert.deepEqual(processed, [
        "BLOCKER",
        "LIVE-1",
        "LIVE-2",
        "LIVE-3",
        "BACKLOG",
        "LIVE-4",
        "LIVE-5",
        "LIVE-6"
    ]);

    scheduler.close();
});

test("runs different chats concurrently within the configured limit", async () => {
    let active = 0;
    let maximumActive = 0;

    const scheduler = createMessageScheduler({
        maxConcurrent: 2,
        processMessage: async () => {
            active++;
            maximumActive = Math.max(maximumActive, active);

            await new Promise(resolve => setTimeout(resolve, 30));

            active--;
        }
    });

    scheduler.enqueue("chat-A", message("A1"));
    scheduler.enqueue("chat-B", message("B1"));
    scheduler.enqueue("chat-C", message("C1"));

    await waitFor(() => scheduler.getStats().completed === 3);

    assert.equal(maximumActive, 2);
    scheduler.close();
});

test("rotates between chats instead of letting one chat monopolize the queue", async () => {
    const processed = [];

    const scheduler = createMessageScheduler({
        maxConcurrent: 1,
        processMessage: async msg => {
            processed.push(msg.key.id);
        }
    });

    scheduler.enqueue("chat-A", message("A1"));
    scheduler.enqueue("chat-A", message("A2"));
    scheduler.enqueue("chat-A", message("A3"));
    scheduler.enqueue("chat-B", message("B1"));

    await waitFor(() => processed.length === 4);

    assert.deepEqual(processed, ["A1", "B1", "A2", "A3"]);
    scheduler.close();
});

test("rejects duplicate message IDs within the same chat", () => {
    const scheduler = createMessageScheduler({
        processMessage: async () => {}
    });

    assert.equal(
        scheduler.enqueue("chat-A", message("same-id")).accepted,
        true
    );

    assert.deepEqual(
        scheduler.enqueue("chat-A", message("same-id")),
        { accepted: false, reason: "duplicate" }
    );

    assert.equal(scheduler.getStats().duplicates, 1);
    scheduler.close();
});

test("allows retrying a message when processing returns false", async () => {
    let attempts = 0;

    const scheduler = createMessageScheduler({
        processMessage: async () => {
            attempts++;

            if (attempts === 1) {
                return false;
            }
        }
    });

    const first = scheduler.enqueue(
        "chat-A",
        message("retry-id"),
        "notify"
    );

    assert.equal(first.accepted, true);

    await waitFor(() => scheduler.getStats().completed === 1);

    const retry = scheduler.enqueue(
        "chat-A",
        message("retry-id"),
        "notify"
    );

    assert.equal(retry.accepted, true);

    await waitFor(() => scheduler.getStats().completed === 2);

    assert.equal(attempts, 2);
    assert.equal(scheduler.getStats().duplicates, 0);

    scheduler.close();
});

test("enforces pending limits and reports overflow", () => {
    const overflows = [];

    const scheduler = createMessageScheduler({
        maxConcurrent: 1,
        maxPendingPerChat: 1,
        maxPendingGlobal: 1,
        processMessage: async () => new Promise(() => {}),
        onOverflow: details => overflows.push(details)
    });

    scheduler.enqueue("chat-A", message("A1"));

    const result = scheduler.enqueue("chat-A", message("A2"));

    assert.equal(result.accepted, false);
    assert.equal(result.reason, "chat-limit");
    assert.equal(overflows.length, 1);
    assert.equal(scheduler.getStats().overflow, 1);

    scheduler.close();
});

test("a failed message does not deadlock its chat", async () => {
    const processed = [];
    const errors = [];

    const scheduler = createMessageScheduler({
        processMessage: async msg => {
            if (msg.key.id === "A1") {
                throw new Error("Test failure");
            }

            processed.push(msg.key.id);
        },
        onError: error => errors.push(error.message)
    });

    scheduler.enqueue("chat-A", message("A1"));
    scheduler.enqueue("chat-A", message("A2"));

    await waitFor(() => scheduler.getStats().completed === 1);

    assert.deepEqual(processed, ["A2"]);
    assert.deepEqual(errors, ["Test failure"]);
    assert.equal(scheduler.getStats().failed, 1);

    scheduler.close();
});

test("watchdog reports slow work without releasing its active slot", async () => {
    const stalls = [];
    const started = [];

    let releaseBlocker;
    let blockerStartedResolve;

    const blockerStarted = new Promise(resolve => {
        blockerStartedResolve = resolve;
    });

    const blocker = new Promise(resolve => {
        releaseBlocker = resolve;
    });

    const scheduler = createMessageScheduler({
        maxConcurrent: 1,
        processingTimeoutMs: 30,
        processMessage: async msg => {
            started.push(msg.key.id);

            if (msg.key.id === "BLOCKER") {
                blockerStartedResolve();
                await blocker;
            }
        },
        onStall: details => stalls.push(details)
    });

    scheduler.enqueue("chat-A", message("BLOCKER"));
    await blockerStarted;

    scheduler.enqueue("chat-B", message("WAITING"));

    await waitFor(() => stalls.length === 1);

    assert.equal(scheduler.getStats().active, 1);
    assert.equal(scheduler.getStats().stalled, 1);
    assert.deepEqual(started, ["BLOCKER"]);
    assert.equal(stalls[0].messageId, "BLOCKER");
    assert.equal(stalls[0].stage, "process-message");

    releaseBlocker();

    await waitFor(() => scheduler.getStats().completed === 2);

    assert.deepEqual(started, ["BLOCKER", "WAITING"]);

    scheduler.close();
});

test("validates scheduler configuration", () => {
    const invalidConfigurations = [
        { maxConcurrent: 0 },
        { maxConcurrent: -1 },
        { maxPendingPerChat: 0 },
        { maxPendingGlobal: 0 },
        { maxRememberedMessages: 0 },
        { yieldEvery: 0 },
        { maxLiveBurst: 0 },
        { maxConcurrent: 1.5 },
        { seenMessageTtl: 0 },
        { processingTimeoutMs: -1 }
    ];

    for (const invalid of invalidConfigurations) {
        assert.throws(
            () => createMessageScheduler({
                processMessage: async () => {},
                ...invalid
            }),
            RangeError
        );
    }
});

test("allows disabling the processing watchdog", () => {
    const scheduler = createMessageScheduler({
        processingTimeoutMs: 0,
        processMessage: async () => {}
    });

    assert.equal(
        scheduler.getStats().limits.processingTimeoutMs,
        0
    );

    scheduler.close();
});

test("closed scheduler rejects new messages and clears pending work", () => {
    const scheduler = createMessageScheduler({
        processMessage: async () => new Promise(() => {})
    });

    scheduler.close();

    assert.deepEqual(
        scheduler.enqueue("chat-A", message("A1")),
        { accepted: false, reason: "inactive" }
    );

    assert.equal(scheduler.getStats().closed, true);
    assert.equal(scheduler.getStats().pending, 0);
});


test("processes up to the configured number of separate chats concurrently", async () => {
    let started = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const scheduler = createMessageScheduler({
        maxConcurrent: 4,
        processMessage: async () => {
            started++;
            await gate;
        }
    });
    for (let i = 0; i < 6; i++) {
        scheduler.enqueue(`chat-${i}`, message(`M${i}`), "notify");
    }
    await waitFor(() => started === 4);
    assert.equal(started, 4);
    release();
    await waitFor(() => scheduler.getStats().active === 0 && scheduler.getStats().pending === 0);
    scheduler.close();
});

test("reports queue wait and message processing latency samples", async () => {
    const scheduler = createMessageScheduler({
        processMessage: async () => {
            await new Promise(resolve => setTimeout(resolve, 15));
        }
    });

    scheduler.enqueue("chat-A", message("LATENCY-1"), "notify");
    await waitFor(() => scheduler.getStats().completed === 1);

    const latency = scheduler.getStats().latency;
    assert.equal(latency.queueWait.samples, 1);
    assert.equal(latency.processing.samples, 1);
    assert.ok(latency.processing.lastMs >= 10);
    assert.ok(latency.processing.p95Ms >= latency.processing.p50Ms);

    scheduler.close();
});


test("measures event-to-handler dispatch delay separately from queue wait", async () => {
    const scheduler = createMessageScheduler({
        processMessage: async () => {}
    });

    scheduler.enqueue("chat-A", message("DISPATCH-1"), "notify", Date.now() - 25);
    await waitFor(() => scheduler.getStats().completed === 1);

    const latency = scheduler.getStats().latency;
    assert.equal(latency.eventDispatch.samples, 1);
    assert.ok(latency.eventDispatch.lastMs >= 20);
    assert.equal(latency.queueWait.samples, 1);

    scheduler.close();
});
