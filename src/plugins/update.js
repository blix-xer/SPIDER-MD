import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { config } from "../config.js";

const REPOSITORY = "blix-xer/SPIDER-MD";
const DEFAULT_BRANCH = "feature/supabase-session-handoff-baileys-7-2-4-final";
const GITHUB_API = "https://api.github.com";
const RENDER_API = "https://api.render.com/v1";
const POLL_INTERVAL_MS = 5000;
const MAX_WAIT_MS = 15 * 60 * 1000;

let deploymentInProgress = false;

function shortSha(value) {
    return String(value || "").slice(0, 7);
}

function cleanText(value, maxLength = 180) {
    return String(value || "")
        .replace(/[\r\n]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLength);
}

function getLocalGitValue(args) {
    try {
        return execFileSync("git", args, {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 3000
        }).trim();
    } catch {
        return "";
    }
}

function getBranch() {
    return (
        process.env.RENDER_GIT_BRANCH ||
        process.env.SPIDER_UPDATE_BRANCH ||
        getLocalGitValue(["rev-parse", "--abbrev-ref", "HEAD"]) ||
        DEFAULT_BRANCH
    );
}

function getRunningCommit() {
    return (
        process.env.RENDER_GIT_COMMIT ||
        process.env.SPIDER_GIT_COMMIT ||
        getLocalGitValue(["rev-parse", "HEAD"])
    ).toLowerCase();
}

async function getCurrentVersion() {
    try {
        const packageJson = JSON.parse(
            await readFile(new URL("../../package.json", import.meta.url), "utf8")
        );
        return String(packageJson.version || config.version || "unknown");
    } catch {
        return String(config.version || "unknown");
    }
}

async function getLatestVersion(branch) {
    const encodedBranch = encodeURIComponent(branch);
    const file = await githubRequest(
        "/repos/" + REPOSITORY + "/contents/package.json?ref=" + encodedBranch
    );

    if (!file.content || file.encoding !== "base64") {
        throw new Error("GitHub did not return the latest package version.");
    }

    const packageJson = JSON.parse(
        Buffer.from(file.content, "base64").toString("utf8")
    );

    return String(packageJson.version || "unknown");
}

async function githubRequest(path) {
    const response = await fetch(GITHUB_API + path, {
        headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "SPIDER-MD-Update-Checker",
            "X-GitHub-Api-Version": "2022-11-28"
        },
        signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
            "GitHub request failed (HTTP " + response.status + "). " +
            cleanText(detail, 160)
        );
    }

    return response.json();
}

async function getUpdateState() {
    const branch = getBranch();
    const encodedBranch = encodeURIComponent(branch);
    const latest = await githubRequest(
        "/repos/" + REPOSITORY + "/commits/" + encodedBranch
    );
    const runningCommit = getRunningCommit();

    return {
        branch,
        latestSha: String(latest.sha || "").toLowerCase(),
        latestMessage: cleanText(latest.commit?.message || "Latest repository update"),
        runningCommit,
        runningVersion: await getCurrentVersion(),
        latestVersion: await getLatestVersion(branch),
        updateAvailable: Boolean(
            runningCommit &&
            latest.sha &&
            runningCommit !== String(latest.sha).toLowerCase()
        ),
        canCompare: Boolean(runningCommit && latest.sha)
    };
}

async function sendText(sock, message, text) {
    return sock.sendMessage(
        message.key.remoteJid,
        { text },
        { quoted: message }
    );
}

async function checkForUpdates(sock, message) {
    try {
        const state = await getUpdateState();
        const runningVersion = "v" + state.runningVersion;
        const latestVersion = "v" + state.latestVersion;

        if (!state.canCompare) {
            await sendText(
                sock,
                message,
                "*『 SPIDER-MD UPDATE 』*\n\n" +
                "Latest GitHub commit: " + shortSha(state.latestSha) + "\n" +
                "Running commit: unavailable\n\n" +
                "This installation does not expose its running Git commit, " +
                "so I cannot safely confirm whether it is up to date."
            );
            return;
        }

        if (!state.updateAvailable) {
            await sendText(
                sock,
                message,
                "*『 SPIDER-MD UPDATE 』*\n\n" +
                "𝘠𝘖𝘜'𝘙𝘌 𝘜𝘗 𝘛𝘖 𝘋𝘈𝘛𝘌\n\n" +
                runningVersion + " · " + shortSha(state.runningCommit) + "\n" +
                "Branch: " + state.branch
            );
            return;
        }

        await sendText(
            sock,
            message,
            "*NEW SPIDER-MD UPDATE AVAILABLE*\n\n" +
            "_" + runningVersion + " (" + shortSha(state.runningCommit) +
            ") ➜ " + latestVersion + " (" + shortSha(state.latestSha) + ")_\n\n" +
            "● " + state.latestMessage + "\n\n" +
            "_Type *.update now* to deploy the latest version._"
        );
    } catch (error) {
        await sendText(
            sock,
            message,
            "SPIDER-MD update check failed: " +
            cleanText(error.message || "Unknown error", 220)
        );
    }
}

