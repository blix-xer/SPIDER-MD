import makeWASocket, {
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestWaWebVersion
} from "@whiskeysockets/baileys";

import fs from "node:fs/promises";
import qrcode from "qrcode-terminal";
import { createInterface } from "node:readline/promises";
import pino from "pino";
import { createServer } from "node:http";

import { config } from "./config.js";
import { startAlwaysOnline, stopAlwaysOnline } from "./utils/presenceManager.js";
import { handleAutoReaction } from "./utils/autoReaction.js";
import { handleStatusAutomation } from "./utils/statusAutomation.js";
import { handleAutoDownload } from "./plugins/autodl.js";
import { startScheduledMessages } from "./plugins/advancedUtilities.js";
import { reportRecoveryResult } from "./utils/autoRecovery.js";

import { handleMessage } from "./commandHandler.js";
import { serializeMessage } from "./utils/messageSerializer.js";
import { reviveBuffers } from "./utils/viewOnce.js";
import { saveContact } from "./utils/contacts.js";
import { createMessageScheduler } from "./utils/messageScheduler.js";
import {
    loadProcessedMessages,
    getProcessedMessageEntries,
    markProcessedMessage
} from "./utils/processedMessageStore.js";

import { handleGroupActivity } from "./plugins/groupExtras.js";
import { handleGroupStatus } from "./plugins/antigstatus.js";
import {
    handleGroupParticipantsUpdate
} from "./plugins/GREETINGS/greetings.js";

import {
    handleManageMessage,
    handleManageParticipantUpdate,
    handleManageMessageUpdate,
    startManageScheduler,
    stopManageScheduler
} from "./plugins/manage.js";

import {
    createSessionBackup,
    restoreSession,
    restoreSupabaseSession
} from "./utils/sessionManager.js";

/* =========================================================
   RENDER WEB SERVICE HEALTH ENDPOINT
========================================================= */

const healthServer = createServer((request, response) => {
    if (
        request.url === "/health" &&
        (request.method === "GET" || request.method === "HEAD")
    ) {
        response.writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store"
        });

        response.end(
            request.method === "HEAD"
                ? undefined
                : JSON.stringify({
                    ok: true,
                    service: "SPIDER-MD"
                })
        );
        return;
    }

    response.writeHead(404, {
        "content-type": "application/json; charset=utf-8"
    });
    response.end(JSON.stringify({ ok: false, error: "Not found" }));
});

const healthPort = Number(process.env.PORT) || 10000;

healthServer.listen(healthPort, "0.0.0.0", () => {
    console.log(
        `[SPIDER-MD] Health endpoint listening on port ${healthPort}`
    );
});

/* =========================================================
   SPIDER-MD DEVELOPER CONFIGURATION
========================================================= */

const DEV_NUMBERS = Object.freeze([
    "918075298454"
]);

function getDeveloperNumbers() {
    return [...DEV_NUMBERS];
}

globalThis.DEV_NUMBERS = DEV_NUMBERS;
globalThis.getDeveloperNumbers = getDeveloperNumbers;

/* =========================================================
   BOT CONFIGURATION
========================================================= */

let PAIRING_MODE = (
    process.env.PAIRING_MODE || "qr"
).toLowerCase();

let PAIRING_NUMBER = (
    process.env.PAIRING_NUMBER || ""
).replace(/\D/g, "");

let SESSION_ID = (
    process.env.SESSION_ID || ""
).trim();

const SESSION_DIRECTORY = "./session";
const LOGGED_OUT_MARKER = "./data/session-logged-out.json";

const BOT_NAME = config.botName;
const BOT_VERSION = config.version;
const OWNER_NAME = config.ownerName;
const OWNER_NUMBER = config.ownerNumber;

const BAILEYS_VERSION = "7.3.0";

const isTermux = Boolean(
    process.env.TERMUX_VERSION ||
    process.env.PREFIX?.includes("com.termux")
);

/* =========================================================
   RUNTIME STATE
========================================================= */

