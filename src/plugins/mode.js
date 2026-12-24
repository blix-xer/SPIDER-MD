import path from "node:path";
import { config, updateConfigVariables } from "../config.js";
import { readRuntimeJson, writeRuntimeJson } from "../utils/runtimeStore.js";
import { isOwnerMessage } from "../utils/identity.js";

const DATA_DIR = path.join(process.cwd(), "data");
const DATA_FILE = path.join(DATA_DIR, "variables.json");

async function readVariables() {
    return readRuntimeJson("variables", DATA_FILE, {});
}

async function saveVariables(data) {
    await writeRuntimeJson("variables", DATA_FILE, data);
}

function getCurrentMode(data) {
    const mode = String(data.mode ?? config.mode ?? "private").toLowerCase();

    return mode === "public" ? "public" : "private";
}

export const modePlugin = {
    name: "mode",
    category: "SERVER",
    description: "Change bot private or public mode",

    async execute(sock, message, args) {
        if (!isOwnerMessage(sock, message, config.ownerNumber)) {
            return;
        }

        const jid = message.key.remoteJid;
        const data = await readVariables();
        const requestedMode = String(args[0] || "").toLowerCase();

        if (!requestedMode) {
            const currentMode = getCurrentMode(data);

            return sock.sendMessage(
                jid,
                {
                    text:
                        "╭━━━〔 SPIDER-MD MODE 〕━━━\n" +
                        "┃\n" +
                        `┃ Current Mode : ${currentMode.toUpperCase()}\n` +
                        "┃\n" +
                        "┃ .mode private\n" +
                        "┃ .mode public\n" +
                        "┃\n" +
                        "╰━━━━━━━━━━━━━━━━━━━━"
                },
                { quoted: message }
            );
        }

        if (!["private", "public"].includes(requestedMode)) {
            return sock.sendMessage(
                jid,
                {
                    text: "Invalid mode.\n\nUse:\n.mode private\n.mode public"
                },
                { quoted: message }
            );
        }

        data.mode = requestedMode;
        await saveVariables(data);
        updateConfigVariables(data);

        return sock.sendMessage(
            jid,
            {
                text:
                    `SPIDER-MD mode changed successfully.\n\n` +
                    `New Mode : ${requestedMode.toUpperCase()}`
            },
            { quoted: message }
        );
    }
};