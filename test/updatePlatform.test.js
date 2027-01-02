import test from "node:test";
import assert from "node:assert/strict";
import {
    getAvailableUpdates,
    getDeploymentSource,
    getUpdateProvider,
    getUpdateSetupError,
    renderUpdatePlugin
} from "../src/plugins/renderUpdate.js";

test("identifies Render deployments", () => {
    assert.equal(getUpdateProvider({ RENDER: "true" }), "render");
});

test("identifies Railway deployments from documented service and environment IDs", () => {
    assert.equal(getUpdateProvider({
        RAILWAY_SERVICE_ID: "service-id",
        RAILWAY_ENVIRONMENT_ID: "environment-id"
    }), "railway");
});

test("identifies generic HTTPS deploy-hook configuration", () => {
    assert.equal(getUpdateProvider({ SPIDER_UPDATE_HOOK_URL: "https://host.example/deploy" }), "webhook");
});

test("does not claim automatic update support without a provider adapter", () => {
    assert.equal(getUpdateProvider({}), "unsupported");
});

test("maps Railway Git metadata into the common deployment source", () => {
    assert.deepEqual(getDeploymentSource({
        RAILWAY_GIT_REPO_OWNER: "blix-xer",
        RAILWAY_GIT_REPO_NAME: "SPIDER-MD",
        RAILWAY_GIT_BRANCH: "main",
        RAILWAY_GIT_COMMIT_SHA: "a".repeat(40)
    }), {
        repo: "blix-xer/SPIDER-MD",
        branch: "main",
        deployedCommit: "a".repeat(40)
    });
});

test("accepts explicit Git metadata for webhook-based hosts", () => {
    assert.deepEqual(getDeploymentSource({
        SPIDER_GIT_REPO: "blix-xer/SPIDER-MD",
        SPIDER_GIT_BRANCH: "stable",
        SPIDER_GIT_COMMIT: "b".repeat(40)
    }), {
        repo: "blix-xer/SPIDER-MD",
        branch: "stable",
        deployedCommit: "b".repeat(40)
    });
});

test("update command is restricted to the owner of each bot instance", () => {
    assert.equal(renderUpdatePlugin.ownerOnly, true);
});


test("validates Railway deployment credentials without reading process globals", () => {
    assert.match(getUpdateSetupError("railway", {
        RAILWAY_SERVICE_ID: "service-id",
        RAILWAY_ENVIRONMENT_ID: "environment-id"
    }), /RAILWAY_API_TOKEN/);
    assert.equal(getUpdateSetupError("railway", {
        RAILWAY_API_TOKEN: "token",
        RAILWAY_SERVICE_ID: "service-id",
        RAILWAY_ENVIRONMENT_ID: "environment-id"
    }), "");
});

test("validates Render deployment credentials from the supplied environment", () => {
    assert.match(getUpdateSetupError("render", { RENDER_NAME: "spider-md" }), /RENDER_API_KEY/);
    assert.equal(getUpdateSetupError("render", {
        RENDER_API_KEY: "token",
        RENDER_SERVICE_ID: "service-id"
    }), "");
});


test("checks GitHub updates through the REST API without spawning system Git", async () => {
    const keys = ["SPIDER_GIT_REPO", "SPIDER_GIT_BRANCH", "SPIDER_GIT_COMMIT", "GITHUB_TOKEN"];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const originalFetch = globalThis.fetch;
    const deployedCommit = "a".repeat(40);
    const latestCommit = "b".repeat(40);
    const calls = [];

    process.env.SPIDER_GIT_REPO = "blix-xer/SPIDER-MD";
    process.env.SPIDER_GIT_BRANCH = "main";
    process.env.SPIDER_GIT_COMMIT = deployedCommit;
    delete process.env.GITHUB_TOKEN;

    globalThis.fetch = async url => {
        calls.push(String(url));
        if (String(url).includes("/compare/")) {
            return new Response(JSON.stringify({
                ahead_by: 2,
                head: { sha: latestCommit },
                commits: [
                    { sha: latestCommit, commit: { message: "Latest update" } },
                    { sha: "c".repeat(40), commit: { message: "Earlier update" } }
                ]
            }), { status: 200 });
        }
        return new Response(JSON.stringify({
            content: Buffer.from(JSON.stringify({ version: "1.2.0" })).toString("base64")
        }), { status: 200 });
    };

    try {
        const result = await getAvailableUpdates();
        assert.equal(result.latestCommit, latestCommit);
        assert.equal(result.aheadBy, 2);
        assert.equal(result.remoteVersion, "1.2.0");
        assert.equal(result.commits[0].message, "Latest update");
        assert.equal(calls.length, 2);
        assert.ok(calls.every(url => url.startsWith("https://api.github.com/")));
    } finally {
        globalThis.fetch = originalFetch;
        for (const key of keys) {
            if (previous[key] === undefined) delete process.env[key];
            else process.env[key] = previous[key];
        }
    }
});