let activeSocket = null;
let messageScheduler = null;
let stopScheduledMessages = null;
let reconnecting = false;
let starting = false;
let shuttingDown = false;

let sessionBackupStarted = false;
let sessionIdConfirmed = false;
let connectionRecoveryPending = false;
let connectionRecoveryError = null;

/* =========================================================
   GENERAL UTILITIES
========================================================= */

const sleep = ms =>
    new Promise(resolve => setTimeout(resolve, ms));

async function askTermux(question) {
    const rl = createInterface({
        input: process.stdin,
        output: process.stdout
    });

    try {
        return (await rl.question(question)).trim();
    } finally {
        rl.close();
    }
}

async function fileExists(file) {
    try {
        await fs.access(file);
        return true;
    } catch {
        return false;
    }
}

function logStartup() {
    console.log("\n========================================");
    console.log("             『 SPIDER-MD 』");
    console.log("========================================");
    console.log(`Bot: ${BOT_NAME}`);
    console.log(`Version: ${BOT_VERSION}`);
    console.log(`Owner: ${OWNER_NAME}`);
    console.log(`Owner number: ${OWNER_NUMBER}`);
    console.log(`Developer number: ${DEV_NUMBERS.join(", ")}`);
    console.log(`Prefix: ${config.prefix}`);
    console.log(`Mode: ${config.mode}`);
    console.log(`Platform: ${config.platform}`);
    console.log(`Baileys: ${BAILEYS_VERSION}`);
    console.log("========================================\n");
}

/* =========================================================
   SESSION ID CONFIRMATION
========================================================= */

async function confirmGeneratedSessionId(expectedId) {
    if (!isTermux) return;

    if (!process.stdin.isTTY) {
        throw new Error(
            "Interactive Session ID confirmation requires a Termux terminal."
        );
    }

    console.log(
        "\n[SPIDER-MD] Copy the Session ID sent to your WhatsApp."
    );

    while (true) {
        const entered = await askTermux(
            "Paste your Session ID here: "
        );

        if (entered === expectedId) {
            console.log("[SPIDER-MD] Session ID verified.");
            return;
        }

        console.log(
            "[SPIDER-MD] Incorrect Session ID. Please try again."
        );
    }
}

/* =========================================================
   INVALIDATE A CONFIRMED LOGGED-OUT SESSION
========================================================= */

async function invalidateLoggedOutSession() {
    await fs.mkdir("./data", { recursive: true });

    await fs.writeFile(
        LOGGED_OUT_MARKER,
        JSON.stringify({
            loggedOutAt: new Date().toISOString()
        }, null, 2),
        { mode: 0o600 }
    );

    SESSION_ID = "";
    sessionIdConfirmed = false;
    sessionBackupStarted = false;

    if (await fileExists(SESSION_DIRECTORY)) {
        const backupDirectory =
            `./session.logged-out-${Date.now()}`;

        await fs.rename(
            SESSION_DIRECTORY,
            backupDirectory
        );

        console.log(
            "[SPIDER-MD] Old authentication preserved at:",
            backupDirectory
        );
    }

    await fs.unlink("./data/session-id.json").catch(() => {});
    await fs.unlink("./data/session-id-pending.json").catch(() => {});

    await fs.unlink(LOGGED_OUT_MARKER).catch(error => {
        if (error.code !== "ENOENT") {
            throw error;
        }
    });

    console.log(
        "[SPIDER-MD] Old session invalidated. Fresh pairing is required."
    );
    console.log(
        "[SPIDER-MD] Logout marker cleared."
    );
}

/* =========================================================
   SESSION RESTORATION
========================================================= */

