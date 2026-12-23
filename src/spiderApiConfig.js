import fs from "node:fs";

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
    process.env.SPIDER_API_KEY ||
    process.env.API_KEY ||
    savedConfig.apiKey ||
    "";
