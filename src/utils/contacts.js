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

    if (!clean) return null;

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

    return [...new Set(
        [...contacts.values()]
            .map(entry => entry.jid)
            .filter(jid => jid.endsWith("@s.whatsapp.net"))
    )];
}

export function getContactCount() {
    return getKnownContactJids().length;
}
