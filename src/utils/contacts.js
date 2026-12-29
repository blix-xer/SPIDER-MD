const contacts = new Map();

const CONTACT_CACHE_TTL = 24 * 60 * 60 * 1000;
const MAX_CONTACTS = 2000;

const statusContacts = new Map();
const statusMappings = new Map();
let statusPrivacySetting = null;
let statusContactsComplete = false;

function cleanJid(jid) {
    return typeof jid === "string"
        ? jid.replace(/:\d+@/, "@").trim().toLowerCase()
        : "";
}

function isPhoneJid(jid) {
    return /@(?:s\.whatsapp\.net|hosted)$/.test(cleanJid(jid));
}

function isLidJid(jid) {
    return /@(?:lid|hosted\.lid)$/.test(cleanJid(jid));
}

function rememberStatusMapping(lid, pn) {
    const cleanLid = cleanJid(lid);
    const cleanPn = cleanJid(pn);

    if (!isLidJid(cleanLid) || !isPhoneJid(cleanPn)) return;

    // Keep the mapping snapshot unambiguous when a contact changes numbers
    // or WhatsApp assigns a replacement LID.
    for (const [key, pair] of statusMappings) {
        if (
            (pair.pn === cleanPn && pair.lid !== cleanLid) ||
            (pair.lid === cleanLid && pair.pn !== cleanPn)
        ) {
            statusMappings.delete(key);
        }
    }

    statusMappings.set(cleanLid + "|" + cleanPn, {
        lid: cleanLid,
        pn: cleanPn
    });
}

function rememberStatusContact(contact) {
    if (!contact || typeof contact !== "object") return;

    const id = cleanJid(contact.id);
    const lid = cleanJid(contact.lid) || (isLidJid(id) ? id : "");
    const pn = cleanJid(contact.phoneNumber) || (isPhoneJid(id) ? id : "");

    if (lid && pn) rememberStatusMapping(lid, pn);

    const preferred = lid || id || pn;
    if (!preferred || (!isLidJid(preferred) && !isPhoneJid(preferred))) return;

    statusContacts.set(preferred, preferred);
}

export function resetStatusAudienceState() {
    statusContacts.clear();
    statusMappings.clear();
    statusPrivacySetting = null;
    statusContactsComplete = false;
}

export function updateStatusPrivacySetting(setting) {
    if (!setting || typeof setting !== "object") return;
    statusPrivacySetting = setting;
}

export function updateStatusContacts(entries) {
    if (!Array.isArray(entries)) return;

    for (const contact of entries) {
        rememberStatusContact(contact);
    }
}

export function markStatusContactsComplete() {
    statusContactsComplete = true;
}

export function restoreStatusAudienceSnapshot(snapshot) {
    if (
        !snapshot ||
        snapshot.complete !== true ||
        !Array.isArray(snapshot.contacts) ||
        !Array.isArray(snapshot.mappings)
    ) {
        return false;
    }

    statusContacts.clear();
    statusMappings.clear();

    for (const jid of snapshot.contacts) {
        const clean = cleanJid(jid);
        if (isLidJid(clean) || isPhoneJid(clean)) {
            statusContacts.set(clean, clean);
        }
    }

    for (const pair of snapshot.mappings) {
        rememberStatusMapping(pair?.lid, pair?.pn);
    }

    if (statusContacts.size === 0) {
        statusMappings.clear();
        return false;
    }

    statusContactsComplete = true;
    return true;
}

export function getStatusAudienceSnapshot() {
    return {
        complete: statusContactsComplete,
        contacts: [...statusContacts.values()],
        mappings: [...statusMappings.values()].map(pair => ({
            lid: pair.lid,
            pn: pair.pn
        }))
    };
}

export function areStatusContactsComplete() {
    return statusContactsComplete;
}

export function updateStatusLidMapping(mapping) {
    if (!mapping || typeof mapping !== "object") return;
    rememberStatusMapping(mapping.lid, mapping.pn);
}

