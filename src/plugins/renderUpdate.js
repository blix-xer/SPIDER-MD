import {
    deleteDocument,
    getDatabaseStatus,
    getDocument,
    setDocument
} from "../database/index.js";

const RENDER_API_BASE = "https://api.render.com/v1";
const GITHUB_API_BASE = "https://api.github.com";
const PENDING_UPDATE_KEY = "render_update_pending";
const UP_TO_DATE_MESSAGE = "𝘉𝘖𝘛 𝘐𝘚 𝘜𝘗 𝘛𝘖 𝘋𝘈𝘛𝘌!";
const UPDATING_MESSAGE = "𝘜𝘗𝘋𝘈𝘛𝘐𝘕𝘎....";
const UPDATED_MESSAGE =
    "𝘉𝘖𝘛 𝘐𝘚 𝘜𝘗𝘋𝘈𝘛𝘌𝘋. 𝘠𝘖𝘜 𝘊𝘈𝘕 𝘊𝘖𝘕𝘛𝘐𝘕𝘜𝘌 𝘜𝘚𝘐𝘕𝘎 𝘛𝘏𝘌 𝘉𝘖𝘛";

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

async function fetchJson(url, headers = {}) {
    const response = await fetch(url, {
        headers: {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "SPIDER-MD-Updater",
            ...headers
        },
        signal: AbortSignal.timeout(15000)
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        const detail = data?.message || data?.error || `HTTP ${response.status}`;
        throw new Error(String(detail).slice(0, 240));
    }

    return data;
}

async function getAvailableUpdates() {
    const repo = String(process.env.RENDER_GIT_REPO_SLUG || "").trim();
    const branch = String(process.env.RENDER_GIT_BRANCH || "main").trim();
    const deployedCommit = String(process.env.RENDER_GIT_COMMIT || "").trim();

    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        throw new Error("Render did not provide a valid RENDER_GIT_REPO_SLUG.");
    }

    if (!branch || !deployedCommit) {
        throw new Error("Render's deployed Git branch or commit information is unavailable.");
    }

    const encodedBranch = encodeURIComponent(branch);
    const repositoryUrl = `${GITHUB_API_BASE}/repos/${repo}`;

    const latest = await fetchJson(
        `${repositoryUrl}/commits/${encodedBranch}`,
    );

    const comparison = await fetchJson(
        `${repositoryUrl}/compare/${encodeURIComponent(deployedCommit)}...${encodedBranch}`,
    );

    const aheadBy = Number(comparison?.ahead_by || 0);
    const commits = Array.isArray(comparison?.commits)
        ? comparison.commits
        : [];

    if (aheadBy > 0 && commits.length === 0) {
        throw new Error("GitHub found newer commits but did not return their update details.");
    }

    return {
        repository: repo,
        branch,
        deployedCommit,
        latestCommit: String(latest?.sha || "").trim(),
        aheadBy,
        commits
    };
}

function formatCommit(commit, index) {
    const sha = String(commit?.sha || "").slice(0, 7);
    const subject = String(commit?.commit?.message || "Update")
        .split(/\r?\n/, 1)[0]
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 150);

    return `${index + 1}. ${subject || "Update"} (${sha})`;
}

async function showAvailableUpdates(sock, message, updateInfo) {
    if (updateInfo.aheadBy <= 0) {
        return sendReply(sock, message, UP_TO_DATE_MESSAGE);
    }

    const visibleCommits = updateInfo.commits.slice(0, 35);
    const lines = visibleCommits.map(formatCommit);
    const remaining = Math.max(0, updateInfo.aheadBy - visibleCommits.length);

    let response =
        `SPIDER-MD UPDATES AVAILABLE: ${updateInfo.aheadBy}\n\n` +
        lines.join("\n");

    if (remaining > 0) {
        response += `\n\nAnd ${remaining} more update(s) are available.`;
    }

    response += "\n\nUse .update now to install these updates.";

    return sendReply(sock, message, response);
}

async function resolveRenderServiceId(apiKey) {
    const automaticId = String(process.env.RENDER_SERVICE_ID || "").trim();
    if (automaticId) return automaticId;

    const serviceName = String(process.env.RENDER_NAME || "").trim();
    if (!serviceName) {
        throw new Error("Set RENDER_NAME to the exact service name shown in your Render dashboard.");
    }

    const response = await fetch(
        `${RENDER_API_BASE}/services?name=${encodeURIComponent(serviceName)}&limit=100`,
        {
            headers: {
                "Authorization": `Bearer ${apiKey}`,
                "Accept": "application/json"
            },
            signal: AbortSignal.timeout(15000)
        }
    );
    const services = await response.json().catch(() => []);
    if (!response.ok) {
        const detail = services?.message || services?.error || `HTTP ${response.status}`;
        throw new Error(`Could not find the Render service: ${String(detail).slice(0, 200)}`);
    }

    const match = Array.isArray(services)
        ? services.find(item => String(item?.service?.name || "").toLowerCase() === serviceName.toLowerCase())
        : null;
    const serviceId = String(match?.service?.id || "").trim();
    if (!serviceId) {
        throw new Error(`No Render service named "${serviceName}" was found for this API key.`);
    }
    return serviceId;
}