async function prepareSession() {
    if (await fileExists(LOGGED_OUT_MARKER)) {
        if (!isTermux) {
            throw new Error(
                "A logout marker exists. Render QR pairing is disabled; the saved session was not altered."
            );
        }

        console.log(
            "[SPIDER-MD] Previous logout detected. Preparing fresh pairing..."
        );

        await invalidateLoggedOutSession();
        return null;
    }

    if (!SESSION_ID) {
        if (!isTermux) {
            throw new Error(
                "SESSION_ID is required on Render. QR pairing is disabled."
            );
        }

        console.log("[SPIDER-MD] No SESSION_ID configured.");
        return null;
    }

    let entries = [];

    try {
        entries = await fs.readdir(SESSION_DIRECTORY);
    } catch (error) {
        if (error.code !== "ENOENT") {
            throw error;
        }
    }

    if (entries.length > 0) {
        console.log(
            "[SPIDER-MD] Local session found. Using existing authentication."
        );
        return null;
    }

    if (!isTermux) {
        console.log(
            "[SPIDER-MD] Restoring existing WhatsApp session from Supabase..."
        );

        return await restoreSupabaseSession(SESSION_ID);
    }

    console.log(
        "[SPIDER-MD] Restoring encrypted session from GitHub..."
    );

    const restoredFiles = await restoreSession(
        SESSION_ID,
        SESSION_DIRECTORY
    );

    console.log(
        `[SPIDER-MD] Session restored successfully. Files: ${restoredFiles}`
    );

    return null;
}

/* =========================================================
   SESSION ID GENERATION AND DELIVERY
========================================================= */

async function createAndSendSessionId(sock) {
    if (sessionBackupStarted || SESSION_ID) return;

    sessionBackupStarted = true;

    const pendingFile = "./data/session-id-pending.json";
    const completedFile = "./data/session-id.json";

    try {
        const accountJid = sock.user?.id;

        if (!accountJid) {
            throw new Error(
                "Could not identify the linked WhatsApp account."
            );
        }

        await sleep(2000);

        let generatedSessionId = null;

        // Reuse a pending Session ID after a failed delivery.
        try {
            const pending = JSON.parse(
                await fs.readFile(pendingFile, "utf8")
            );

            if (
                typeof pending.sessionId === "string" &&
                /^Blix-xer:[A-Za-z0-9]{10}$/.test(
                    pending.sessionId
                )
            ) {
                generatedSessionId = pending.sessionId;
            }
        } catch {}

        // Reuse an already completed Session ID.
        if (!generatedSessionId) {
            try {
                const completed = JSON.parse(
                    await fs.readFile(completedFile, "utf8")
                );

                if (
                    typeof completed.sessionId === "string" &&
                    /^Blix-xer:[A-Za-z0-9]{10}$/.test(
                        completed.sessionId
                    )
                ) {
                    sessionBackupStarted = false;
                    sessionIdConfirmed = true;

                    console.log(
                        "[SPIDER-MD] A saved Session ID already exists."
                    );

                    return;
                }
            } catch {}
        }

        // Create a backup only when no existing ID is available.
        if (!generatedSessionId) {
            console.log(
                "[SPIDER-MD] Creating encrypted session backup..."
            );

            generatedSessionId = await createSessionBackup(
                SESSION_DIRECTORY
            );

            await fs.mkdir("./data", {
                recursive: true
            });

            await fs.writeFile(
                pendingFile,
                JSON.stringify({
                    sessionId: generatedSessionId
                }),
                { mode: 0o600 }
            );
        }

        // Remove the device suffix from the account JID.
        const recipient = accountJid.replace(
            /:\d+(?=@)/,
            ""
        );

        await sock.sendMessage(recipient, {
            text:
                "『 SPIDER-MD SESSION 』\n\n" +
                generatedSessionId +
                "\n\n" +
                "Keep this Session ID private. You will need it to restore your bot session."
        });

        await confirmGeneratedSessionId(
            generatedSessionId
        );

        await fs.writeFile(
            completedFile,
            JSON.stringify(
                { sessionId: generatedSessionId },
                null,
                2
            ),
            { mode: 0o600 }
        );

        await fs.unlink(pendingFile).catch(() => {});

        sessionIdConfirmed = true;

        console.log(
            "[SPIDER-MD] Session ID delivered and verified successfully."
        );

    } catch (error) {
        sessionBackupStarted = false;

        console.error(
            "[SPIDER-MD] Session backup/delivery failed:",
            error.message
        );

        console.error(
            "[SPIDER-MD] A pending Session ID will be reused on the next connection."
        );
    }
}