function resolveStatusAudience(setting, options) {
    if (options?.isCurrent !== true) {
        throw new Error("WhatsApp Status audience data is not current.");
    }

    const invalid = () =>
        new Error("WhatsApp Status audience is incomplete or has ambiguous LID mappings.");

    const aliases = new Map();

    for (const pair of options.mappings || []) {
        const pn = cleanJid(pair?.pn);
        const lid = cleanJid(pair?.lid);

        if (
            !isPhoneJid(pn) ||
            !isLidJid(lid) ||
            (aliases.has(pn) && aliases.get(pn) !== lid) ||
            (aliases.has(lid) && aliases.get(lid) !== pn)
        ) {
            throw invalid();
        }

        aliases.set(pn, lid);
        aliases.set(lid, pn);
    }

    const resolve = values => {
        if (!Array.isArray(values)) throw invalid();

        const result = new Set();
        for (const value of values) {
            const jid = cleanJid(value);
            if (!isPhoneJid(jid) && !isLidJid(jid)) throw invalid();

            const lid = isLidJid(jid) ? jid : aliases.get(jid);
            if (!lid) throw invalid();
            result.add(lid);
        }

        return result;
    };

    const getAllContacts = () => {
        if (options.contactsComplete !== true) {
            throw new Error(
                "WhatsApp has not finished syncing your complete contact list. Keep the bot connected and try .sts again later."
            );
        }
        return resolve(options.contacts);
    };

    let audience;

    // These numeric values are StatusDistributionMode from WhatsApp's
    // StatusPrivacyAction protobuf: ALLOW_LIST=0, DENY_LIST=1,
    // CONTACTS=2, CLOSE_FRIENDS=3, CUSTOM_LIST=4.
    switch (setting?.mode) {
        case 0:
            audience = resolve(setting.userJid);
            break;
        case 1:
            audience = getAllContacts();
            for (const lid of resolve(setting.userJid)) audience.delete(lid);
            break;
        case 2:
            audience = getAllContacts();
            break;
        case 3:
        case 4: {
            const selected = (setting.customLists || [])
                .filter(list => list?.isSelected === true);
            const list = selected[0];

            if (
                !list?.listId ||
                selected.length !== 1 ||
                (setting.mode === 3 && list.listId !== "close_friends")
            ) {
                throw invalid();
            }

            const eligible = getAllContacts();
            audience = resolve(list.userJid);

            for (const lid of audience) {
                if (!eligible.has(lid)) audience.delete(lid);
            }
            break;
        }
        default:
            throw invalid();
    }

    return [...audience];
}

