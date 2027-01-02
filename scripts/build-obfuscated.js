import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const JavaScriptObfuscator = require("javascript-obfuscator");

const ROOT = process.cwd();
const SOURCE_DIR = path.join(ROOT, "src");
const OUTPUT_DIR = path.join(ROOT, "dist", "src");

async function copyAndObfuscate(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });

    for (const entry of entries) {
        const sourcePath = path.join(directory, entry.name);
        const relativePath = path.relative(SOURCE_DIR, sourcePath);
        const outputPath = path.join(OUTPUT_DIR, relativePath);

        if (entry.isDirectory()) {
            await fs.mkdir(outputPath, { recursive: true });
            await copyAndObfuscate(sourcePath);
            continue;
        }

        await fs.mkdir(path.dirname(outputPath), { recursive: true });
        const source = await fs.readFile(sourcePath);

        if (!entry.isFile() || !entry.name.endsWith(".js")) {
            await fs.writeFile(outputPath, source);
            continue;
        }

        const result = JavaScriptObfuscator.obfuscate(source.toString("utf8"), {
            compact: true,
            simplify: true,
            target: "node",
            identifierNamesGenerator: "hexadecimal",
            renameGlobals: false,
            renameProperties: false,
            stringArray: true,
            stringArrayThreshold: 0.55,
            stringArrayEncoding: [],
            stringArrayWrappersCount: 1,
            stringArrayWrappersType: "variable",
            controlFlowFlattening: false,
            deadCodeInjection: false,
            debugProtection: false,
            selfDefending: false,
            transformObjectKeys: false,
            unicodeEscapeSequence: false,
            seed: 20270102
        });

        await fs.writeFile(outputPath, result.getObfuscatedCode(), "utf8");
    }
}

try {
    await fs.rm(path.join(ROOT, "dist"), { recursive: true, force: true });
    await fs.mkdir(OUTPUT_DIR, { recursive: true });
    await copyAndObfuscate(SOURCE_DIR);

    await fs.access(path.join(OUTPUT_DIR, "index.js"));
    console.log("[SPIDER-MD] Obfuscated production build created at dist/src.");
} catch (error) {
    console.error("[SPIDER-MD] Production obfuscation failed:", error);
    process.exitCode = 1;
}