/* =========================================================
   PAIRING METHOD SELECTION
========================================================= */

let pairingMethodSelected = false;

async function selectPairingMethod(hadRegisteredSession) {
    if (
        hadRegisteredSession ||
        SESSION_ID ||
        !isTermux ||
        pairingMethodSelected
    ) {
        return;
    }

    console.log("\n================================");
    console.log("       『 SPIDER-MD 』");
    console.log(" SELECT WHATSAPP PAIRING METHOD");
    console.log("================================");
    console.log("1. QR pairing");
    console.log("2. Number pairing");

    while (true) {
        const choice = await askTermux(
            "\nEnter your choice (1 or 2): "
        );

        if (choice === "1") {
            PAIRING_MODE = "qr";
            break;
        }

        if (choice === "2") {
            PAIRING_MODE = "number";
            break;
        }

        console.log("Invalid choice. Enter 1 or 2.");
    }

    pairingMethodSelected = true;

    console.log(
        `[SPIDER-MD] Selected ${PAIRING_MODE.toUpperCase()} pairing.\n`
    );
}

/* =========================================================
   XBOTMD-STYLE MESSAGE EVENT PIPELINE
========================================================= */

async function runHandler(name, handler) {
    try {
        await handler();
        return true;
    } catch (error) {
        console.error(
            `[SPIDER-MD] Message handling failed (${name}):`,
            error
        );
        return false;
    }
}

async function processUpsertMessage(sock, incomingMessage, eventType) {
    if (activeSocket !== sock) return false;

    const rawMessage = reviveBuffers(incomingMessage);
    const key = rawMessage?.key;
    const jid = key?.remoteJid;

    if (!jid) return false;

    if (jid === "status@broadcast") {
        void handleStatusAutomation(sock, rawMessage).catch(error => {
            console.error(
                "[SPIDER-MD] Status automation failed:",
                error?.message || error
            );
        });

        return true;
    }

    if (
        config.readMessages &&
        key?.id &&
        key.fromMe !== true &&
        typeof sock.readMessages === "function"
    ) {
        void Promise.resolve()
            .then(() => sock.readMessages([key]))
            .catch(error => {
                console.error(
                    "[SPIDER-MD] Automatic read receipt failed:",
                    error?.message || error
                );
            });
    }

    void saveContact(
        key.remoteJidAlt || jid,
        jid,
        rawMessage.pushName
    ).catch(() => {});

    if (!rawMessage.message) {
        console.log(
            "[SPIDER-MD] Message has no content; checking placeholder resend:",
            {
                id: key.id || null,
                jid,
                stubType: rawMessage.messageStubType || null
            }
        );

        if (typeof sock.requestPlaceholderResend === "function") {
            void Promise.resolve()
                .then(() => sock.requestPlaceholderResend(key))
                .catch(error => {
                    console.error("[SPIDER-MD] Placeholder resend failed:", error);
                });
        }
        return false;
    }

    if (eventType === "notify" && !key.fromMe) {
        void handleAutoReaction(sock, rawMessage, eventType).catch(error => {
            console.error(
                "[SPIDER-MD] Automatic reaction failed:",
                error?.message || error
            );
        });
    }

    if (eventType === "notify" && !key.fromMe) {
        void handleAutoDownload(sock, rawMessage, eventType).catch(error => {
            console.error(
                "[SPIDER-MD] AutoDL handler failed:",
                error?.message || error
            );
        });
    }

    void Promise.resolve()
        .then(() => handleGroupStatus(sock, rawMessage))
        .catch(error => {
            console.error(
                "[SPIDER-MD] Group status handling failed:",
                error
            );
        });

    const message = serializeMessage(rawMessage);
    if (!message) return false;

    if (config.logMessages) {
        console.log("[SPIDER-MD] Received message:", {
            event: eventType || "unknown",
            id: message.id,
            jid: message.jid,
            fromMe: message.fromMe,
            messageType: message.mtype,
            hasText: Boolean(message.body)
        });
    }

    if (activeSocket !== sock) return false;

    await runHandler("GroupActivity", () =>
        activeSocket === sock
            ? handleGroupActivity(rawMessage)
            : Promise.resolve()
    );

    if (activeSocket !== sock) return false;

    void runHandler("Manage", () =>
        activeSocket === sock
            ? handleManageMessage(sock, rawMessage)
            : Promise.resolve()
    );

    if (activeSocket !== sock) return false;

    const commandHandlerSucceeded = await runHandler(
        "CommandHandler",
        () => activeSocket === sock
            ? handleMessage(sock, rawMessage, eventType)
            : Promise.resolve()
    );

    if (!commandHandlerSucceeded) return false;
    return activeSocket === sock;
}

