import { getChatSetting, setChatSetting } from "../database/index.js";
import { config } from "../config.js";

const KEY = "spider-flow-v1";
const MAX_RULES = 20;
const MAX_TRIGGER = 80;
const MAX_RESPONSE = 800;
const lastTriggered = new Map();
const COOLDOWN_MS = 30_000;

export function parseFlowRule(input) {
    const raw = String(input || "");
    const separator = raw.indexOf("|");
    if (separator < 1) return null;
    const triggerInput = raw.slice(0, separator).trim();
    const actionInput = raw.slice(separator + 1).trim();
    if (!triggerInput || !actionInput || triggerInput.length > MAX_TRIGGER + 10) return null;
    if (triggerInput.startsWith(config.prefix || ".")) return null;

    const triggerMatch = triggerInput.match(/^(exact|contains):([\s\S]+)$/i);
    const matchType = triggerMatch ? triggerMatch[1].toLowerCase() : "contains";
    const trigger = (triggerMatch ? triggerMatch[2] : triggerInput).trim();
    if (!trigger || trigger.length > MAX_TRIGGER) return null;

    const actionMatch = actionInput.match(/^(reply|react):([\\s\\S]+)$/i);
    if (/^[a-z]+:/i.test(actionInput) && !actionMatch) return null;
    const action = actionMatch ? actionMatch[1].toLowerCase() : "reply";
    const value = (actionMatch ? actionMatch[2] : actionInput).trim();
    if (!value || value.length > MAX_RESPONSE) return null;
    if (action === "react" && [...value].length > 8) return null;
    return { trigger, matchType, action, response: value };
}

export function findFlowMatch(rules, text) {
    const normalized = String(text || "").toLocaleLowerCase().trim();
    if (!normalized) return null;
    return (Array.isArray(rules) ? rules : []).find(rule => {
        if (rule.enabled === false) return false;
        const trigger = String(rule.trigger || "").toLocaleLowerCase().trim();
        if (!trigger) return false;
        return rule.matchType === "exact"
            ? normalized === trigger
            : normalized.includes(trigger);
    }) || null;
}

async function readRules(chat) {
    const stored = await getChatSetting(chat, KEY);
    return {
        enabled: stored?.enabled === true,
        rules: Array.isArray(stored?.rules) ? stored.rules.filter(rule =>
            rule && typeof rule.id === "string" &&
            typeof rule.trigger === "string" &&
            typeof rule.response === "string"
        ).slice(0, MAX_RULES) : []
    };
}

async function writeRules(chat, store) {
    const saved = await setChatSetting(chat, KEY, store);
    if (!saved) throw new Error("Persistent database is unavailable.");
}

