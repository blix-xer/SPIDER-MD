import makeWASocket, * as baileys from "@whiskeysockets/baileys";

/*
 * Central Baileys entry point.
 *
 * Keep the WhatsApp protocol dependency in one place so socket startup,
 * session serialization, and future protocol utilities always use the same
 * installed implementation. The package remains the official
 * @whiskeysockets/baileys dependency; this module does not change auth state
 * formats or connection behavior.
 */

export const BAILEYS_PACKAGE_NAME = "@whiskeysockets/baileys";
export const BAILEYS_PACKAGE_VERSION = "7.3.0";

export const {
    BufferJSON,
    downloadMediaMessage,
    DisconnectReason,
    fetchLatestWaWebVersion,
    proto,
    useMultiFileAuthState
} = baileys;

export { makeWASocket };
export default makeWASocket;
