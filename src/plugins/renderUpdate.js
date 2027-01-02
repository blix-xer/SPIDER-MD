import {
    deleteDocument,
    getDatabaseStatus,
    getDocument,
    setDocument
} from "../database/index.js";

const RENDER_API_BASE = "https://api.render.com/v1";
const PENDING_UPDATE_KEY = "render_update_pending";
const BOT_VERSION = "1.1.0";
const UP_TO_DATE_MESSAGE = `_SPIDER-MD is up to date (v${BOT_VERSION})._`;
const UPDATING_MESSAGE = "𝘜𝘗𝘋𝘈𝘛𝘐𝘕𝘎....";
const UPDATED_MESSAGE =
    "𝘉𝘖𝘛 𝘐𝘚 𝘜𝘗𝘋𝘈𝘛𝘌𝘋. 𝘠𝘖𝘜 𝘊𝘈𝘕 𝘊𝘖𝘕𝘛𝘐𝘕𝘜𝘌 𝘜𝘚𝘐𝘕𝘎 𝘛𝘏𝘌 𝘉𝘖𝘛";

export function getUpdateProvider(env = process.env) {
    if (env.RENDER || env.RENDER_SERVICE_ID || env.RENDER_EXTERNAL_URL) return "render";
    if (env.RAILWAY_SERVICE_ID && env.RAILWAY_ENVIRONMENT_ID) return "railway";
    if (env.SPIDER_UPDATE_HOOK_URL) return "webhook";
    return "unsupported";
}

export function getUpdateSetupError(provider, env = process.env) {
    if (provider === "render") {
        if (!String(env.RENDER_API_KEY || "").trim()) {
            return "Automatic installation is not configured: add RENDER_API_KEY to this Render service.";
        }
        if (!String(env.RENDER_SERVICE_ID || env.RENDER_NAME || "").trim()) {
            return "Automatic installation is not configured: set RENDER_SERVICE_ID or RENDER_NAME.";
        }
    } else if (provider === "railway") {
        if (!String(env.RAILWAY_API_TOKEN || env.RAILWAY_TOKEN || "").trim()) {
            return "Automatic installation is not configured: add RAILWAY_API_TOKEN to this Railway service, then try .update now again.";
        }
        if (!String(env.RAILWAY_SERVICE_ID || "").trim() ||
            !String(env.RAILWAY_ENVIRONMENT_ID || "").trim()) {
            return "Automatic installation is not configured: Railway service or environment ID is missing.";
        }
    } else if (provider === "webhook") {
        try {
            const hook = new URL(String(env.SPIDER_UPDATE_HOOK_URL || ""));
            if (hook.protocol !== "https:") return "SPIDER_UPDATE_HOOK_URL must use HTTPS.";
        } catch {
            return "SPIDER_UPDATE_HOOK_URL is missing or invalid.";
        }
    } else {
        return "This host has no configured automatic deployment method.";
    }
    return "";
}

export function getDeploymentSource(env = process.env) {
    const railwayRepo = [env.RAILWAY_GIT_REPO_OWNER, env.RAILWAY_GIT_REPO_NAME]
        .filter(Boolean).join("/");
    const repo = String(env.RENDER_GIT_REPO_SLUG || railwayRepo || env.SPIDER_GIT_REPO || "").trim();
    const branch = String(env.RENDER_GIT_BRANCH || env.RAILWAY_GIT_BRANCH || env.SPIDER_GIT_BRANCH || "main").trim();
    const deployedCommit = String(env.RENDER_GIT_COMMIT || env.RAILWAY_GIT_COMMIT_SHA || env.SPIDER_GIT_COMMIT || "").trim();

    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        throw new Error("The hosting platform did not provide a valid repository. Set SPIDER_GIT_REPO as owner/repository.");
    }
    if (!branch || !/^[A-Za-z0-9._/-]+$/.test(branch) || !deployedCommit) {
        throw new Error("The deployed Git branch or commit is unavailable. Set SPIDER_GIT_BRANCH and SPIDER_GIT_COMMIT if your host does not expose them.");
    }
    return { repo, branch, deployedCommit };
}

