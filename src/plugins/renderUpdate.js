const RENDER_API_BASE = "https://api.render.com/v1";

async function sendReply(sock, message, text) {
    const jid = message?.key?.remoteJid;

    if (!jid) {
        throw new Error("Message chat JID is missing.");
    }

    return sock.sendMessage(
        jid,
        { text },
        { quoted: message }
    );
}

export const renderUpdatePlugin = {
    name: "update",
    aliases: ["redeploy"],
    category: "OWNER",
    description: "Trigger a fresh deployment of this Render service",
    ownerOnly: true,

    async execute(sock, message) {
        if (!process.env.RENDER) {
            return sendReply(
                sock,
                message,
                "This command is available only when SPIDER-MD is hosted on Render."
            );
        }

        const apiKey = String(process.env.RENDER_API_KEY || "").trim();
        const serviceId = String(process.env.RENDER_SERVICE_ID || "").trim();

        if (!apiKey) {
            return sendReply(
                sock,
                message,
                "Render update is not configured. Add your private RENDER_API_KEY in Render Environment."
            );
        }

        if (!serviceId) {
            return sendReply(
                sock,
                message,
                "Render did not provide RENDER_SERVICE_ID. Check that this is running as a Render service."
            );
        }

        await sendReply(sock, message, "Requesting a new Render deployment...");

        try {
            const response = await fetch(
                `${RENDER_API_BASE}/services/${encodeURIComponent(serviceId)}/deploys`,
                {
                    method: "POST",
                    headers: {
                        "Authorization": `Bearer ${apiKey}`,
                        "Accept": "application/json",
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({ clearCache: "clear" }),
                    signal: AbortSignal.timeout(20000)
                }
            );

            const result = await response.json().catch(() => ({}));

            if (!response.ok) {
                const detail = result?.message || result?.error || `HTTP ${response.status}`;
                return sendReply(
                    sock,
                    message,
                    `Render rejected the deployment request: ${String(detail).slice(0, 300)}\nCheck that your API key has permission to run deployments.`
                );
            }

            const deploy = result?.deploy || result;
            const deployId = deploy?.id || "accepted";
            const status = deploy?.status || "queued";

            return sendReply(
                sock,
                message,
                `Render deployment accepted.\nDeploy ID: ${deployId}\nStatus: ${status}\nCheck your Render Deploys page for the final result.`
            );
        } catch (error) {
            console.error("[SPIDER-MD] Render update failed:", error.message);
            return sendReply(
                sock,
                message,
                "Could not reach the Render API. Check the service network connection and try again."
            );
        }
    }
};
