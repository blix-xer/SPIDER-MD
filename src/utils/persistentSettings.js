import fs from "node:fs/promises";
import path from "node:path";
import { deleteDocument, getDatabaseStatus, getDocument, setDocument } from "../database/index.js";

async function readJsonFile(file, defaults) {
    try {
        const parsed = JSON.parse(await fs.readFile(file, "utf8"));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed
            : structuredClone(defaults);
    } catch (error) {
        if (error.code !== "ENOENT") {
            console.error("[SPIDER-MD] Persistent settings file read error:", error.message);
        }
        return structuredClone(defaults);
    }
}

async function writeJsonFile(file, value) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(value, null, 2), "utf8");
    await fs.rename(temporary, file);
}

export async function readPersistentSetting(key, file, defaults) {
    if (getDatabaseStatus().enabled) {
        const stored = await getDocument(key);
        if (stored && typeof stored === "object" && !Array.isArray(stored)) return stored;

        // One-time import of existing JSON settings into this deployment's database.
        const legacy = await readJsonFile(file, defaults);
        await setDocument(key, legacy);
        return legacy;
    }

    return readJsonFile(file, defaults);
}

export async function writePersistentSetting(key, file, value) {
    if (getDatabaseStatus().enabled) {
        await setDocument(key, value);
        return true;
    }

    await writeJsonFile(file, value);
    return true;
}

export async function removePersistentSetting(key, file) {
    if (getDatabaseStatus().enabled) {
        await deleteDocument(key);
        await fs.rm(file, { force: true });
        return true;
    }

    await fs.rm(file, { force: true });
    return true;
}
