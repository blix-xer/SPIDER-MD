const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_PER_CHAT = 5;
const PRUNE_INTERVAL_MS = 60 * 1000;

const cache = new Map();

function pruneChat(jid, cutoff) {
    const list = cache.get(jid);
    if (!list) return;

    const kept = list.filter(entry => entry.storedAt > cutoff);

    if (kept.length) cache.set(jid, kept);
    else cache.delete(jid);
}

export function pruneViewOnceCache(now = Date.now()) {
    const cutoff = now - CACHE_TTL_MS;

    for (const jid of cache.keys()) pruneChat(jid, cutoff);
}

const pruneTimer = setInterval(() => pruneViewOnceCache(), PRUNE_INTERVAL_MS);

if (typeof pruneTimer.unref === "function") pruneTimer.unref();

export function rememberViewOnce(jid, entry) {
    if (!jid || !entry?.buffer?.length) return null;

    const list = cache.get(jid) || [];

    const stored = {
        ...entry,
        storedAt: Date.now()
    };

    list.unshift(stored);

    if (list.length > MAX_PER_CHAT) list.length = MAX_PER_CHAT;

    cache.set(jid, list);

    return stored;
}

export function getLatestViewOnce(jid, id = "") {
    const list = cache.get(jid);
    if (!list?.length) return null;

    if (id) return list.find(entry => entry.id === id) || null;

    return list[0];
}

export function forgetViewOnce(jid, id) {
    const list = cache.get(jid);
    if (!list?.length) return;

    const remaining = list.filter(entry => entry.id !== id);

    if (remaining.length) cache.set(jid, remaining);
    else cache.delete(jid);
}

export function clearViewOnceCache() {
    cache.clear();
}
