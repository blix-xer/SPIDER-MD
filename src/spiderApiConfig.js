import fs from "node:fs";
import path from "node:path";

let savedSecrets = {};
try {
    savedSecrets = JSON.parse(
        fs.readFileSync(
            path.join(process.cwd(), "data", "secrets.json"),
            "utf8"
        )
    );
} catch {
    // Secret file is optional during local setup.
}

let savedConfig = {};

try {
    savedConfig = JSON.parse(
        fs.readFileSync(
            new URL("../data/spider-api.json", import.meta.url),
            "utf8"
        )
    );
} catch {
    // Environment variables can provide the configuration.
}

export const SPIDER_API_URL = (
    process.env.SPIDER_API_URL ||
    "https://spider-api-53nq.onrender.com"
).replace(/\/+$/, "");

export const SPIDER_API_KEY =
    savedSecrets.spiderApiKey ||
    savedConfig.apiKey ||
    process.env.SPIDER_API_KEY ||
    process.env.API_KEY ||
    "";
