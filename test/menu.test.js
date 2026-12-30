import test from "node:test";
import assert from "node:assert/strict";
import { menu } from "../src/plugins/menu.js";

test("menu renders plugin count and categories without a scope error", async () => {
    const sent = [];
    const sock = {
        async sendMessage(...args) {
            sent.push(args);
            return { key: { id: "menu-message" } };
        }
    };
    const message = {
        key: { remoteJid: "918000000000@s.whatsapp.net", id: "menu-command" },
        message: { conversation: ".menu" },
        pushName: "Test"
    };
    const plugins = [
        { name: "ping", category: "GENERAL", aliases: ["p"] },
        { name: "translate", category: "TOOLS" }
    ];

    await assert.doesNotReject(() =>
        menu.execute(sock, message, [], { plugins })
    );

    assert.equal(sent.length, 1);
    const payload = sent[0][1];
    const menuText = payload.text || payload.caption || "";

    assert.match(menuText, /\*PLUGINS\* : 2/);
    assert.match(menuText, /➛ ping/);
    assert.match(menuText, /➛ translate/);
});
