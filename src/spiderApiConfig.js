import fs from "node:fs";
import path from "node:path";

let savedSecrets = {};
for (const secretsPath of [
    "/etc/secrets/secrets.json",
    path.join(process.cwd(), "data", "secrets.json")
]) {
    try {
        savedSecrets = JSON.parse(
            fs.readFileSync(secretsPath, "utf8")
        );
        break;
    } catch {
        // Try the next supported private-file location.
    }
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
    // The private file is the only source for API credentials.
}

export const SPIDER_API_URL = (
    process.env.SPIDER_API_URL ||
    "https://spider-api-6414.onrender.com"
).replace(/\/+$/, "");

export const SPIDER_API_KEY =
    String(process.env.SPIDER_API_KEY || "").trim() ||
    String(savedSecrets.spiderApiKey || savedConfig.apiKey || "").trim();