async function railwayGraphql(token, query, variables) {
    const response = await fetch("https://backboard.railway.com/graphql/v2", {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${token}`,
            "Content-Type": "application/json",
            "Accept": "application/json"
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.errors?.length || !payload?.data) {
        const detail = payload?.errors?.[0]?.message || `HTTP ${response.status}`;
        throw new Error(`Railway API request failed: ${String(detail).slice(0, 220)}`);
    }
    return payload.data;
}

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

async function githubJson(url) {
    const token = String(process.env.GITHUB_TOKEN || "").trim();
    const response = await fetch(url, {
        headers: {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(token ? { "Authorization": `Bearer ${token}` } : {})
        },
        signal: AbortSignal.timeout(20000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        const detail = payload?.message || `HTTP ${response.status}`;
        throw new Error(`GitHub API request failed: ${String(detail).slice(0, 220)}`);
    }
    return payload;
}

export async function getAvailableUpdates() {
    const { repo, branch, deployedCommit } = getDeploymentSource();
    const compareUrl = `https://api.github.com/repos/${repo}/compare/${encodeURIComponent(deployedCommit)}...${encodeURIComponent(branch)}`;
    const comparison = await githubJson(compareUrl);
    const latestCommit = String(comparison?.head?.sha || "").trim();
    if (!latestCommit) {
        throw new Error("GitHub did not return the latest commit for the deployment branch.");
    }

    let remoteVersion = BOT_VERSION;
    try {
        const packageInfo = await githubJson(
            `https://api.github.com/repos/${repo}/contents/package.json?ref=${encodeURIComponent(branch)}`
        );
        if (packageInfo?.content) {
            remoteVersion = JSON.parse(
                Buffer.from(packageInfo.content, "base64").toString("utf8")
            ).version || BOT_VERSION;
        }
    } catch (error) {
        console.warn("[SPIDER-MD] Could not read the remote package version:", error?.message || error);
    }

    const commits = Array.isArray(comparison?.commits)
        ? comparison.commits.map(item => ({
            hash: item?.sha || "",
            message: item?.commit?.message || "Update"
        }))
        : [];

    return {
        repository: repo,
        branch,
        deployedCommit,
        latestCommit,
        remoteVersion,
        aheadBy: Number(comparison?.ahead_by || 0),
        commits
    };
}

function formatCommit(commit, index) {
    const sha = String(commit?.hash || commit?.sha || "").slice(0, 7);
    const subject = String(commit?.message || commit?.commit?.message || "Update")
        .split(/\r?\n/, 1)[0]
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 150);

    return `${index + 1} ●  ${subject || "Update"} (${sha})`;
}

async function showAvailableUpdates(sock, message, updateInfo) {
    if (updateInfo.aheadBy <= 0) {
        return sendReply(sock, message, UP_TO_DATE_MESSAGE);
    }

    const visibleCommits = updateInfo.commits.slice(0, 35);
    const remaining = Math.max(0, updateInfo.aheadBy - visibleCommits.length);
    const isNewVersion = updateInfo.remoteVersion !== BOT_VERSION;
    let response = isNewVersion
        ? `*New version available for SPIDER-MD*\n\n_v${BOT_VERSION} ➜ v${updateInfo.remoteVersion}_\n\n`
        : `*Beta update available for SPIDER-MD*\n\n_v${BOT_VERSION} (beta)_\n\n`;

    response += visibleCommits.map(formatCommit).join("\n");
    if (remaining > 0) {
        response += `\nAnd ${remaining} more update(s) are available.`;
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
    const provider = getUpdateProvider();
    const databaseStatus = getDatabaseStatus();
    if (!databaseStatus.enabled || !["postgres", "mongodb"].includes(databaseStatus.type)) {
        return sendReply(
            sock,
            message,
            "Update was not started because a persistent PostgreSQL or MongoDB DATABASE_URL is required to preserve the completion message across the restart."
        );
    }

    const jid = message?.key?.remoteJid;
    if (!jid) throw new Error("Message chat JID is missing.");

    const existingPending = await getDocument(PENDING_UPDATE_KEY);
    if (existingPending?.targetCommit) {
        return sendReply(sock, message, "An update is already in progress. Wait for the bot to reconnect before trying again.");
    }

    const pending = {
        chatJid: jid,
        targetCommit: updateInfo.latestCommit,
        provider,
        stage: "requesting",
        requestedAt: Date.now()
    };
    await setDocument(PENDING_UPDATE_KEY, pending);
    let deploymentAccepted = false;

    try {
        await sendReply(sock, message, UPDATING_MESSAGE);

        if (provider === "render") {
            const apiKey = String(process.env.RENDER_API_KEY || "").trim();
            if (!apiKey) throw new Error("Add RENDER_API_KEY to the Render service environment.");
            const serviceId = await resolveRenderServiceId(apiKey);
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
                throw new Error(`Render deploy request failed: ${String(detail).slice(0, 220)}`);
            }
            pending.deploymentId = String(result?.id || result?.deploy?.id || "").trim() || null;
        } else if (provider === "railway") {
            const token = String(process.env.RAILWAY_API_TOKEN || process.env.RAILWAY_TOKEN || "").trim();
            const serviceId = String(process.env.RAILWAY_SERVICE_ID || "").trim();
            const environmentId = String(process.env.RAILWAY_ENVIRONMENT_ID || "").trim();
            if (!token) throw new Error("Add a Railway project token as RAILWAY_API_TOKEN.");
            if (!serviceId || !environmentId) throw new Error("Railway service and environment identifiers are unavailable.");
            const query = "mutation DeploySpider($serviceId: String!, $environmentId: String!, $commitSha: String!) { serviceInstanceDeployV2(serviceId: $serviceId, environmentId: $environmentId, commitSha: $commitSha) }";
            const result = await railwayGraphql(token, query, {
                serviceId,
                environmentId,
                commitSha: updateInfo.latestCommit
            });
            if (!result?.serviceInstanceDeployV2) {
                throw new Error("Railway did not return a deployment ID.");
            }
            pending.deploymentId = String(result.serviceInstanceDeployV2);
        } else if (provider === "webhook") {
            const hook = new URL(String(process.env.SPIDER_UPDATE_HOOK_URL || ""));
            if (hook.protocol !== "https:") throw new Error("SPIDER_UPDATE_HOOK_URL must use HTTPS.");
            const method = String(process.env.SPIDER_UPDATE_HOOK_METHOD || "POST").toUpperCase();
            if (!["GET", "POST"].includes(method)) throw new Error("SPIDER_UPDATE_HOOK_METHOD must be GET or POST.");
            const response = await fetch(hook, {
                method,
                headers: method === "POST" ? { "Content-Type": "application/json" } : undefined,
                body: method === "POST" ? JSON.stringify({ commitSha: updateInfo.latestCommit }) : undefined,
                signal: AbortSignal.timeout(20000)
            });
            if (!response.ok) throw new Error(`Deployment webhook failed (HTTP ${response.status}).`);
        } else {
            throw new Error("This host has no configured deployment adapter.");
        }

        pending.stage = "deployment-requested";
        pending.acceptedAt = Date.now();
        await setDocument(PENDING_UPDATE_KEY, pending);
        deploymentAccepted = true;
        console.log(`[SPIDER-MD] ${provider} update deployment requested:`, updateInfo.latestCommit);
        const deploymentLabel = pending.deploymentId ? `\nDeployment ID: ${pending.deploymentId}` : "";
        await sendReply(sock, message, `Deployment request accepted by ${provider.toUpperCase()}.\nTarget commit: ${updateInfo.latestCommit.slice(0, 7)}${deploymentLabel}\nWaiting for SPIDER-MD to reconnect on the new version.`);
    } catch (error) {
        console.error("[SPIDER-MD] Update request failed:", error?.message || error);
        if (deploymentAccepted) {
            console.error("[SPIDER-MD] Deployment was accepted; keeping its completion record for reconnect verification.");
            return;
        }
        await deleteDocument(PENDING_UPDATE_KEY).catch(() => {});
        return sendReply(
            sock,
            message,
            `The update could not be started: ${String(error?.message || "Deployment API error").slice(0, 250)}`
        );
    }
}

export async function notifyRenderUpdateCompleted(sock) {
    const pending = await getDocument(PENDING_UPDATE_KEY);
    if (!pending?.chatJid || !pending?.targetCommit) return;

    const runningCommit = String(
        process.env.RENDER_GIT_COMMIT ||
        process.env.RAILWAY_GIT_COMMIT_SHA ||
        process.env.SPIDER_GIT_COMMIT ||
        ""
    ).trim();
    if (!runningCommit || runningCommit !== pending.targetCommit) return;

    await sock.sendMessage(pending.chatJid, {
        text: `${UPDATED_MESSAGE}\n\nHost: ${String(pending.provider || "unknown").toUpperCase()}\nVersion commit: ${runningCommit.slice(0, 7)}`
    });
    await deleteDocument(PENDING_UPDATE_KEY);
    console.log("[SPIDER-MD] Update completion message delivered.");
}

export const renderUpdatePlugin = {
    name: "update",
    aliases: ["redeploy"],
    category: "GENERAL",
    description: "Check for SPIDER-MD updates or install available updates",
    ownerOnly: true,

    async execute(sock, message, args = []) {
        if (getUpdateProvider() === "unsupported") {
            return sendReply(
                sock,
                message,
                "Automatic deployment is not configured for this host. Use Render, Railway, or configure SPIDER_UPDATE_HOOK_URL with SPIDER_GIT_REPO, SPIDER_GIT_BRANCH, and SPIDER_GIT_COMMIT."
            );
        }

        try {
            const updateInfo = await getAvailableUpdates();

            if (!updateInfo.latestCommit) {
                return sendReply(sock, message, "Could not identify the latest commit on this deployment branch.");
            }

            if (args[0]?.toLowerCase() === "now") {
                if (updateInfo.aheadBy <= 0) {
                    return sendReply(sock, message, UP_TO_DATE_MESSAGE);
                }

                const setupError = getUpdateSetupError(getUpdateProvider());
                if (setupError) {
                    return sendReply(
                        sock,
                        message,
                        "A new update is available (" + updateInfo.aheadBy + " commit(s)), but it was not started.\n\n" + setupError
                    );
                }

                return triggerUpdate(sock, message, updateInfo);
            }

            return showAvailableUpdates(sock, message, updateInfo);
        } catch (error) {
            console.error("[SPIDER-MD] Update check failed:", error?.message || error);
            return sendReply(
                sock,
                message,
                `Update check temporarily unavailable: ${String(error?.message || "GitHub request failed").slice(0, 220)}. Please try again later.`
            );
        }
    }
};
