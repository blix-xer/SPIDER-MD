import makeWASocket, {
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestWaWebVersion
} from "@whiskeysockets/baileys";

import fs from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import pino from "pino";
import { createServer } from "node:http";

import { config } from "./config.js";
import { initializeDatabase, closeDatabase, getDatabaseStatus } from "./database/index.js";
import { startAlwaysOnline, stopAlwaysOnline } from "./utils/presenceManager.js";
import { handleAutoReaction } from "./utils/autoReaction.js";
import { handleStatusAutomation } from "./utils/statusAutomation.js";
import { handleAutoDownload } from "./plugins/autodl.js";
import { startScheduledMessages } from "./plugins/advancedUtilities.js";
import { reportRecoveryResult } from "./utils/autoRecovery.js";
import { notifyRenderUpdateCompleted } from "./plugins/renderUpdate.js";
import { handleVoicemailCall, trackEditedMessages } from "./plugins/utilityExtras.js";

import { handleMessage, invalidateGroupMetadataCache, initializeExternalPlugins } from "./commandHandler.js";
import { serializeMessage } from "./utils/messageSerializer.js";
import { storeIncomingMessage } from "./utils/messageStore.js";
import { reviveBuffers } from "./utils/viewOnce.js";
import {
    saveContact,
    updateStatusPrivacySetting,
    updateStatusContacts,
    updateStatusLidMapping,
    resetStatusAudienceState,
    markStatusContactsComplete,
    restoreStatusAudienceSnapshot,
    getStatusAudienceSnapshot,
    areStatusContactsComplete
} from "./utils/contacts.js";
import { createMessageScheduler } from "./utils/messageScheduler.js";
import { buildRuntimeStatus } from "./utils/runtimeStatus.js";
import {
    loadProcessedMessages,
    getProcessedMessageEntries,
    markProcessedMessage
} from "./utils/processedMessageStore.js";

import { handleGroupActivity } from "./plugins/groupExtras.js";
import { handleSlowmodeMessage } from "./plugins/advancedCommands.js";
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
    acquireSessionLease,
    startSessionLeaseHeartbeat,
    releaseSessionLease,
    restoreSupabaseSession,
    reportPairingSessionLoggedOut
} from "./utils/sessionManager.js";

/* =========================================================
   RENDER WEB SERVICE HEALTH ENDPOINT
========================================================= */

const PROCESS_STARTED_AT = Date.now();

