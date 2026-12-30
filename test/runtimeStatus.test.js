import test from "node:test";
import assert from "node:assert/strict";
import { buildRuntimeStatus } from "../src/utils/runtimeStatus.js";

test("runtime status exposes safe connection, database, memory, and queue metrics", () => {
    const status = buildRuntimeStatus({
        socket: { user: { id: "private@s.whatsapp.net" } },
        scheduler: {
            active: 2, pending: 5, queuedChats: 3, completed: 12,
            failed: 1, duplicates: 2, overflow: 0, stalled: 0,
            oldestPendingAge: 120, pendingByType: { notify: 5 },
            limits: { maxConcurrent: 4 }
        },
        database: { enabled: true, type: "postgres", location: "private-host", reason: "private" },
        startedAt: 1000,
        now: 5000,
        uptimeSeconds: 4.9,
        memoryUsage: { rss: 100, heapUsed: 40, heapTotal: 70 },
        nodeVersion: "v24.0.0"
    });
    assert.equal(status.status, "connected");
    assert.equal(status.connected, true);
    assert.equal(status.database.type, "postgres");
    assert.deepEqual(status.memory, { rssBytes: 100, heapUsedBytes: 40, heapTotalBytes: 70 });
    assert.deepEqual(status.scheduler, {
        active: 2, pending: 5, queuedChats: 3, completed: 12,
        failed: 1, duplicates: 2, overflow: 0, stalled: 0,
        oldestPendingAge: 120,
        latency: null
    });
    assert.equal(JSON.stringify(status).includes("private-host"), false);
    assert.equal(JSON.stringify(status).includes("private@s.whatsapp.net"), false);
    assert.equal(JSON.stringify(status).includes("pendingByType"), false);
});

test("runtime status reports disconnected and shutting-down states", () => {
    assert.equal(buildRuntimeStatus({}).status, "disconnected");
    assert.equal(buildRuntimeStatus({ shuttingDown: true }).status, "shutting-down");
});