export async function getStatusAudience(sock) {
    if (!statusPrivacySetting) {
        throw new Error(
            "WhatsApp Status privacy settings have not synced yet. Keep the bot connected and try again."
        );
    }

    const requiredPns = new Set();

    const collectPns = values => {
        for (const value of values || []) {
            const jid = cleanJid(value);
            if (isPhoneJid(jid)) requiredPns.add(jid);
        }
    };

    collectPns(statusPrivacySetting.userJid);
    for (const list of statusPrivacySetting.customLists || []) {
        collectPns(list.userJid);
    }

    if (statusContactsComplete) {
        collectPns([...statusContacts.values()]);
    }

    const mappingsByPn = new Map(
        [...statusMappings.values()].map(pair => [cleanJid(pair.pn), pair])
    );

    const missingPns = [...requiredPns].filter(pn => !mappingsByPn.has(pn));
    if (missingPns.length) {
        const mappingStore = sock?.signalRepository?.lidMapping;
        if (typeof mappingStore?.getLIDsForPNs === "function") {
            try {
                const resolved = await mappingStore.getLIDsForPNs(missingPns);
                for (const pair of resolved || []) {
                    rememberStatusMapping(pair.lid, pair.pn);
                    if (isLidJid(pair.lid) && isPhoneJid(pair.pn)) {
                        mappingsByPn.set(cleanJid(pair.pn), {
                            lid: cleanJid(pair.lid),
                            pn: cleanJid(pair.pn)
                        });
                    }
                }
            } catch (error) {
                console.warn(
                    "[SPIDER-MD] Status audience LID lookup failed:",
                    error?.message || error
                );
            }
        }
    }

    const mappings = [...statusMappings.values()];
    const contactsForResolution = [];

    if (statusContactsComplete) {
        for (const value of statusContacts.values()) {
            const jid = cleanJid(value);
            if (isLidJid(jid)) {
                contactsForResolution.push(jid);
            } else if (isPhoneJid(jid)) {
                const pair = mappingsByPn.get(jid);
                if (!pair) {
                    throw new Error(
                        "The complete WhatsApp contact list is missing a LID mapping. Reconnect WhatsApp and try again."
                    );
                }
                contactsForResolution.push(pair.lid);
            }
        }
    }

    const ownJids = new Set([
        cleanJid(sock?.user?.id),
        cleanJid(sock?.user?.lid),
        cleanJid(sock?.user?.phoneNumber)
    ].filter(Boolean));

    const ownPn = [...ownJids].find(isPhoneJid);
    if (ownPn) {
        const mappingStore = sock?.signalRepository?.lidMapping;
        if (typeof mappingStore?.getLIDsForPNs === "function") {
            try {
                const ownMappings = await mappingStore.getLIDsForPNs([ownPn]);
                for (const pair of ownMappings || []) {
                    rememberStatusMapping(pair.lid, pair.pn);
                    ownJids.add(cleanJid(pair.lid));
                }
            } catch {
                // Own-device filtering still uses the JIDs exposed by the socket.
            }
        }
    }

    const recipients = resolveStatusAudience(statusPrivacySetting, {
        isCurrent: true,
        contacts: contactsForResolution.filter(jid => !ownJids.has(jid)),
        contactsComplete: statusContactsComplete,
        mappings
    }).filter(jid => !ownJids.has(cleanJid(jid)));

    if (!recipients.length) {
        throw new Error(
            "Your current WhatsApp Status privacy settings resolve to no eligible contacts."
        );
    }

    return { recipients };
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
    const alternate = cleanJid(lidOrJid);

    if (!/@(?:s\.whatsapp\.net|lid)$/.test(clean)) return null;

    if (isLidJid(clean) && isPhoneJid(alternate)) {
        rememberStatusMapping(clean, alternate);
    } else if (isPhoneJid(clean) && isLidJid(alternate)) {
        rememberStatusMapping(alternate, clean);
    }

    rememberStatusContact({
        id: clean,
        lid: isLidJid(clean) ? clean : alternate,
        phoneNumber: isPhoneJid(clean) ? clean : alternate
    });

    pruneContacts();

    const entry = {
        jid: clean,
        lid: alternate && alternate !== clean ? alternate : "",
        senderName: senderName || "Unknown",
        updatedAt: Date.now()
    };

    contacts.set("jid:" + clean, entry);

    if (entry.lid) {
        contacts.set("lid:" + entry.lid, entry);
    }

    return entry;
}

export function findContactByJid(jid) {
    pruneContacts();
    return contacts.get("jid:" + cleanJid(jid)) || null;
}

export function findContactByLid(lid) {
    pruneContacts();
    return contacts.get("lid:" + cleanJid(lid)) || null;
}

export function getKnownContactJids() {
    pruneContacts();

    const uniqueContacts = new Map();

    for (const entry of contacts.values()) {
        const primary = cleanJid(entry?.jid);
        const alternate = cleanJid(entry?.lid);

        const preferred = isLidJid(primary)
            ? primary
            : isLidJid(alternate)
                ? alternate
                : isPhoneJid(primary)
                    ? primary
                    : isPhoneJid(alternate)
                        ? alternate
                        : "";

        if (!preferred) continue;

        const identityKey = [primary, alternate].filter(Boolean).sort().join("|");
        if (!uniqueContacts.has(identityKey)) {
            uniqueContacts.set(identityKey, preferred);
        }
    }

    return [...uniqueContacts.values()];
}

export function getContactCount() {
    return getKnownContactJids().length;
}
