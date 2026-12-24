import test from "node:test";
import assert from "node:assert/strict";
import {
    formatAfkReply,
    isAfkCommand,
    isBotMentioned
} from "../src/plugins/afk.js";

test("AFK command detection respects the configured prefix", () => {
    assert.equal(isAfkCommand(".afk studying", "."), true);
    assert.equal(isAfkCommand(".back", "."), true);
    assert.equal(isAfkCommand("!afk", "!"), true);
    assert.equal(isAfkCommand(".afkward", "."), false);
    assert.equal(isAfkCommand("afk", "."), false);
});

test("AFK reply includes reason and elapsed time", () => {
    assert.equal(
        formatAfkReply("At school", 1, 60001),
        "I'm currently away.\n*Reason:* At school\n*Away for:* 1 minute"
    );
});

test("group AFK replies require a real bot mention", () => {
    const sock = { user: { id: "12345:2@s.whatsapp.net" } };
    const mentioned = {
        message: {
            extendedTextMessage: {
                contextInfo: { mentionedJid: ["12345@s.whatsapp.net"] }
            }
        }
    };
    const unrelated = {
        message: {
            extendedTextMessage: {
                contextInfo: { mentionedJid: ["99999@s.whatsapp.net"] }
            }
        }
    };
    assert.equal(isBotMentioned(mentioned, sock), true);
    assert.equal(isBotMentioned(unrelated, sock), false);
});