async function flowCommand(sock, message, args) {
    const chat = String(message?.key?.remoteJid || "");
    if (!chat.endsWith("@g.us")) {
        return sock.sendMessage(chat, { text: "SPIDER Flow can be configured in group chats only." }, { quoted: message });
    }
    const store = await readRules(chat);
    const action = String(args[0] || "help").toLowerCase();
    const rest = args.slice(1).join(" ").trim();

    if (action === "add") {
        const parsed = parseFlowRule(rest);
        if (!parsed) return sock.sendMessage(chat, { text: `Usage: ${config.prefix}flow add trigger | response\nTrigger: max ${MAX_TRIGGER} characters. Response: max ${MAX_RESPONSE} characters.` }, { quoted: message });
        if (store.rules.length >= MAX_RULES) return sock.sendMessage(chat, { text: `Flow limit reached (${MAX_RULES} rules per group).` }, { quoted: message });
        const id = `F${Date.now().toString(36).toUpperCase()}`;
        store.rules.push({ id, ...parsed, enabled: true, createdAt: Date.now() });
        await writeRules(chat, store);
        return sock.sendMessage(chat, { text: `Flow rule saved: ${id}\nTrigger: ${parsed.trigger}` }, { quoted: message });
    }
    if (action === "list") {
        const lines = store.rules.map(rule => `${rule.id} [${rule.enabled ? "ON" : "OFF"}] — ${rule.matchType || "contains"}:${rule.trigger} → ${rule.action || "reply"}:${rule.response.slice(0, 90)}`);
        return sock.sendMessage(chat, { text: lines.length ? `SPIDER Flow rules (${lines.length}/${MAX_RULES})\n\n${lines.join("\n")}` : "No Flow rules configured for this group." }, { quoted: message });
    }
    if (action === "delete" || action === "del" || action === "remove") {
        const id = String(args[1] || "").toUpperCase();
        const before = store.rules.length;
        store.rules = store.rules.filter(rule => rule.id !== id);
        if (before === store.rules.length) return sock.sendMessage(chat, { text: "Flow rule not found." }, { quoted: message });
        await writeRules(chat, store);
        return sock.sendMessage(chat, { text: `Flow rule ${id} deleted.` }, { quoted: message });
    }
    if (action === "on" || action === "off") {
        store.enabled = action === "on";
        await writeRules(chat, store);
        return sock.sendMessage(chat, { text: `SPIDER Flow is ${action.toUpperCase()} for this group.` }, { quoted: message });
    }
    if (action === "pause" || action === "resume") {
        const id = String(args[1] || "").toUpperCase();
        const rule = store.rules.find(item => item.id === id);
        if (!rule) return sock.sendMessage(chat, { text: `Usage: ${config.prefix}flow pause|resume RULE_ID` }, { quoted: message });
        rule.enabled = action === "resume";
        await writeRules(chat, store);
        return sock.sendMessage(chat, { text: `Flow rule ${id}: ${rule.enabled ? "ON" : "PAUSED"}.` }, { quoted: message });
    }
    return sock.sendMessage(chat, {
        text: `SPIDER Flow — group automations\n\n${config.prefix}flow add contains:trigger | reply:message\n${config.prefix}flow add exact:phrase | reply:message\n${config.prefix}flow add contains:trigger | react:👍\n${config.prefix}flow list\n${config.prefix}flow delete RULE_ID\n${config.prefix}flow pause RULE_ID\n${config.prefix}flow resume RULE_ID\n${config.prefix}flow on\n${config.prefix}flow off\n\nTriggers support contains or exact matching. Actions support reply or react. Each rule has a 30-second cooldown. Maximum ${MAX_RULES} rules per group.`
    }, { quoted: message });
}

export async function handleFlowMessage(sock, message) {
    const chat = String(message?.key?.remoteJid || "");
    if (!chat.endsWith("@g.us") || message?.key?.fromMe) return false;
    let content = message?.message || {};
    for (let i = 0; i < 8; i++) {
        const next = content.ephemeralMessage?.message || content.viewOnceMessage?.message || content.viewOnceMessageV2?.message;
        if (!next) break;
        content = next;
    }
    const text = String(content.conversation || content.extendedTextMessage?.text || content.imageMessage?.caption || content.videoMessage?.caption || "").trim();
    if (!text || text.startsWith(config.prefix || ".")) return false;

    const store = await readRules(chat);
    if (!store.enabled || !Array.isArray(store.rules)) return false;
    const rule = findFlowMatch(store.rules, text);
    if (!rule) return false;
    const cooldownKey = `${chat}:${rule.id}`;
    const now = Date.now();
    if (now - (lastTriggered.get(cooldownKey) || 0) < COOLDOWN_MS) return false;
    lastTriggered.set(cooldownKey, now);
    if (rule.action === "react") {
        await sock.sendMessage(chat, { react: { text: rule.response, key: message.key } });
    } else {
        await sock.sendMessage(chat, { text: rule.response }, { quoted: message });
    }
    return true;
}

export const flowPlugin = {
    name: "flow",
    category: "GROUP",
    chatAdminOnly: true,
    description: "Create persistent keyword-triggered group automations.",
    execute: flowCommand
};
