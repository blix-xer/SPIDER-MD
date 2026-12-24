import assert from "node:assert/strict";
import { test } from "node:test";

import { handleStatusAutomation } from "../src/utils/statusAutomation.js";

function makeStatus(id, overrides = {}) {
    return {
        key: {
            remoteJid: "status@broadcast",
            id,
            participant: "919876543210@s.whatsapp.net",
            fromMe: false
        },
        message: {
            imageMessage: {
                caption: "Status update"
            }
        },
        ...overrides
    };
}

test("views, reacts to, and replies to an eligible personal status", async () => {
    const readCalls = [];
    const sendCalls = [];

    const sock = {
        user: {
            id: "918000000000:4@s.whatsapp.net"
        },
        async readMessages(keys) {
            readCalls.push(keys);
        },
        async sendMessage(...args) {
            sendCalls.push(args);
        }
    };

    const status = makeStatus("status-test-all");
    const settings = {
        autoStatusView: true,
        statusReaction: true,
        statusReactionEmojis: ["🔥"],
        statusReply: true,
        statusReplyMessage: "Nice status!"
    };

    await handleStatusAutomation(sock, status, settings);

    assert.equal(readCalls.length, 1);
    assert.equal(readCalls[0][0].participant, status.key.participant);
    assert.equal(sendCalls.length, 2);
    assert.equal(sendCalls[0][0], "status@broadcast");
    assert.equal(sendCalls[0][1].react.text, "🔥");
    assert.equal(sendCalls[1][0], status.key.participant);
    assert.equal(sendCalls[1][1].text, "Nice status!");
});

test("does not process the bot's own or group statuses", async () => {
    let actions = 0;
    const sock = {
        user: { id: "918000000000:2@s.whatsapp.net" },
        async readMessages() { actions++; },
        async sendMessage() { actions++; }
    };
    const settings = {
        autoStatusView: true,
        statusReaction: true,
        statusReply: true,
        statusReplyMessage: "Hello"
    };

    await handleStatusAutomation(
        sock,
        makeStatus("status-test-own", {
            key: {
                remoteJid: "status@broadcast",
                id: "status-test-own",
                participant: "918000000000@s.whatsapp.net",
                fromMe: false
            }
        }),
        settings
    );

    await handleStatusAutomation(
        sock,
        makeStatus("status-test-group", {
            message: {
                groupStatusMessageV2: {}
            }
        }),
        settings
    );

    assert.equal(actions, 0);
});

test("does not repeat actions for duplicate status events", async () => {
    let reads = 0;
    const sock = {
        user: { id: "918000000000@s.whatsapp.net" },
        async readMessages() { reads++; }
    };
    const status = makeStatus("status-test-duplicate");
    const settings = {
        autoStatusView: true,
        statusReaction: false,
        statusReply: false
    };

    await handleStatusAutomation(sock, status, settings);
    await handleStatusAutomation(sock, status, settings);

    assert.equal(reads, 1);
});

test("ignores ordinary chat messages", async () => {
    let reads = 0;
    const sock = {
        async readMessages() { reads++; }
    };

    const result = await handleStatusAutomation(
        sock,
        {
            key: {
                remoteJid: "919876543210@s.whatsapp.net",
                id: "ordinary-message"
            }
        },
        { autoStatusView: true }
    );

    assert.equal(result, false);
    assert.equal(reads, 0);
});
