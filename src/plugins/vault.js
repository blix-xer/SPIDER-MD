import fs from "node:fs/promises";
import path from "node:path";
import { getDocument, setDocument } from "../database/index.js";

const STORE_KEY = "spider-vault-v1";
const STORE_FILE = path.join(process.cwd(), "data", "spider-vault.json");
const MAX_ITEMS = 100;
const MAX_TEXT_LENGTH = 4000;
const MAX_LABEL_LENGTH = 60;

let writeQueue = Promise.resolve();

function normalizeJid(value) {
    return String(value || "").trim().toLowerCase().replace(/:\\d+@/, "@");
}

function getUserJid(message) {
    return normalizeJid(
        message?.key?.participant ||
        message?.key?.participantAlt ||
        message?.participant ||
        message?.key?.remoteJid
    );
}

function unwrapMessage(content) {
    let current = content || {};
    for (let i = 0; i < 10; i++) {
        const nested = current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message ||
            current.documentWithCaptionMessage?.message;
        if (!nested) break;
        current = nested;
    }
    return current;
}

export function extractVaultText(content) {
    const value = unwrapMessage(content);
    return String(
        value?.conversation ||
        value?.extendedTextMessage?.text ||
        value?.imageMessage?.caption ||
        value?.videoMessage?.caption ||
        value?.documentMessage?.caption ||
        value?.audioMessage?.caption ||
        ""
    ).trim();
}

function quotedMessage(message) {
    const content = message?.message || {};
    const context = content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo ||
        content.audioMessage?.contextInfo;
    return context?.quotedMessage || null;
}

export function parseVaultSaveInput(input, quotedText = "") {
    const raw = String(input || "").trim();
    let label = "";
    let text = String(quotedText || "").trim();

    if (raw.includes("|")) {
        const separator = raw.indexOf("|");
        label = raw.slice(0, separator).trim();
        text = raw.slice(separator + 1).trim();
    } else {
        label = raw;
    }

    if (!text || text.length > MAX_TEXT_LENGTH) return null;
    label = (label || "Saved message").replace(/[\r\n]+/g, " ").slice(0, MAX_LABEL_LENGTH).trim();
    return { label: label || "Saved message", text };
}

export function findVaultItems(items, query) {
    const needle = String(query || "").trim().toLocaleLowerCase();
    if (!needle) return [];
    return (Array.isArray(items) ? items : []).filter(item =>
        String(item.label || "").toLocaleLowerCase().includes(needle) ||
        String(item.text || "").toLocaleLowerCase().includes(needle)
    );
}

async function readStore() {
    try {
        const stored = await getDocument(STORE_KEY);
        if (stored && typeof stored === "object" && !Array.isArray(stored)) return stored;
    } catch (error) {
        console.error("[SPIDER-MD] Vault database read failed:", error?.message || error);
    }

    try {
        const parsed = JSON.parse(await fs.readFile(STORE_FILE, "utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            try { await setDocument(STORE_KEY, parsed); } catch {}
            return parsed;
        }
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.error("[SPIDER-MD] Vault file read failed:", error?.message || error);
        }
    }
    return { users: {} };
}

