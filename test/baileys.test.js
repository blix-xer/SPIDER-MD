import test from "node:test";
import assert from "node:assert/strict";

import makeWASocket, {
    BAILEYS_PACKAGE_NAME,
    BAILEYS_PACKAGE_VERSION,
    BufferJSON,
    downloadMediaMessage,
    DisconnectReason,
    fetchLatestWaWebVersion,
    proto,
    useMultiFileAuthState
} from "../src/utils/baileys.js";

test("central Baileys loader exposes the APIs used by SPIDER-MD", () => {
    assert.equal(typeof makeWASocket, "function");
    assert.equal(typeof downloadMediaMessage, "function");
    assert.equal(typeof useMultiFileAuthState, "function");
    assert.equal(typeof fetchLatestWaWebVersion, "function");
    assert.ok(DisconnectReason);
    assert.ok(BufferJSON);
    assert.ok(proto);
    assert.equal(BAILEYS_PACKAGE_NAME, "@whiskeysockets/baileys");
    assert.equal(BAILEYS_PACKAGE_VERSION, "7.3.0");
});