const healthServer = createServer((request, response) => {
    const pathname = String(request.url || "").split("?")[0];

    if (
        pathname === "/health" &&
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

    if (
        pathname === "/status" &&
        (request.method === "GET" || request.method === "HEAD")
    ) {
        let schedulerStats = null;
        try {
            schedulerStats = messageScheduler?.getStats?.() || null;
        } catch (error) {
            console.error("[SPIDER-MD] Runtime status snapshot failed:", error?.message || error);
        }

        const payload = buildRuntimeStatus({
            socket: activeSocket,
            scheduler: schedulerStats,
            database: getDatabaseStatus(),
            startedAt: PROCESS_STARTED_AT,
            uptimeSeconds: process.uptime(),
            memoryUsage: process.memoryUsage(),
            nodeVersion: process.version,
            shuttingDown
        });

        response.writeHead(200, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store"
        });
        response.end(request.method === "HEAD" ? undefined : JSON.stringify(payload));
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

const BAILEYS_VERSION = "7.3.1";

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
let sessionLeaseLost = false;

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

    // Termux uses its local Baileys auth directory.
    // Remote session restoration is handled by Supabase on Render.
    console.log(
        "[SPIDER-MD] No local session found. Starting local pairing."
    );

    return null;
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

    if (jid.endsWith("@g.us") && !key?.fromMe) {
        try {
            if (await handleSlowmodeMessage(sock, rawMessage)) return true;
        } catch (error) {
            console.error("[SPIDER-MD] Slowmode handler failed:", error?.message || error);
        }
    }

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

    // Group activity is independent of command execution. Do not let a
    // slow group-statistics/database operation hold up the command pipeline.
    void runHandler("GroupActivity", () =>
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

        const receivedAt = Date.now();

        for (const rawMessage of messages) {
            // Cache the complete incoming payload so commands such as .quoted
            // can recover nested quote metadata even if WhatsApp's embedded
            // quotedMessage payload is incomplete.
            storeIncomingMessage(rawMessage);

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
                type,
                receivedAt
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

            invalidateGroupMetadataCache(update?.id);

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
                trackEditedMessages(updates);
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
        while (!activeSocket && !shuttingDown && !sessionLeaseLost) {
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
    hadRegisteredSession,
    state
) {
    let statusPrivacySyncStarted = false;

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
                lastDisconnect
            } = update;

            // QR payloads are intentionally never written to terminal logs.
            // Use the BLIX-XER pairing website for QR-based linking.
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

                // Existing sessions can already have a saved regular_high version,
                // so an incremental resync may not emit the historical statusPrivacy
                // action. Cache the decoded setting separately; on first use only,
                // clear this collection's version to request a fresh WhatsApp snapshot.
                if (!statusPrivacySyncStarted) {
                    statusPrivacySyncStarted = true;

                    void (async () => {
                        try {
                            if (typeof sock.resyncAppState !== "function") {
                                throw new Error(
                                    "This Baileys socket does not support app-state resync."
                                );
                            }

                            const stored = await state.keys.get(
                                "spider-md-status-privacy",
                                ["current"]
                            );

                            if (!stored?.current) {
                                await state.keys.set({
                                    "app-state-sync-version": {
                                        regular_high: null
                                    }
                                });
                                console.log(
                                    "[SPIDER-MD] Requested a fresh WhatsApp Status privacy snapshot."
                                );
                            } else {
                                updateStatusPrivacySetting(stored.current);
                                console.log(
                                    "[SPIDER-MD] Restored saved WhatsApp Status privacy settings."
                                );
                            }

                            await sock.resyncAppState(
                                ["regular_high"],
                                false
                            );

                            console.log(
                                "[SPIDER-MD] WhatsApp Status privacy sync request completed."
                            );
                        } catch (error) {
                            console.error(
                                "[SPIDER-MD] WhatsApp Status privacy sync failed:",
                                error?.message || error
                            );
                        }
                    })();
                }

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

                void notifyRenderUpdateCompleted(sock).catch(error => {
                    console.error("[SPIDER-MD] Update completion notification failed:", error?.message || error);
                });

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

                if (sessionLeaseLost) {
                    console.error("[SPIDER-MD] Reconnection cancelled because this instance no longer owns the WhatsApp session runtime lease.");
                    return;
                }

                if (
                    statusCode === DisconnectReason.loggedOut
                ) {
                    console.error(
                        "[SPIDER-MD] WhatsApp confirmed logout."
                    );

                    // Report the confirmed logout in every runtime. Termux previously
                    // invalidated its local credentials without notifying the pairing
                    // service, leaving the delivered session stuck as "connected".
                    if (SESSION_ID) {
                        await releaseSessionLease(SESSION_ID);
                        try {
                            await reportPairingSessionLoggedOut(SESSION_ID);
                        } catch (error) {
                            console.error(
                                "[SPIDER-MD] Pairing website may still show this session as connected:",
                                error?.message || error
                            );
                        }
                    } else {
                        console.error(
                            "[SPIDER-MD] Cannot update pairing website: SESSION_ID is unavailable."
                        );
                    }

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

        // Acquire a distributed lease before restoring or opening this WhatsApp session.
        // This prevents a second deployment from connecting with the same Session ID.
        if (SESSION_ID) {
            await acquireSessionLease(SESSION_ID);
            startSessionLeaseHeartbeat(SESSION_ID, () => {
                sessionLeaseLost = true;
                void shutdown("SESSION_LEASE_LOST");
            });
        }

        // Restore remote authentication if necessary.
        const restoredAuth = await prepareSession();

        if (shuttingDown) return;

        const {
            state,
            saveCreds
        } = restoredAuth || await useMultiFileAuthState(
            SESSION_DIRECTORY
        );

        // Keep the last known Status audience in the authenticated key store.
        // Baileys persists the app-state version, but not the decoded setting.
        const savedStatusPrivacy = await state.keys.get(
            "spider-md-status-privacy",
            ["current"]
        );

        const savedStatusContacts = await state.keys.get(
            "spider-md-status-contacts",
            ["current"]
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
        resetStatusAudienceState();

        if (savedStatusPrivacy?.current) {
            updateStatusPrivacySetting(savedStatusPrivacy.current);
        }

        if (restoreStatusAudienceSnapshot(savedStatusContacts?.current)) {
            console.log("[SPIDER-MD] Restored complete WhatsApp Status contact snapshot.");
        }

        // Save updated credentials.
        sock.ev.on(
            "creds.update",
            saveCreds
        );

        sock.ev.on("contacts.upsert", contacts => {
            if (activeSocket !== sock || !Array.isArray(contacts)) return;

            updateStatusContacts(contacts);

            for (const contact of contacts) {
                const contactId = String(contact?.id || "").trim();
                const phoneJid = String(contact?.phoneNumber || "").trim();
                const isSupportedJid = value =>
                    /@(?:s\.whatsapp\.net|lid)$/i.test(value);

                // Prefer Baileys 7's contact.id (which may be a @lid JID).
                // Keep phoneNumber as the alternate mapping when available.
                const preferredJid = isSupportedJid(contactId)
                    ? contactId
                    : phoneJid;
                const alternateJid = preferredJid === contactId
                    ? phoneJid
                    : contactId;

                if (!isSupportedJid(preferredJid)) continue;

                void saveContact(
                    alternateJid,
                    preferredJid,
                    contact.name || contact.notify || contact.verifiedName
                ).catch(error => {
                    console.warn(
                        "[SPIDER-MD] Contact cache update failed:",
                        error?.message || error
                    );
                });
            }

            if (areStatusContactsComplete()) {
                void persistStatusContacts().catch(error => {
                    console.error("[SPIDER-MD] Failed to persist updated Status contacts:", error?.message || error);
                });
            }
        });

        sock.ev.on("contacts.update", contacts => {
            if (activeSocket !== sock || !Array.isArray(contacts)) return;
            updateStatusContacts(contacts);

            if (areStatusContactsComplete()) {
                void persistStatusContacts().catch(error => {
                    console.error("[SPIDER-MD] Failed to persist updated Status contacts:", error?.message || error);
                });
            }
        });

        const persistStatusContacts = async () => {
            if (!areStatusContactsComplete()) return;

            await state.keys.set({
                "spider-md-status-contacts": {
                    current: getStatusAudienceSnapshot()
                }
            });
        };

        sock.ev.on("messaging-history.set", ({
            contacts = [],
            lidPnMappings = []
        } = {}) => {
            if (activeSocket !== sock) return;

            updateStatusContacts(contacts);

            for (const mapping of lidPnMappings) {
                updateStatusLidMapping(mapping);
            }

            if (areStatusContactsComplete()) {
                void persistStatusContacts().catch(error => {
                    console.error(
                        "[SPIDER-MD] Failed to persist WhatsApp Status contacts:",
                        error?.message || error
                    );
                });
            }
        });

        sock.ev.on("messaging-history.status", event => {
            if (
                activeSocket !== sock ||
                event?.status !== "complete"
            ) return;

            // Baileys 7 reports completion separately from history chunks.
            // isLatest only describes a chunk and is not a completion signal.
            markStatusContactsComplete();

            void persistStatusContacts().then(() => {
                const snapshot = getStatusAudienceSnapshot();
                console.log(
                    "[SPIDER-MD] WhatsApp contact history sync completed and saved:",
                    snapshot.contacts.length,
                    "contacts and",
                    snapshot.mappings.length,
                    "LID mappings."
                );
            }).catch(error => {
                console.error(
                    "[SPIDER-MD] Failed to save completed WhatsApp contact snapshot:",
                    error?.message || error
                );
            });
        });

        sock.ev.on("lid-mapping.update", mapping => {
            if (activeSocket !== sock) return;
            updateStatusLidMapping(mapping);

            if (areStatusContactsComplete()) {
                void persistStatusContacts().catch(error => {
                    console.error("[SPIDER-MD] Failed to persist updated Status LID mapping:", error?.message || error);
                });
            }
        });

        sock.ev.on("settings.update", event => {
            if (
                activeSocket !== sock ||
                event?.setting !== "statusPrivacy"
            ) return;

            updateStatusPrivacySetting(event.value);

            void state.keys.set({
                "spider-md-status-privacy": {
                    current: event.value
                }
            }).catch(error => {
                console.error(
                    "[SPIDER-MD] Failed to persist WhatsApp Status privacy settings:",
                    error?.message || error
                );
            });

            console.log(
                "[SPIDER-MD] WhatsApp Status privacy settings synchronized."
            );
        });

        // Start Manage scheduler.
        startManageScheduler(sock);

        // Register all existing event listeners.
        registerParticipantListener(sock);
        registerCallListener(sock);
        registerMessageUpdateListener(sock);

        registerMessageListener(sock);

        registerConnectionListener(
            sock,
            hadRegisteredSession,
            state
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

    await releaseSessionLease(SESSION_ID);
    healthServer.close();

    try {
        await closeDatabase();
    } catch (error) {
        console.error("[SPIDER-MD] Database shutdown error:", error);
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
        const databaseStatus = await initializeDatabase();

        console.log(
            databaseStatus.enabled
                ? `[SPIDER-MD] Database initialized (${databaseStatus.type}).`
                : "[SPIDER-MD] Using existing JSON storage compatibility mode."
        );

        try {
            const externalPluginCount = await initializeExternalPlugins();
            console.log(`[SPIDER-MD] External plugins restored from database: ${externalPluginCount}`);
        } catch (error) {
            console.error("[SPIDER-MD] External plugin database restore failed; continuing startup:", error?.message || error);
        }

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
