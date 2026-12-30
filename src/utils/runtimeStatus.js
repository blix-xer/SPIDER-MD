const SCHEDULER_FIELDS = [
    "active",
    "pending",
    "queuedChats",
    "completed",
    "failed",
    "duplicates",
    "overflow",
    "stalled",
    "oldestPendingAge"
];

export function buildRuntimeStatus({
    socket = null,
    scheduler = null,
    database = null,
    startedAt = Date.now(),
    now = Date.now(),
    uptimeSeconds = 0,
    memoryUsage = {},
    nodeVersion = process.version,
    shuttingDown = false
} = {}) {
    const connected = Boolean(socket?.user?.id);
    const schedulerStatus = scheduler && typeof scheduler === "object"
        ? Object.fromEntries(SCHEDULER_FIELDS
            .filter(key => Number.isFinite(scheduler[key]))
            .map(key => [key, scheduler[key]]))
        : null;

    const latencyStatus = scheduler?.latency && typeof scheduler.latency === "object"
        ? {
            eventDispatch: scheduler.latency.eventDispatch || null,
            queueWait: scheduler.latency.queueWait || null,
            processing: scheduler.latency.processing || null
        }
        : null;

    return {
        service: "SPIDER-MD",
        status: shuttingDown ? "shutting-down" : connected ? "connected" : "disconnected",
        connected,
        startedAt: new Date(startedAt).toISOString(),
        timestamp: new Date(now).toISOString(),
        uptimeSeconds: Math.max(0, Math.floor(uptimeSeconds)),
        nodeVersion,
        database: {
            enabled: database?.enabled === true,
            type: String(database?.type || "unknown")
        },
        memory: {
            rssBytes: Number.isFinite(memoryUsage.rss) ? memoryUsage.rss : 0,
            heapUsedBytes: Number.isFinite(memoryUsage.heapUsed) ? memoryUsage.heapUsed : 0,
            heapTotalBytes: Number.isFinite(memoryUsage.heapTotal) ? memoryUsage.heapTotal : 0
        },
        scheduler: schedulerStatus
            ? { ...schedulerStatus, latency: latencyStatus }
            : null
    };
}
