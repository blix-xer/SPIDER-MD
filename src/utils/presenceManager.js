import { config } from "../config.js";

const REFRESH_INTERVAL_MS = 7_000;

let activeSocket = null;
let refreshTimer = null;
let updateInFlight = false;

async function publishAvailable(sock) {
    if (
        activeSocket !== sock ||
        !config.alwaysOnline ||
        updateInFlight
    ) {
        return;
    }

    if (sock?.ws?.isOpen === false) return;

    updateInFlight = true;

    try {
        await sock.sendPresenceUpdate("available");
    } catch (error) {
        console.error(
            "[SPIDER-MD] Always-online presence update failed:",
            error?.message || error
        );
    } finally {
        updateInFlight = false;
    }
}

export function startAlwaysOnline(sock) {
    stopAlwaysOnline();

    if (!config.alwaysOnline || !sock) {
        return false;
    }

    activeSocket = sock;

    void publishAvailable(sock);

    refreshTimer = setInterval(() => {
        void publishAvailable(sock);
    }, REFRESH_INTERVAL_MS);

    refreshTimer.unref?.();

    console.log(
        "[SPIDER-MD] Always-online presence: Enabled"
    );

    return true;
}

export function stopAlwaysOnline(sock) {
    if (
        sock &&
        activeSocket &&
        sock !== activeSocket
    ) {
        return;
    }

    if (refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = null;
    }

    activeSocket = null;
    updateInFlight = false;
}
