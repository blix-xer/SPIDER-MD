const REPOSITORY_API = "https://api.github.com/repos/blix-xer/SPIDER-MD";
const REPOSITORY_URL = "https://github.com/blix-xer/SPIDER-MD";
const SUPPORT_GROUP = "https://chat.whatsapp.com/LgfqVRkygU892mQxtCFWVM?s=cl&p=a&iam=2";
const REPOSITORY_LOGO_URL = "https://raw.githubusercontent.com/blix-xer/SPIDER-MD/main/assets/spider-md-logo-8k.svg";
const LEGACY_REPOSITORY_LOGO_URL = "https://raw.githubusercontent.com/blix-xer/SPIDER-MD/main/assets/spider-md-logo.jpg";
const REQUEST_TIMEOUT_MS = 12000;

function clean(value, fallback = "N/A") {
    const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    return text || fallback;
}

async function sendReply(sock, message, text) {
    const jid = message?.key?.remoteJid;
    if (!jid) throw new Error("Message chat JID is missing.");
    return sock.sendMessage(jid, { text }, { quoted: message });
}

async function sendRepositoryCard(sock, message, caption) {
    const jid = message?.key?.remoteJid;
    if (!jid) throw new Error("Message chat JID is missing.");

    try {
        return await sock.sendMessage(
            jid,
            {
                image: { url: REPOSITORY_LOGO_URL },
                caption
            },
            { quoted: message }
        );
    } catch (error) {
        console.error("[SPIDER-MD] 8K repository logo delivery failed; trying the legacy image:", error?.message || error);
        try {
            return await sock.sendMessage(
                jid,
                {
                    image: { url: LEGACY_REPOSITORY_LOGO_URL },
                    caption
                },
                { quoted: message }
            );
        } catch (fallbackError) {
            console.error("[SPIDER-MD] Legacy repository logo delivery failed; sending text fallback:", fallbackError?.message || fallbackError);
            return sendReply(sock, message, caption);
        }
    }
}

export const repoPlugin = {
    name: "repo",
    category: "GENERAL",
    description: "Show SPIDER-MD logo, live repository details and support group",

    async execute(sock, message) {
        try {
            const response = await fetch(REPOSITORY_API, {
                headers: {
                    accept: "application/vnd.github+json",
                    "user-agent": "SPIDER-MD"
                },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });

            if (response.status === 403 || response.status === 429) {
                return sendReply(sock, message, "_GitHub rate limit reached. Please try again later._");
            }
            if (!response.ok) {
                throw new Error("GitHub returned HTTP " + response.status + ".");
            }

            const repository = await response.json();
            const lines = [
                "*SPIDER-MD*",
                clean(repository.description, "A modular WhatsApp automation bot."),
                "",
                "*Stars:* " + Number(repository.stargazers_count || 0).toLocaleString("en-US"),
                "*Forks:* " + Number(repository.forks_count || 0).toLocaleString("en-US"),
                "*Watchers:* " + Number(repository.subscribers_count || 0).toLocaleString("en-US"),
                "*Language:* " + clean(repository.language),
                "*Open issues:* " + Number(repository.open_issues_count || 0).toLocaleString("en-US"),
                "",
                "*Repository:* " + REPOSITORY_URL,
                "*Support group:* " + SUPPORT_GROUP
            ];

            return sendRepositoryCard(sock, message, lines.join("\n"));
        } catch (error) {
            console.error("[SPIDER-MD] Repository command failed:", error?.message || error);
            return sendReply(sock, message, "_Unable to fetch repository details right now. Please try again later._");
        }
    }
};