async function triggerUpdate(sock, message, updateInfo) {
    const apiKey = String(process.env.RENDER_API_KEY || "").trim();

    if (!apiKey) {
        return sendReply(
            sock,
            message,
            "Render update is not configured. Add RENDER_API_KEY in Render Environment."
        );
    }

    const serviceId = await resolveRenderServiceId(apiKey);

    if (!serviceId) {
        return sendReply(
            sock,
            message,
            "Render did not provide RENDER_SERVICE_ID. Check that this is running as a Render service."
        );
    }

    const databaseStatus = getDatabaseStatus();
    if (!databaseStatus.enabled || !["postgres", "mongodb"].includes(databaseStatus.type)) {
        return sendReply(
            sock,
            message,
            "Update was not started because a persistent PostgreSQL or MongoDB DATABASE_URL is required to preserve the completion message across the Render restart."
        );
    }

    const jid = message?.key?.remoteJid;
    if (!jid) {
        throw new Error("Message chat JID is missing.");
    }

    const existingPending = await getDocument(PENDING_UPDATE_KEY);
    if (existingPending?.targetCommit) {
        return sendReply(
            sock,
            message,
            "An update is already in progress. Wait for the bot to reconnect before trying again."
        );
    }

    const pending = {
        chatJid: jid,
        targetCommit: updateInfo.latestCommit,
        requestedAt: Date.now()
    };

    await setDocument(PENDING_UPDATE_KEY, pending);

    try {
        await sendReply(sock, message, UPDATING_MESSAGE);

        const response = await fetch(
            `${RENDER_API_BASE}/services/${encodeURIComponent(serviceId)}/deploys`,
            {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${apiKey}`,
                    "Accept": "application/json",
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    commitId: updateInfo.latestCommit,
                    clearCache: "do_not_clear"
                }),
                signal: AbortSignal.timeout(20000)
            }
        );

        const result = await response.json().catch(() => ({}));

        if (!response.ok) {
            const detail = result?.message || result?.error || `HTTP ${response.status}`;
            throw new Error(String(detail).slice(0, 300));
        }
    } catch (error) {
        await deleteDocument(PENDING_UPDATE_KEY).catch(() => {});
        console.error("[SPIDER-MD] Render update request failed:", error?.message || error);

        return sendReply(
            sock,
            message,
            `The update could not be started: ${String(error?.message || "Render API error").slice(0, 250)}`
        );
    }
}

export async function notifyRenderUpdateCompleted(sock) {
    if (!process.env.RENDER) return;

    const pending = await getDocument(PENDING_UPDATE_KEY);
    if (!pending?.chatJid || !pending?.targetCommit) return;

    const runningCommit = String(process.env.RENDER_GIT_COMMIT || "").trim();
    if (!runningCommit || runningCommit !== pending.targetCommit) {
        return;
    }

    await sock.sendMessage(pending.chatJid, {
        text: UPDATED_MESSAGE
    });

    await deleteDocument(PENDING_UPDATE_KEY);
    console.log("[SPIDER-MD] Update completion message delivered.");
}

export const renderUpdatePlugin = {
    name: "update",
    aliases: ["redeploy"],
    category: "OWNER",
    description: "Check for SPIDER-MD updates or install available updates",
    ownerOnly: true,

    async execute(sock, message, args = []) {
        if (!process.env.RENDER) {
            return sendReply(
                sock,
                message,
                "This command is available only when SPIDER-MD is hosted on Render."
            );
        }

        try {
            const updateInfo = await getAvailableUpdates();

            if (!updateInfo.latestCommit) {
                return sendReply(sock, message, "Could not identify the latest commit on this Render branch.");
            }

            if (args[0]?.toLowerCase() === "now") {
                if (updateInfo.aheadBy <= 0) {
                    return sendReply(sock, message, UP_TO_DATE_MESSAGE);
                }

                return triggerUpdate(sock, message, updateInfo);
            }

            return showAvailableUpdates(sock, message, updateInfo);
        } catch (error) {
            console.error("[SPIDER-MD] Update check failed:", error?.message || error);
            return sendReply(
                sock,
                message,
                `Could not check for updates: ${String(error?.message || "GitHub request failed").slice(0, 250)}`
            );
        }
    }
};
