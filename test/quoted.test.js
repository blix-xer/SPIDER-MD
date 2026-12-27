import test from "node:test";
import assert from "node:assert/strict";
import { whatsappPlugins } from "../src/plugins/whatsapp.js";

const quotedCommand = whatsappPlugins.find(plugin => plugin.name === "quoted");

test("quoted returns the text from the message quoted by the replied-to message", async () => {
    const sent = [];
    const originalText = "  exact text stays\nwith its line break  ";
    const message = {
        key: {
            remoteJid: "120000000000000000@g.us",
            id: "command-message"
        },
        message: {
            extendedTextMessage: {
                text: ".quoted",
                contextInfo: {
                    stanzaId: "replied-message",
                    participant: "120000000000000001@s.whatsapp.net",
                    quotedMessage: {
                        extendedTextMessage: {
                            text: "This message replies to another message",
                            contextInfo: {
                                stanzaId: "original-message",
                                quotedMessage: {
                                    conversation: originalText
                                }
                            }
                        }
                    }
                }
            }
        }
    };
    const sock = {
        sendMessage: async (...args) => {
            sent.push(args);
        }
    };

    await quotedCommand.execute(sock, message, [], {});

    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0][1], { text: originalText });
    assert.deepEqual(sent[0][2], { quoted: message });
});

test("quoted explains when the replied-to message has no earlier quote", async () => {
    const sent = [];
    const message = {
        key: { remoteJid: "120000000000000000@g.us", id: "command-message" },
        message: {
            extendedTextMessage: {
                text: ".quoted",
                contextInfo: {
                    stanzaId: "replied-message",
                    quotedMessage: { conversation: "A normal message" }
                }
            }
        }
    };
    const sock = {
        sendMessage: async (...args) => {
            sent.push(args);
        }
    };

    await quotedCommand.execute(sock, message, [], {});

    assert.equal(sent.length, 1);
    assert.match(sent[0][1].text, /does not contain an earlier quoted message/i);
});


test("quoted recovers nested quote metadata from the incoming-message cache", async () => {
    const sent = [];
    const chat = "120000000000000000@g.us";
    const repliedId = "cached-replied-message";
    const originalText = "Recovered from the complete cached message";

    const { storeIncomingMessage } = await import("../src/utils/messageStore.js");
    storeIncomingMessage({
        key: {
            remoteJid: chat,
            id: repliedId,
            participant: "120000000000000001@s.whatsapp.net"
        },
        message: {
            audioMessage: {
                contextInfo: {
                    stanzaId: "earlier-message",
                    quotedMessage: {
                        conversation: originalText
                    }
                }
            }
        }
    });

    const command = {
        key: { remoteJid: chat, id: "quoted-command" },
        message: {
            extendedTextMessage: {
                text: ".quoted",
                contextInfo: {
                    stanzaId: repliedId,
                    participant: "120000000000000001@s.whatsapp.net",
                    quotedMessage: {
                        extendedTextMessage: {
                            text: "Embedded payload without nested quote metadata"
                        }
                    }
                }
            }
        }
    };
    const sock = {
        sendMessage: async (...args) => {
            sent.push(args);
        }
    };

    await quotedCommand.execute(sock, command, [], {});

    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0][1], { text: originalText });
});

test("quoted is available to all users", () => {
    assert.equal(quotedCommand.ownerOnly, false);
});
