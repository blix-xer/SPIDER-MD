import test from "node:test";
import assert from "node:assert/strict";
import { whatsappPlugins } from "../src/plugins/whatsapp.js";

const whoisCommand = whatsappPlugins.find(plugin => plugin.name === "whois");

test("whois accepts a phone number argument and shows available public profile details", async () => {
    const sent = [];
    const targetNumber = "911234567891";
    const sock = {
        contacts: {
            [`${targetNumber}@s.whatsapp.net`]: { name: "Public Contact" }
        },
        profilePictureUrl: async () => {
            throw new Error("Profile picture is private");
        },
        fetchStatus: async () => [{
            status: { status: "Available", setAt: "2026-01-01T00:00:00.000Z" }
        }],
        getBusinessProfile: async () => null,
        sendMessage: async (...args) => {
            sent.push(args);
        }
    };
    const message = {
        key: {
            remoteJid: "120000000000000000@g.us",
            id: "whois-command"
        },
        message: {
            conversation: ".whois 911234567891"
        }
    };

    await whoisCommand.execute(sock, message, [targetNumber], {});

    assert.equal(sent.length, 1);
    assert.match(sent[0][1].text, new RegExp(targetNumber));
    assert.match(sent[0][1].text, /Public Contact/);
    assert.match(sent[0][1].text, /Available/);
    assert.match(sent[0][1].text, /Account Type:.*Personal/);
});

test("whois keeps unavailable profile fields private or unavailable", async () => {
    const sent = [];
    const targetNumber = "911234567891";
    const sock = {
        profilePictureUrl: async () => {
            throw new Error("Private");
        },
        fetchStatus: async () => {
            throw new Error("Status unavailable");
        },
        getBusinessProfile: async () => {
            throw new Error("Business profile unavailable");
        },
        sendMessage: async (...args) => {
            sent.push(args);
        }
    };
    const message = {
        key: {
            remoteJid: "120000000000000000@g.us",
            id: "whois-command"
        },
        message: { conversation: ".whois 911234567891" }
    };

    await whoisCommand.execute(sock, message, [targetNumber], {});

    assert.equal(sent.length, 1);
    assert.match(sent[0][1].text, /Private or unavailable/);
});
