/**
 * SPIDER-MD external plugin template
 *
 * Save this file as plugin.js or index.js in a public GitHub Gist.
 * Install it with: .plugin "https://gist.github.com/OWNER/GIST_ID"
 *
 * External plugin code runs inside the bot process with the bot process'
 * permissions. Only install code you have personally reviewed and trust.
 */

export default {
    name: "example",
    aliases: [],
    category: "EXTERNAL",
    description: "A simple SPIDER-MD external plugin",

    async execute(sock, message, args) {
        await sock.sendMessage(
            message.key.remoteJid,
            { text: "External SPIDER-MD plugin is working." },
            { quoted: message }
        );
    }
};
