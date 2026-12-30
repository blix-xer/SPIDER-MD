import test from "node:test";
import assert from "node:assert/strict";
import {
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