function registerMessageListener(sock) {
    if (stopScheduledMessages) {
        stopScheduledMessages();
        stopScheduledMessages = null;
    }
    stopScheduledMessages = startScheduledMessages(sock);

    // Close the previous socket's queue before replacing it.
    if (messageScheduler) {
        messageScheduler.close();
        messageScheduler = null;
    }

    messageScheduler = createMessageScheduler({
        isActive: () => activeSocket === sock,

        processMessage: async (rawMessage, eventType) => {
            if (activeSocket !== sock) return false;

            return await processUpsertMessage(
                sock,
                rawMessage,
                eventType
            );
        },

        initialSeenMessages: getProcessedMessageEntries(),
        onMessageComplete: markProcessedMessage,

        onError: (error, details) => {
            console.error(
                "[SPIDER-MD] Message scheduler processing failed:",
                {
                    jid: details.jid,
                    messageId: details.messageId,
                    eventType: details.eventType,
                    error
                }
            );
        },

        onOverflow: details => {
            console.error(
                "[SPIDER-MD] Message scheduler capacity reached:",
                details
            );
        }
    });

    sock.ev.on("messages.upsert", (event = {}) => {
        if (activeSocket !== sock || !messageScheduler) return;

        const messages = Array.isArray(event.messages)
            ? event.messages
            : [];

        const type = event.type || "unknown";

        if (config.logMessages) {
            console.log(
                `[SPIDER-MD] Message event: ${type}, count: ${messages.length}`
            );
        }

        for (const rawMessage of messages) {
            const jid = rawMessage?.key?.remoteJid;

            if (!jid) {
                console.warn(
                    "[SPIDER-MD] Skipping message without chat JID."
                );
                continue;
            }

            const result = messageScheduler.enqueue(
                jid,
                rawMessage,
                type
            );

            if (
                !result.accepted &&
                result.reason !== "duplicate"
            ) {
                console.warn(
                    "[SPIDER-MD] Message was not queued:",
                    {
                        jid,
                        messageId: rawMessage?.key?.id || null,
                        reason: result.reason
                    }
                );
            }
        }
    });

    console.log(
        "[SPIDER-MD] Message scheduler initialized:",
        messageScheduler.getStats()
    );
}

/* =========================================================
   INCOMING CALL EVENTS
========================================================= */

function registerCallListener(sock) {
    sock.ev.on("call", async calls => {
        if (activeSocket !== sock || !Array.isArray(calls)) return;

        for (const call of calls) {
            if (
                activeSocket !== sock ||
                call?.status !== "offer"
            ) {
                continue;
            }

            const isGroupCall = (
                call.isGroup === true ||
                Boolean(call.groupJid)
            );

            const shouldReject = isGroupCall
                ? config.rejectGroupCalls
                : config.rejectCalls;

            if (!shouldReject) continue;

            try {
                await sock.rejectCall(call.id, call.from);
                console.log(
                    "[SPIDER-MD] Incoming call rejected:",
                    {
                        group: isGroupCall,
                        video: Boolean(call.isVideo)
                    }
                );
            } catch (error) {
                console.error(
                    "[SPIDER-MD] Call rejection failed:",
                    error?.message || error
                );
            }
        }
    });
}