async function writeStore(store) {
    await fs.mkdir(path.dirname(STORE_FILE), { recursive: true });
    const temporary = `${STORE_FILE}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(store, null, 2), { mode: 0o600 });
    await fs.rename(temporary, STORE_FILE);
    try { await setDocument(STORE_KEY, store); } catch (error) {
        console.error("[SPIDER-MD] Vault database write failed; JSON backup retained:", error?.message || error);
    }
}

async function mutateStore(mutator) {
    const operation = writeQueue.catch(() => {}).then(async () => {
        const store = await readStore();
        store.users ||= {};
        const result = await mutator(store);
        await writeStore(store);
        return result;
    });
    writeQueue = operation;
    return operation;
}

async function readUserItems(userJid) {
    await writeQueue.catch(() => {});
    const store = await readStore();
    const items = store.users?.[userJid];
    return Array.isArray(items) ? items : [];
}

async function sendPrivate(sock, userJid, message, text) {
    return sock.sendMessage(userJid, { text }, { quoted: message });
}

async function vaultCommand(sock, message, args) {
    const userJid = getUserJid(message);
    if (!userJid || userJid.endsWith("@g.us") || userJid.endsWith("@status")) return;

    const action = String(args[0] || "help").toLowerCase();
    const rest = args.slice(1).join(" ").trim();

    if (action === "save") {
        const quoted = extractVaultText(quotedMessage(message));
        const parsed = parseVaultSaveInput(rest, quoted);
        if (!parsed) {
            return sendPrivate(sock, userJid, message,
                `Usage:
${"."}vault save [label] (reply to a text message)
${"."}vault save label | text
Maximum saved text: ${MAX_TEXT_LENGTH} characters.`);
        }

        const result = await mutateStore(store => {
            store.users[userJid] ||= [];
            const items = store.users[userJid];
            if (items.length >= MAX_ITEMS) return { full: true };
            let id = `V${Date.now().toString(36).toUpperCase()}`;
            while (items.some(item => item.id === id)) id += "X";
            const item = {
                id,
                label: parsed.label,
                text: parsed.text,
                sourceChat: String(message.key.remoteJid || ""),
                createdAt: Date.now()
            };
            items.push(item);
            return { item };
        });

        if (result.full) return sendPrivate(sock, userJid, message, `Vault limit reached (${MAX_ITEMS}). Delete an item before saving another.`);
        return sendPrivate(sock, userJid, message, `Saved to your private SPIDER Vault.\nID: ${result.item.id}\nLabel: ${result.item.label}`);
    }

    if (action === "list") {
        const items = await readUserItems(userJid);
        if (!items.length) return sendPrivate(sock, userJid, message, "Your SPIDER Vault is empty.");
        const lines = items.slice(-25).reverse().map(item =>
            `${item.id} | ${String(item.label || "Saved message").slice(0, 60)}\n  ${String(item.text || "").replace(/\\s+/g, " ").slice(0, 90)}`
        );
        return sendPrivate(sock, userJid, message, `SPIDER Vault — ${items.length}/${MAX_ITEMS}\n\n${lines.join("\n\n")}\n\nUse .vault get ID to open an item.`);
    }

    if (action === "find" || action === "search") {
        if (!rest) return sendPrivate(sock, userJid, message, "Usage: .vault find search text");
        const matches = findVaultItems(await readUserItems(userJid), rest).slice(-20).reverse();
        if (!matches.length) return sendPrivate(sock, userJid, message, "No matching vault items.");
        return sendPrivate(sock, userJid, message,
            matches.map(item => `${item.id} | ${item.label}\n${item.text.slice(0, 220)}`).join("\n\n"));
    }

    if (action === "get" || action === "open") {
        const id = String(args[1] || "").trim().toUpperCase();
        const item = (await readUserItems(userJid)).find(entry => entry.id === id);
        if (!item) return sendPrivate(sock, userJid, message, "Vault item not found.");
        return sendPrivate(sock, userJid, message, `SPIDER Vault — ${item.label}\nID: ${item.id}\n\n${item.text}`);
    }

    if (action === "delete" || action === "del" || action === "remove") {
        const id = String(args[1] || "").trim().toUpperCase();
        if (!id) return sendPrivate(sock, userJid, message, "Usage: .vault delete ID");
        const deleted = await mutateStore(store => {
            const items = store.users?.[userJid] || [];
            const next = items.filter(item => item.id !== id);
            if (next.length === items.length) return false;
            store.users[userJid] = next;
            return true;
        });
        return sendPrivate(sock, userJid, message, deleted ? `Deleted ${id} from your vault.` : "Vault item not found.");
    }

    if (action === "clear") {
        if (String(args[1] || "").toLowerCase() !== "confirm") {
            return sendPrivate(sock, userJid, message, "This removes every item in your private vault. Confirm with .vault clear confirm");
        }
        await mutateStore(store => { store.users[userJid] = []; });
        return sendPrivate(sock, userJid, message, "Your private SPIDER Vault has been cleared.");
    }

    return sendPrivate(sock, userJid, message,
        `SPIDER Vault — private text bookmarks

.vault save [label] — reply to a text message
.vault save label | text — save text directly
.vault list — list your saved items
.vault find keyword — search labels and content
.vault get ID — open a saved item
.vault delete ID — delete one item
.vault clear confirm — clear your vault

Items are private to your WhatsApp account and sent to your private chat with the bot. Text only; maximum ${MAX_ITEMS} items, ${MAX_TEXT_LENGTH} characters each.`);
}

export const vaultPlugin = {
    name: "vault",
    category: "UTILITY",
    description: "Save, search and retrieve private message bookmarks.",
    execute: vaultCommand
};