async function renderRequest(path, apiKey, options = {}) {
    const response = await fetch(RENDER_API + path, {
        method: options.method || "GET",
        headers: {
            Authorization: "Bearer " + apiKey,
            Accept: "application/json",
            "Content-Type": "application/json"
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(20000)
    });

    const raw = await response.text();
    let data = {};

    try {
        data = raw ? JSON.parse(raw) : {};
    } catch {
        data = { message: cleanText(raw, 180) };
    }

    if (!response.ok) {
        throw new Error(
            "Render API returned HTTP " + response.status + ": " +
            cleanText(data.message || data.error || raw, 180)
        );
    }

    return data;
}

async function deployLatest(sock, message) {
    if (deploymentInProgress) {
        await sendText(sock, message, "A SPIDER-MD deployment is already in progress.");
        return;
    }

    deploymentInProgress = true;

    try {
        const apiKey = String(process.env.RENDER_API_KEY || "").trim();
        const serviceId = String(process.env.RENDER_SERVICE_ID || "").trim();

        if (!apiKey || !serviceId) {
            throw new Error(
                "Render deployment is not configured. Add RENDER_API_KEY to the service environment; RENDER_SERVICE_ID is supplied automatically by Render."
            );
        }

        const branch = getBranch();
        const deployment = await renderRequest(
            "/services/" + encodeURIComponent(serviceId) + "/deploys",
            apiKey,
            {
                method: "POST",
                body: { clearCache: "do_not_clear" }
            }
        );

        const deployId = String(deployment.id || "");
        if (!deployId) {
            throw new Error("Render accepted no deployment ID; deployment status cannot be monitored.");
        }

        const startedAt = Date.now();

        while (Date.now() - startedAt < MAX_WAIT_MS) {
            await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));

            const status = await renderRequest(
                "/services/" + encodeURIComponent(serviceId) +
                "/deploys/" + encodeURIComponent(deployId),
                apiKey
            );

            const state = String(status.status || "").toLowerCase();

            if (state === "live") {
                await sendText(
                    sock,
                    message,
                    "SPIDER-MD updated to the latest version.\n\n" +
                    "Branch: " + branch + "\n" +
                    "Deployment: " + shortSha(status.commit?.id || status.commitId || deployId)
                );
                return;
            }

            if ([
                "build_failed",
                "update_failed",
                "canceled",
                "deactivated"
            ].includes(state)) {
                throw new Error(
                    "Render deployment did not complete successfully (status: " +
                    (state || "unknown") + ")."
                );
            }
        }

        throw new Error(
            "Render deployment is still running. No success message was sent; check the Render dashboard for its final status."
        );
    } catch (error) {
        await sendText(
            sock,
            message,
            "SPIDER-MD update failed: " +
            cleanText(error.message || "Unknown error", 260)
        );
    } finally {
        deploymentInProgress = false;
    }
}

export const update = {
    name: "update",
    aliases: [],
    category: "OWNER",
    description: "Check GitHub updates and deploy the latest SPIDER-MD version",
    ownerOnly: true,

    async execute(sock, message, args) {
        const action = String(args[0] || "").toLowerCase();

        if (!action) {
            await checkForUpdates(sock, message);
            return;
        }

        if (action === "now" && args.length === 1) {
            await sendText(sock, message, "𝘜𝘗𝘋𝘈𝘛𝘐𝘕𝘎...");
            await deployLatest(sock, message);
            return;
        }

        await sendText(
            sock,
            message,
            "Usage:\n.update - Check for updates\n.update now - Deploy the latest version"
        );
    }
};