/* =========================================================
   GROUP PARTICIPANT EVENTS
========================================================= */

function registerParticipantListener(sock) {
    sock.ev.on(
        "group-participants.update",
        async update => {
            if (activeSocket !== sock) return;

            console.log(
                "[SPIDER-MD] Participant event:",
                {
                    id: update?.id,
                    action: update?.action,
                    participants: update?.participants,
                    author: update?.author
                }
            );

            try {
                await handleGroupParticipantsUpdate(
                    sock,
                    update
                );

                if (activeSocket !== sock) return;

                await handleManageParticipantUpdate(
                    sock,
                    update
                );

            } catch (error) {
                console.error(
                    "[SPIDER-MD] Participant update error:",
                    error
                );
            }
        }
    );
}

/* =========================================================
   MESSAGE UPDATE EVENTS
========================================================= */

function registerMessageUpdateListener(sock) {
    sock.ev.on(
        "messages.update",
        async updates => {
            if (activeSocket !== sock) return;

            try {
                await handleManageMessageUpdate(
                    sock,
                    updates
                );
            } catch (error) {
                console.error(
                    "[SPIDER-MD] Manage message-update error:",
                    error
                );
            }
        }
    );
}

/* =========================================================
   CONNECTION EVENT
========================================================= */

async function startWithRetry(label, initialDelay = 15000) {
    let delay = initialDelay;

    try {
        while (!activeSocket && !shuttingDown) {
            if (delay > 0) {
                console.log(
                    `[SPIDER-MD] ${label}: retrying in ${Math.ceil(delay / 1000)} seconds...`
                );
                await sleep(delay);
            }

            if (shuttingDown) return;

            try {
                await startSpider();
            } catch (error) {
                console.error(
                    `[SPIDER-MD] ${label} startup failed:`,
                    error
                );
            }

            if (activeSocket) return;

            delay = 15000;

            console.error(
                `[SPIDER-MD] ${label}: no active socket. Retrying in 15 seconds...`
            );
        }
    } finally {
        reconnecting = false;
    }
}

