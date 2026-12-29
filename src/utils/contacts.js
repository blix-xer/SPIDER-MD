const contacts = new Map();

const CONTACT_CACHE_TTL = 24 * 60 * 60 * 1000;
const MAX_CONTACTS = 2000;

function cleanJid(jid) {
    return typeof jid === "string"
        ? jid.replace(/:\d+@/, "@").trim()
        : "";
}

function pruneContacts() {
    const now = Date.now();

    for (const [key, entry] of contacts) {
        if (now - entry.updatedAt > CONTACT_CACHE_TTL) {
            contacts.delete(key);
        }
    }

    while (contacts.size > MAX_CONTACTS) {
        contacts.delete(contacts.keys().next().value);
    }
}

export async function saveContact(lidOrJid, jid, senderName) {
    const clean = cleanJid(jid);
    const lid = cleanJid(lidOrJid);

    if (!/@(?:s\.whatsapp\.net|lid)$/.test(clean)) return null;

    pruneContacts();

    const entry = {
        jid: clean,
        lid: lid && lid !== clean ? lid : "",
        senderName: senderName || "Unknown",
        updatedAt: Date.now()
    };

    contacts.set(`jid:${clean}`, entry);

    if (entry.lid) {
        contacts.set(`lid:${entry.lid}`, entry);
    }

    return entry;
}

export function findContactByJid(jid) {
    pruneContacts();
    return contacts.get(`jid:${cleanJid(jid)}`) || null;
}

export function findContactByLid(lid) {
    pruneContacts();
    return contacts.get(`lid:${cleanJid(lid)}`) || null;
}

export function getKnownContactJids() {
    pruneContacts();

    const uniqueContacts = new Map();

    for (const entry of contacts.values()) {
        const jid = cleanJid(entry?.jid).toLowerCase();
        const alternate = cleanJid(entry?.lid).toLowerCase();

        if (!/@(?:s\.whatsapp\.net|lid)$/.test(jid)) continue;

        // Baileys 7 may identify the same contact by either a phone-number
        // JID or a Linked Identity JID. Keep one preferred JID per pair.
        const identityKey = [jid, alternate].filter(Boolean).sort().join("|");
        if (!uniqueContacts.has(identityKey)) {
            uniqueContacts.set(identityKey, jid);
        }
    }

    return [...uniqueContacts.values()];
}

export function getContactCount() {
    return getKnownContactJids().length;
}
