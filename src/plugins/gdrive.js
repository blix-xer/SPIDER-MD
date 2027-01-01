const MAX_FILE_BYTES = 64 * 1024 * 1024;
const USER_AGENT = "Mozilla/5.0 (compatible; SPIDER-MD/1.1; +https://github.com/blix-xer/SPIDER-MD)";

function unwrap(content) {
    let current = content || {};
    for (let i = 0; i < 10; i++) {
        const wrapped = current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message ||
            current.documentWithCaptionMessage?.message;
        if (!wrapped) break;
        current = wrapped;
    }
    return current;
}

function getQuotedText(message) {
    const content = unwrap(message?.message);
    const context = content.extendedTextMessage?.contextInfo ||
        content.imageMessage?.contextInfo ||
        content.videoMessage?.contextInfo ||
        content.documentMessage?.contextInfo;
    const quoted = unwrap(context?.quotedMessage);
    return String(
        quoted.conversation ||
        quoted.extendedTextMessage?.text ||
        quoted.imageMessage?.caption ||
        quoted.videoMessage?.caption ||
        quoted.documentMessage?.caption ||
        ""
    ).trim();
}

function getDriveFileId(value) {
    const match = String(value || "").match(/https?:\/\/[^\s]+/i);
    if (!match) throw new Error("Provide a public Google Drive file link.");

    const cleaned = match[0].replace(/[)\]}>.,!?]+$/g, "");
    let url;
    try {
        url = new URL(cleaned);
    } catch {
        throw new Error("That Google Drive link is invalid.");
    }

    if (!["drive.google.com", "drive.usercontent.google.com"].includes(url.hostname.toLowerCase())) {
        throw new Error("Only Google Drive file links are supported.");
    }

    const id = url.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/)?.[1] ||
        url.searchParams.get("id") ||
        url.pathname.match(/\/d\/([a-zA-Z0-9_-]{10,})/)?.[1];

    if (!id || !/^[a-zA-Z0-9_-]{10,}$/.test(id)) {
        throw new Error("Could not find a file ID in that Google Drive link.");
    }

    return id;
}

function getCookieHeader(response) {
    const cookies = typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie") || ""];
    return cookies.map(value => value.split(";")[0]).filter(Boolean).join("; ");
}

async function fetchDriveResponse(id, confirm = "t", cookie = "") {
    const url = new URL("https://drive.usercontent.google.com/download");
    url.searchParams.set("id", id);
    url.searchParams.set("export", "download");
    if (confirm) url.searchParams.set("confirm", confirm);

    return fetch(url, {
        redirect: "follow",
        headers: {
            "User-Agent": USER_AGENT,
            "Accept": "*/*",
            ...(cookie ? { Cookie: cookie } : {})
        },
        signal: AbortSignal.timeout(90000)
    });
}

async function getDriveResponse(id) {
    let response = await fetchDriveResponse(id);
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();

    if (contentType.includes("text/html")) {
        const html = (await response.text()).slice(0, 300000);
        const token = html.match(/[?&]confirm=([0-9A-Za-z_-]+)/)?.[1] ||
            html.match(/name="confirm"\s+value="([^"]+)"/i)?.[1];
        if (!token) {
            throw new Error("Google Drive did not return the file. Make sure access is set to anyone with the link.");
        }

        response = await fetchDriveResponse(id, token, getCookieHeader(response));
    }

    if (!response.ok) {
        throw new Error("Google Drive returned HTTP " + response.status + ".");
    }

    let finalHost = "";
    try {
        finalHost = new URL(response.url).hostname.toLowerCase();
    } catch {}
    if (
        finalHost !== "drive.google.com" &&
        finalHost !== "drive.usercontent.google.com" &&
        !finalHost.endsWith(".googleusercontent.com")
    ) {
        throw new Error("Google Drive redirected to an unsupported host.");
    }

    const type = String(response.headers.get("content-type") || "application/octet-stream").toLowerCase();
    if (type.includes("text/html") || type.includes("application/json")) {
        throw new Error("Google Drive returned a preview page instead of a file. Check that the file is publicly shared.");
    }

    const declaredSize = Number(response.headers.get("content-length") || 0);
    if (declaredSize > MAX_FILE_BYTES) {
        throw new Error("The file is larger than the 64 MB WhatsApp limit.");
    }

    const chunks = [];
    let total = 0;
    if (!response.body) throw new Error("Google Drive returned an empty response.");

    const reader = response.body.getReader();
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_FILE_BYTES) {
                await reader.cancel();
                throw new Error("The file is larger than the 64 MB WhatsApp limit.");
            }
            chunks.push(Buffer.from(value));
        }
    } finally {
        reader.releaseLock();
    }

    const buffer = Buffer.concat(chunks);
    if (!buffer.length) throw new Error("Google Drive returned an empty file.");

    const disposition = response.headers.get("content-disposition") || "";
    let filename = "";
    const utf8Name = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    const quotedName = disposition.match(/filename="?([^";]+)"?/i)?.[1];
    if (utf8Name) {
        try { filename = decodeURIComponent(utf8Name); } catch { filename = utf8Name; }
    } else {
        filename = quotedName || "";
    }

    return {
        buffer,
        mimetype: type.split(";")[0].trim() || "application/octet-stream",
        filename
    };
}

function safeFilename(value, fallback = "Google-Drive-File") {
    return String(value || fallback)
        .replace(/[\\/:*?"<>|\r\n]+/g, "_")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120) || fallback;
}

export const gdrive = {
    name: "gdrive",
    aliases: ["drive"],
    category: "DOWNLOAD",
    description: "Download publicly shared Google Drive files",

    async execute(sock, message, args = []) {
        const jid = message?.key?.remoteJid;
        if (!jid) return;

        const input = [
            Array.isArray(args) ? args.join(" ") : String(args || ""),
            getQuotedText(message)
        ].filter(Boolean).join(" ");
        const sendText = text => sock.sendMessage(jid, { text }, { quoted: message });

        try {
            const id = getDriveFileId(input);
            await sendText("_Downloading public Google Drive file..._");
            const media = await getDriveResponse(id);
            const filename = safeFilename(media.filename);

            if (media.mimetype.startsWith("image/")) {
                await sock.sendMessage(jid, {
                    image: media.buffer,
                    mimetype: media.mimetype,
                    caption: filename
                }, { quoted: message });
            } else if (media.mimetype.startsWith("video/")) {
                await sock.sendMessage(jid, {
                    video: media.buffer,
                    mimetype: media.mimetype,
                    fileName: filename
                }, { quoted: message });
            } else if (media.mimetype.startsWith("audio/")) {
                await sock.sendMessage(jid, {
                    audio: media.buffer,
                    mimetype: media.mimetype,
                    fileName: filename,
                    ptt: false
                }, { quoted: message });
            } else {
                await sock.sendMessage(jid, {
                    document: media.buffer,
                    mimetype: media.mimetype,
                    fileName: filename
                }, { quoted: message });
            }
            console.log("[SPIDER-MD] Google Drive download completed:", filename);
        } catch (error) {
            console.error("[SPIDER-MD] Google Drive downloader failed:", error?.message || error);
            await sendText("Google Drive download failed: " + String(error?.message || error).slice(0, 500));
        }
    }
};