function registerConnectionListener(
    sock,
    hadRegisteredSession
) {
    sock.ev.on(
        "connection.update",
        async update => {
            // Ignore delayed events from sockets that are no longer active.
            if (activeSocket !== sock) {
                console.log(
                    "[SPIDER-MD] Ignoring event from stale socket."
                );
                return;
            }

            try {
            const {
                connection,
                lastDisconnect,
                qr
            } = update;

            // QR pairing.
            if (qr && PAIRING_MODE === "qr") {
                console.log(
                    "\nScan this QR using WhatsApp Linked Devices:\n"
                );

                qrcode.generate(qr, {
                    small: true
                });
            }

            if (connection === "connecting") {
                console.log(
                    "[SPIDER-MD] Connecting..."
                );
            }

            // Successful connection.
            if (connection === "open") {
                await fs.unlink(LOGGED_OUT_MARKER).catch(error => {
                    if (error.code !== "ENOENT") {
                        throw error;
                    }
                });

                console.log(
                    "\nSPIDER-MD connected successfully!\n"
                );

                logStartup();

                startAlwaysOnline(sock);

                console.log(
                    "[SPIDER-MD] Message listener: Active"
                );

                console.log(
                    "[SPIDER-MD] Welcome/Goodbye listener: Active"
                );

                console.log(
                    "[SPIDER-MD] Manage listeners: Active"
                );

                console.log(
                    "[SPIDER-MD] Developer system: Active\n"
                );

                console.log(
                    "[SPIDER-MD] Account:",
                    {
                        id: sock.user?.id || null,
                        lid: sock.user?.lid || null
                    }
                );

                reconnecting = false;

                if (connectionRecoveryPending) {
                    const recoveredError = connectionRecoveryError;

                    connectionRecoveryPending = false;
                    connectionRecoveryError = null;

                    await reportRecoveryResult({
                        sock,
                        component: "SYSTEM",
                        error: recoveredError,
                        recoveryAction: "WhatsApp reconnection",
                        verified: true
                    });
                }

                // Generate a Session ID only after fresh pairing.
                if (
                    !hadRegisteredSession &&
                    !SESSION_ID
                ) {
                    const hasPendingSessionId =
                        await fileExists(
                            "./data/session-id-pending.json"
                        );

                    const hasCompletedSessionId =
                        await fileExists(
                            "./data/session-id.json"
                        );

                    if (
                        hasPendingSessionId ||
                        !hasCompletedSessionId
                    ) {
                        await createAndSendSessionId(sock);
                    }
                }
            }

            // Disconnection and reconnection.
            if (connection === "close") {
                const error = lastDisconnect?.error;
                const statusCode =
                    error?.output?.statusCode;

                console.error(
                    "[SPIDER-MD] Connection closed:",
                    error?.message
                );

                console.error(
                    "[SPIDER-MD] Status:",
                    statusCode
                );

                stopAlwaysOnline(sock);
                activeSocket = null;

                if (messageScheduler) {
                    messageScheduler.close();
                    messageScheduler = null;
                }
                stopManageScheduler(sock);

                if (shuttingDown) return;

                if (
                    statusCode === DisconnectReason.loggedOut
                ) {
                    console.error(
                        "[SPIDER-MD] WhatsApp confirmed logout."
                    );

                    if (!isTermux) {
                        console.error(
                            "[SPIDER-MD] Render session is logged out. QR pairing is disabled; the existing Session ID was preserved."
                        );
                        return;
                    }

                    if (reconnecting) {
                        return;
                    }

                    reconnecting = true;

                    try {
                        await invalidateLoggedOutSession();

                        while (starting) {
                            await sleep(250);
                        }
                    } catch (error) {
                        console.error(
                            "[SPIDER-MD] Session invalidation failed; "
                            + "fresh-pairing recovery will retry:",
                            error
                        );

                        await startWithRetry(
                            "Fresh pairing recovery",
                            15000
                        );
                        return;
                    }

                    console.log(
                        "[SPIDER-MD] Starting fresh pairing..."
                    );

                    await startWithRetry("Fresh pairing", 0);
                    return;
                }

                connectionRecoveryPending = true;
                connectionRecoveryError = error || new Error(
                    "WhatsApp connection closed unexpectedly."
                );

                if (reconnecting) {
                    return;
                }

                reconnecting = true;

                await startWithRetry("Reconnection", 15000);
            }
            } catch (error) {
                console.error(
                    "[SPIDER-MD] Connection update handler failed:",
                    error
                );
            }
        }
    );
}

/* =========================================================
   PHONE NUMBER PAIRING
========================================================= */

async function requestNumberPairing(sock, state) {
    if (
        state.creds.registered ||
        PAIRING_MODE !== "number"
    ) {
        return;
    }

    if (!PAIRING_NUMBER && isTermux) {
        PAIRING_NUMBER = (
            await askTermux(
                "Enter your WhatsApp number with country code (digits only): "
            )
        ).replace(/\D/g, "");
    }

    if (!PAIRING_NUMBER) {
        throw new Error(
            "PAIRING_NUMBER is missing. Set it with your country code."
        );
    }

    if (
        PAIRING_NUMBER.length < 8 ||
        PAIRING_NUMBER.length > 15
    ) {
        throw new Error(
            "Invalid PAIRING_NUMBER format."
        );
    }

    await sleep(1500);

    const code = await sock.requestPairingCode(
        PAIRING_NUMBER
    );

    console.log("\n================================");
    console.log("SPIDER-MD PAIRING CODE:", code);
    console.log("================================\n");

    console.log(
        "WhatsApp > Linked Devices > Link with phone number"
    );
}

/* =========================================================
   MAIN SOCKET INITIALIZATION
========================================================= */

