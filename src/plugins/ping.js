export const ping = {
    name: "ping",
    aliases: ["p"],
    category: "GENERAL",
    description: "Check bot response speed",

    async execute(sock, message) {
        const jid = message.key.remoteJid;

        try {
            // Match Jarvis: measure only the initial WhatsApp send acknowledgement.
            const start = new Date().getTime();
            const sent = await sock.sendMessage(jid, {
                text: "*𝆺𝅥 running 𝆺𝅥*"
            });
            const end = new Date().getTime();

            return await sock.sendMessage(jid, {
                text: "*☇ ꜱᴩᷨᴇͦᴇͭᴅ ☁ :* " + (end - start) + " *ᴍꜱ* ",
                edit: sent.key
            });
        } catch (error) {
            console.error("[SPIDER-MD] Ping error:", error);

            return await sock.sendMessage(jid, {
                text: "PING FAILED"
            });
        }
    }
};
