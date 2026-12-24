import { config } from "../config.js";

const OWNER_NUMBER = String(config.ownerNumber || "")
    .replace(/\D/g, "");

const MAX_RECOVERY_ATTEMPTS = 3;
const BASE_RETRY_DELAY = 1000;
const MAX_RETRY_DELAY = 5000;
const ERROR_CACHE_TTL = 60000;
const MAX_ERROR_CACHE = 500;

const activeRecoveries = new Map();
const recentErrors = new Map();

function errorMessage(error) {
    return error instanceof Error
        ? error.message || error.name
        : String(error || "Unknown error");
}

function errorCode(error) {
    return String(error?.code || "").toUpperCase();
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function errorKey(error, component, command) {
    return [
        component,
        command || "",
        errorCode(error),
        errorMessage(error)
    ].join("|");
}

export function classifyError(error, component = "SYSTEM") {
    const message = errorMessage(error).toLowerCase();
    const code = errorCode(error);

    if (
        ["ECONNRESET", "ETIMEDOUT", "ENETUNREACH",
         "EHOSTUNREACH", "EAI_AGAIN", "ECONNREFUSED"].includes(code) ||
        /network|connection closed|connection lost|timed out/.test(message)
    ) {
        return "NETWORK";
    }

    if (
        ["EACCES", "EPERM", "ENOSPC", "EIO"].includes(code) ||
        /permission denied|no space left|filesystem/.test(message)
    ) {
        return "STORAGE";
    }

    if (
        /bad mac|no session found|messagecountererror|decrypt/.test(message)
    ) {
        return "WHATSAPP_SESSION";
    }

    if (/auth|logged out|unauthorized|forbidden/.test(message)) {
        return "AUTHENTICATION";
    }

    if (component === "COMMAND") {
        return "COMMAND";
    }

    return "SYSTEM";
}

function cleanErrorCache() {
    const now = Date.now();

    for (const [key, timestamp] of recentErrors) {
        if (now - timestamp > ERROR_CACHE_TTL) {
            recentErrors.delete(key);
        }
    }

    while (recentErrors.size > MAX_ERROR_CACHE) {
        const oldest = recentErrors.keys().next().value;
        recentErrors.delete(oldest);
    }
}

async function notifyOwner(sock, text) {
    console.log(text);

    if (!config.errorMessages) {
        return false;
    }

    if (
        !sock ||
        typeof sock.sendMessage !== "function" ||
        !/^\d{8,15}$/.test(OWNER_NUMBER)
    ) {
        console.error(
            "[SPIDER-MD AUTO RECOVERY] Owner notification unavailable."
        );
        return false;
    }

    try {
        await sock.sendMessage(
            `${OWNER_NUMBER}@s.whatsapp.net`,
            { text }
        );

        console.log(
            "[SPIDER-MD AUTO RECOVERY] Owner notification delivered."
        );

        return true;
    } catch (error) {
        console.error(
            "[SPIDER-MD AUTO RECOVERY] Notification failed:",
            error
        );

        return false;
    }
}

export async function recoverOperation({
    sock,
    component = "SYSTEM",
    command = "",
    error,
    operation,
    verify,
    maxAttempts = MAX_RECOVERY_ATTEMPTS
} = {}) {
    if (
        typeof operation !== "function" ||
        typeof verify !== "function"
    ) {
        throw new TypeError(
            "Recovery requires operation() and verify() functions."
        );
    }

    const attempts = Math.min(
        Math.max(Number(maxAttempts) || 1, 1),
        MAX_RECOVERY_ATTEMPTS
    );

    const key = errorKey(error, component, command);

    if (activeRecoveries.has(key)) {
        return activeRecoveries.get(key);
    }

    const recovery = (async () => {
        const category = classifyError(error, component);
        const displayCommand = command
            ? `.${String(command).replace(/^\./, "")}`
            : "";

        console.error(
            "[SPIDER-MD AUTO RECOVERY] Error detected:",
            {
                component,
                command: displayCommand || "SYSTEM",
                category,
                error: errorMessage(error)
            }
        );

        for (let attempt = 1; attempt <= attempts; attempt++) {
            try {
                console.log(
                    `[SPIDER-MD AUTO RECOVERY] Attempt ${attempt}/${attempts}`
                );

                await operation(attempt);

                const verified = await verify();

                if (verified !== true) {
                    throw new Error(
                        "Recovery verification did not return true."
                    );
                }

                const notification = displayCommand
                    ? (
                        "[SPIDER-MD AUTO RECOVERY]\n\n" +
                        "Automatically error solved by SPIDER-MD system bruh!\n\n" +
                        `Command: ${displayCommand}\n\n` +
                        `You can use the "${displayCommand}" command from now on.`
                    )
                    : (
                        "[SPIDER-MD AUTO RECOVERY]\n\n" +
                        "Automatically error solved by SPIDER-MD system bruh!\n\n" +
                        "Component: SYSTEM\n\n" +
                        "The system has recovered successfully."
                    );

                await notifyOwner(sock, notification);

                cleanErrorCache();
                recentErrors.set(key, Date.now());

                return {
                    recovered: true,
                    attempts: attempt,
                    category
                };
            } catch (recoveryError) {
                console.error(
                    `[SPIDER-MD AUTO RECOVERY] Attempt ${attempt} failed:`,
                    recoveryError
                );

                if (attempt < attempts) {
                    const delay = Math.min(
                        BASE_RETRY_DELAY * (2 ** (attempt - 1)),
                        MAX_RETRY_DELAY
                    );

                    await sleep(delay);
                }
            }
        }

        cleanErrorCache();
        recentErrors.set(key, Date.now());

        await notifyOwner(
            sock,
            "[SPIDER-MD AUTO RECOVERY]\n\n" +
            "Automatic recovery was unsuccessful.\n\n" +
            `Component: ${displayCommand || "SYSTEM"}\n` +
            `Category: ${category}\n` +
            `Attempts: ${attempts}\n\n` +
            "Original error:\n" +
            errorMessage(error)
        );

        return {
            recovered: false,
            attempts,
            category
        };
    })();

    activeRecoveries.set(key, recovery);

    try {
        return await recovery;
    } finally {
        activeRecoveries.delete(key);
    }
}

export async function reportRecoveryResult({
    sock,
    component = "SYSTEM",
    command = "",
    error = null,
    recoveryAction = "",
    verified = false
} = {}) {
    if (!verified) {
        console.error(
            "[SPIDER-MD AUTO RECOVERY] Recovery not verified:",
            {
                component,
                command: command || "SYSTEM",
                category: classifyError(error, component),
                error: errorMessage(error),
                recoveryAction
            }
        );

        return false;
    }

    const displayCommand = command
        ? `.${String(command).replace(/^\./, "")}`
        : "";

    const notification = displayCommand
        ? (
            "[SPIDER-MD AUTO RECOVERY]\n\n" +
            "Automatically error solved by SPIDER-MD system bruh!\n\n" +
            `Command: ${displayCommand}\n\n` +
            `You can use the "${displayCommand}" command from now on.`
        )
        : (
            "[SPIDER-MD AUTO RECOVERY]\n\n" +
            "Automatically error solved by SPIDER-MD system bruh!\n\n" +
            "Component: SYSTEM\n\n" +
            "The system has recovered successfully."
        );

    await notifyOwner(sock, notification);
    return true;
}

export function getRecoveryStatus() {
    cleanErrorCache();

    return {
        activeRecoveries: activeRecoveries.size,
        recentErrors: recentErrors.size,
        maxAttempts: MAX_RECOVERY_ATTEMPTS
    };
}