async function startSpider() {
    if (shuttingDown || activeSocket || starting) {
        return;
    }

    starting = true;
    let sock = null;

    try {
        if (
            !["qr", "number"].includes(PAIRING_MODE)
        ) {
            throw new Error(
                "Invalid PAIRING_MODE. Use qr or number."
            );
        }

        console.log(
            "[SPIDER-MD] Loading Baileys 7..."
        );

        const {
            version,
            isLatest
        } = await fetchLatestWaWebVersion();

        console.log(
            "[SPIDER-MD] WhatsApp version:",
            version.join("."),
            "| Latest:",
            isLatest
        );

        // Restore remote authentication if necessary.
        const restoredAuth = await prepareSession();

        if (shuttingDown) return;

        const {
            state,
            saveCreds
        } = restoredAuth || await useMultiFileAuthState(
            SESSION_DIRECTORY
        );

        const hadRegisteredSession =
            state.creds.registered;

        if (!isTermux && SESSION_ID && !hadRegisteredSession) {
            throw new Error(
                "The saved Supabase credentials are not registered. Render QR pairing is disabled."
            );
        }

        sessionIdConfirmed =
            hadRegisteredSession || Boolean(SESSION_ID);

        await selectPairingMethod(
            hadRegisteredSession
        );

        if (shuttingDown) return;

        // Initialize WhatsApp socket.
        sock = makeWASocket({
            version,
            auth: state,
            logger: pino({
                level: "error"
            }),
            printQRInTerminal: false,
            markOnlineOnConnect: false,
            syncFullHistory: false,
            generateHighQualityLinkPreview: false
        });

        activeSocket = sock;

        // Save updated credentials.
        sock.ev.on(
            "creds.update",
            saveCreds
        );

        // Start Manage scheduler.
        startManageScheduler(sock);

        // Register all existing event listeners.
        registerParticipantListener(sock);
        registerCallListener(sock);
        registerMessageUpdateListener(sock);

        registerMessageListener(sock);

        registerConnectionListener(
            sock,
            hadRegisteredSession
        );

        // Request phone-number pairing when selected.
        await requestNumberPairing(
            sock,
            state
        );

    } catch (error) {
        if (sock) {
            if (messageScheduler) {
                messageScheduler.close();
                messageScheduler = null;
            }

            if (activeSocket === sock) {
                activeSocket = null;
            }

            stopAlwaysOnline(sock);
            stopManageScheduler(sock);

            try {
                await sock.end();
            } catch (cleanupError) {
                console.error(
                    "[SPIDER-MD] Failed to close incomplete socket:",
                    cleanupError
                );
            }
        }

        throw error;
    } finally {
        starting = false;
    }
}

/* =========================================================
   GRACEFUL SHUTDOWN
========================================================= */

async function shutdown(signal) {
    if (shuttingDown) return;

    shuttingDown = true;

    console.log(
        `[SPIDER-MD] ${signal} received. Shutting down...`
    );

    if (messageScheduler) {
        messageScheduler.close();
        messageScheduler = null;
    }

    const sock = activeSocket;
    activeSocket = null;

    if (sock) {
        stopAlwaysOnline(sock);
        stopManageScheduler(sock);

        try {
            await sock.end();
        } catch (error) {
            console.error(
                "[SPIDER-MD] Socket shutdown error:",
                error
            );
        }
    }

    process.exitCode = signal === "SIGINT" ? 130 : 143;

    console.log("[SPIDER-MD] Shutdown cleanup finished.");
}

process.once("SIGINT", () => {
    void shutdown("SIGINT");
});

process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
});

/* =========================================================
   SPIDER-MD STARTUP
========================================================= */

console.log("\n[SPIDER-MD] Initializing bot...");

void (async () => {
    try {
        const remembered = await loadProcessedMessages();

        console.log(
            `[SPIDER-MD] Persistent message history loaded: ${remembered}`
        );

        await startWithRetry("Startup", 0);
    } catch (error) {
        console.error(
            "[SPIDER-MD] Persistent message history/startup failed:",
            error
        );

        process.exitCode = 1;
    }
})();
