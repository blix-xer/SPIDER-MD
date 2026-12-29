import test from "node:test";
import assert from "node:assert/strict";
import { ping } from "../src/plugins/ping.js";

test("ping follows Jarvis send-then-edit timing in PMs and groups", async () => {
    const originalNow = Date.now;
    const times = [1000, 1100, 2050, 2150];
    Date.now = () => times.shift();

    try {
        for (const jid of [
            "918000000000@s.whatsapp.net",
            "120363000000000000@g.us"
        ]) {
            const calls = [];
            const sock = {
                async sendMessage(...args) {
                    calls.push(args);
                    if (calls.length === 1) {
                        return { key: { id: "temporary-message" } };
                    }
                    return { key: { id: "edited-message" } };
                }
            };

            await ping.execute(sock, {
                key: { remoteJid: jid, id: "incoming-command" }
            });

            assert.equal(calls.length, 2);
            assert.equal(calls[0][0], jid);
            assert.deepEqual(calls[0][1], { text: "*𝆺𝅥 running 𝆺𝅥*" });
            assert.equal(calls.length > 0 ? calls[0].length : 0, 2);
            assert.equal(calls[1][0], jid);
            assert.deepEqual(calls[1][1], {
                text: "*☇ ꜱᴩᷨᴇͦᴇͭᴅ ☁ :* 100 *ᴍꜱ* ",
                edit: { id: "temporary-message" }
            });
            assert.equal(calls[1].length, 2);
        }
    } finally {
        Date.now = originalNow;
    }
});
