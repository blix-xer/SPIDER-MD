import { downloadMediaMessage, S_WHATSAPP_NET, generateMessageID } from "@whiskeysockets/baileys";
import { config } from "../config.js";
import { getStoredMessage } from "../utils/messageStore.js";

function unwrap(message) {
    let content = message;

    for (let i = 0; i < 10; i++) {
        const wrapped =
            content?.ephemeralMessage?.message ||
            content?.viewOnceMessage?.message ||
            content?.viewOnceMessageV2?.message ||
            content?.viewOnceMessageV2Extension?.message ||
            content?.documentWithCaptionMessage?.message;

        if (!wrapped) break;
        content = wrapped;
    }

    return content;
}

function quotedMessage(message) {
    const content = unwrap(message?.message);
    const info = getMessageContextInfo(content);

    if (!info?.quotedMessage || !info?.stanzaId) return null;

    const stored = getStoredMessage(info.stanzaId);
    return {
        key: {
            remoteJid: message.key.remoteJid,
            id: info.stanzaId,
            participant: info.participant || stored?.key?.participant,
            fromMe: stored?.key?.fromMe === true
        },
        message: info.quotedMessage
    };
}

function getTarget(message, args = []) {
    const quoted = quotedMessage(message);

    if (quoted?.key?.participant) {
        return quoted.key.participant;
    }

    const content = unwrap(message?.message);
    const info =
        content?.extendedTextMessage?.contextInfo ||
        content?.imageMessage?.contextInfo ||
        content?.videoMessage?.contextInfo;

    const mentioned = info?.mentionedJid?.[0];

    if (mentioned) return mentioned;

    const number = String(args[0] || "").replace(/\D/g, "");

    if (number.length >= 7) {
        return `${number}@s.whatsapp.net`;
    }

    const jid = message.key.remoteJid;

    if (jid && jid.endsWith("@s.whatsapp.net")) {
        return jid;
    }

    return null;
}

function numberFromJid(jid) {
    return String(jid || "")
        .split("@")[0]
        .split(":")[0];
}

async function reply(sock, message, text) {
    return sock.sendMessage(
        message.key.remoteJid,
        { text },
        { quoted: message }
    );
}

async function getBlockList(sock) {
    if (typeof sock.fetchBlocklist !== "function") {
        throw new Error("Block list is not supported by this Baileys build.");
    }

    return await sock.fetchBlocklist() || [];
}

async function blockCommand(sock, message, args) {
    const jid = message.key.remoteJid;

    if (String(args[0] || "").toLowerCase() === "list") {
        const list = await getBlockList(sock);

        if (!list.length) {
            return reply(sock, message, "_*No block list found*_");
        }

        const output = list.map(item => `- +${numberFromJid(item)}`).join("\n");

        return reply(
            sock,
            message,
            `_*Block List*_\n\n${output}`
        );
    }

    const target = getTarget(message, args);

    if (!target) {
        return reply(
            sock,
            message,
            "*Reply to a user to block them or use 'block list' to view the block list.*"
        );
    }

    await sock.updateBlockStatus(target, "block");

    return reply(sock, message, "_*Blocked!*_");
}

async function unblockCommand(sock, message, args) {
    const option = String(args[0] || "").toLowerCase();

    if (option === "all") {
        const list = await getBlockList(sock);

        if (!list.length) {
            return reply(sock, message, "_*No block list found*_");
        }

        for (const jid of list) {
            await sock.updateBlockStatus(jid, "unblock");
        }

        const output = list.map(item => `- +${numberFromJid(item)}`).join("\n");

        return reply(
            sock,
            message,
            `_*Unblock List*_\n\n${output}`
        );
    }

    const target = getTarget(message, args);

    if (!target) {
        return reply(
            sock,
            message,
            "*Reply to a user to unblock them or use 'unblock all' to unblock all the block list.*"
        );
    }

    await sock.updateBlockStatus(target, "unblock");

    return reply(sock, message, "_*Unblocked!*_");
}

async function whoisCommand(sock, message, args) {
    const target = getTarget(message, args);

    if (!target) {
        return reply(
            sock,
            message,
            "*Reply to a user, mention them, or provide a phone number.*\n*Example:* .whois 911234567891"
        );
    }

    const number = numberFromJid(target);
    const isCurrentChat = target === message.key.remoteJid;
    const contact = sock.contacts?.[target] || {};
    const name =
        contact.name ||
        contact.notify ||
        contact.verifiedName ||
        (isCurrentChat ? message.pushName : null) ||
        "Not available";

    let picture = null;
    try {
        picture = await sock.profilePictureUrl(target, "image");
    } catch {
        // The profile picture may be hidden by the user's WhatsApp privacy settings.
    }

    let aboutText = "Private or unavailable";
    let formattedSetAt = "Not available";
    if (typeof sock.fetchStatus === "function") {
        try {
            const statusResult = await sock.fetchStatus(target);
            const statusEntry = Array.isArray(statusResult)
                ? statusResult[0]
                : statusResult;
            const statusData = statusEntry?.status;
            const about =
                typeof statusData === "string"
                    ? statusData
                    : statusData?.status;
            if (typeof about === "string" && about.trim()) {
                aboutText = about;
            }

            const setAt = statusData?.setAt || statusEntry?.setAt;
            if (setAt) {
                const date = new Date(setAt);
                if (!Number.isNaN(date.getTime())) {
                    formattedSetAt = date.toLocaleString();
                }
            }
        } catch {
            // Respect profile privacy and keep the unavailable fallback.
        }
    }

    let business = null;
    if (typeof sock.getBusinessProfile === "function") {
        try {
            business = await sock.getBusinessProfile(target);
        } catch {
            business = null;
        }
    }
    const isBusiness = Boolean(business?.wid);

    let caption =
        `*Name:* ${name}\n` +
        `*Number:* +${number}\n` +
        `*About:* ${aboutText}\n` +
        `*About Set Date:* ${formattedSetAt}\n` +
        `*WhatsApp:* https://wa.me/${number}\n` +
        `*Account Type:* ${isBusiness ? "Business" : "Personal"}`;

    if (isBusiness) {
        caption += "\n\n*── Business Info ──*";
        if (business.category) caption += `\n*Category:* ${business.category}`;
        if (business.description) caption += `\n*Description:* ${business.description}`;
        if (business.address) caption += `\n*Address:* ${business.address}`;
        if (business.email) caption += `\n*Email:* ${business.email}`;
        if (Array.isArray(business.website) && business.website.length) {
            caption += `\n*Website:* ${business.website.join("\n")}\n`.trimEnd();
        }

        const timezone = business.business_hours?.timezone;
        if (timezone) caption += `\n*Timezone:* ${timezone}`;

        const toTime = minutes =>
            `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
        const hours = (business.business_hours?.business_config || [])
            .map(day => {
                if (day.mode === "open_24h") return `${day.day_of_week}: 24 hours`;
                if (day.mode === "appointment_only") return `${day.day_of_week}: by appointment`;
                if (
                    Number.isFinite(day.open_time) &&
                    Number.isFinite(day.close_time)
                ) {
                    return `${day.day_of_week}: ${toTime(day.open_time)} - ${toTime(day.close_time)}`;
                }
                return null;
            })
            .filter(Boolean)
            .join("\n");
        if (hours) caption += `\n*Hours:*\n${hours}`;
    }

    if (picture) {
        return sock.sendMessage(
            message.key.remoteJid,
            { image: { url: picture }, caption },
            { quoted: message }
        );
    }

    return reply(sock, message, caption);
}

async function jidCommand(sock, message) {
    const quoted = quotedMessage(message);
    const target = quoted?.key?.participant || message.key.remoteJid;

    return reply(sock, message, target);
}

async function getProfilePictureImage(message) {
    const quoted = quotedMessage(message);
    const current = unwrap(message.message);

    if (current?.imageMessage) return message;
    if (quoted && unwrap(quoted.message)?.imageMessage) return quoted;
    return null;
}

async function ppCommand(sock, message, args) {
    const option = String(args[0] || "").toLowerCase();

    if (option === "remove") {
        if (typeof sock.removeProfilePicture !== "function") {
            return reply(sock, message, "Profile picture removal isn't supported by this Baileys build.");
        }

        await sock.removeProfilePicture(sock.user.id);

        return reply(sock, message, "_Profile Picture Removed_");
    }

    const mediaMessage = await getProfilePictureImage(message);
    if (!mediaMessage) {
        return reply(sock, message, "_Reply to a photo_");
    }

    const buffer = await downloadMediaMessage(mediaMessage, "buffer", {});
    if (!buffer?.length) throw new Error("Could not download the image.");

    await sock.updateProfilePicture(sock.user.id, buffer);
    return reply(sock, message, "_*Profile Picture Updated!*_");
}

async function createUncroppedProfileImage(input) {
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const { spawn } = await import("node:child_process");
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "spider-fpp-"));

    try {
        const inputPath = path.join(directory, "original-image");
        const outputPath = path.join(directory, "profile-picture.jpg");
        await fs.writeFile(inputPath, input);

        await new Promise((resolve, reject) => {
            const child = spawn(process.env.FFMPEG_PATH || "ffmpeg", [
                "-hide_banner", "-loglevel", "error", "-y",
                "-i", inputPath,
                "-frames:v", "1",
                "-vf", "scale=640:640:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=640:640:(ow-iw)/2:(oh-ih)/2:color=white",
                "-q:v", "2",
                outputPath
            ], { stdio: ["ignore", "ignore", "pipe"] });

            let stderr = "";
            const timer = setTimeout(() => {
                child.kill("SIGKILL");
                reject(new Error("Image processing timed out."));
            }, 20000);

            child.stderr.on("data", chunk => {
                stderr += chunk.toString();
                if (stderr.length > 4000) stderr = stderr.slice(-4000);
            });
            child.once("error", error => {
                clearTimeout(timer);
                reject(error.code === "ENOENT"
                    ? new Error("FFmpeg is required for .fpp but is not installed on this host.")
                    : error);
            });
            child.once("close", code => {
                clearTimeout(timer);
                if (code === 0) resolve();
                else reject(new Error(stderr.trim() || "Could not prepare the uncropped profile image."));
            });
        });

        const output = await fs.readFile(outputPath);
        if (!output.length) throw new Error("Image processing produced an empty file.");
        return output;
    } finally {
        await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
}

async function fppCommand(sock, message) {
    const mediaMessage = await getProfilePictureImage(message);
    if (!mediaMessage) {
        return reply(sock, message, "_Reply to an image with .fpp to set it as the full, uncropped profile picture._");
    }

    const original = await downloadMediaMessage(mediaMessage, "buffer", {});
    if (!original?.length) throw new Error("Could not download the image.");
    if (original.length > 20 * 1024 * 1024) {
        return reply(sock, message, "_Image is too large. Please use an image under 20 MB._");
    }

    const prepared = await createUncroppedProfileImage(original);
    await sock.updateProfilePicture(sock.user.id, prepared);
    return reply(sock, message, "_*Full Profile Picture Updated! The complete image was fitted without cropping.*_");
}

const PVD_MAX_SECONDS = 50;
const PVD_MAX_BYTES = 16 * 1024 * 1024;

async function pvdReply(sock, message, text) {
    return sock.sendMessage(
        message.key.remoteJid,
        { text },
        { quoted: message }
    );
}

function getPvdQuotedMessage(message) {
    const contextInfo =
        message.message?.extendedTextMessage?.contextInfo ||
        message.message?.imageMessage?.contextInfo ||
        message.message?.videoMessage?.contextInfo;

    if (!contextInfo?.quotedMessage || !contextInfo?.stanzaId) return null;

    return {
        key: {
            remoteJid: message.key.remoteJid,
            id: contextInfo.stanzaId,
            participant: contextInfo.participant,
            fromMe: false
        },
        message: contextInfo.quotedMessage
    };
}

async function pvdCommand(sock, message) {
    // Keep the original command-specific quoted-message and reply process.
    const quoted = getPvdQuotedMessage(message);

    if (!quoted) {
        return pvdReply(sock, message, "_Reply to a short video (max 50s) with .pvd_");
    }

    const video = unwrap(quoted.message)?.videoMessage;
    if (!video) {
        return pvdReply(sock, message, "_Reply to a short video (max 50s) with .pvd_");
    }

    const duration = Number(video.seconds || 0);
    if (duration > PVD_MAX_SECONDS) {
        return pvdReply(sock, message, `_Video is ${duration}s long. The limit is ${PVD_MAX_SECONDS}s._`);
    }

    const size = Number(video.fileLength?.toNumber?.() ?? video.fileLength ?? 0);
    if (size > PVD_MAX_BYTES) {
        return pvdReply(sock, message, `_Video is ${(size / 1048576).toFixed(1)} MB. The limit is 16 MB._`);
    }

    if (typeof sock.waUploadToServer !== "function") {
        return pvdReply(sock, message, "_This Baileys connection does not support video profile uploads._");
    }

    try {
        await pvdReply(sock, message, "_Processing profile video..._");

        const buffer = await downloadMediaMessage(quoted, "buffer", {}, {
            logger: console,
            reuploadRequest: sock.updateMediaMessage
        });

        if (!Buffer.isBuffer(buffer) || !buffer.length) {
            throw new Error("Video download failed.");
        }
        if (buffer.length > PVD_MAX_BYTES) {
            throw new Error("Downloaded video exceeds the 16 MB limit.");
        }

        const upload = await sock.waUploadToServer(buffer, {
            mediaType: "video",
            timeoutMs: 60000
        });

        if (!upload?.url || !upload?.directPath || !upload?.mediaKey ||
            !upload?.fileEncSha256 || !upload?.fileSha256 || !upload?.fileLength) {
            throw new Error("WhatsApp media upload returned incomplete video metadata.");
        }

        const ownJid = String(sock.user?.id || "").split(":")[0];
        if (!ownJid) throw new Error("Bot WhatsApp identity is unavailable.");

        await sock.query({
            tag: "iq",
            attrs: {
                target: ownJid + "@s.whatsapp.net",
                to: S_WHATSAPP_NET,
                type: "set",
                xmlns: "w:profile:picture",
                id: generateMessageID()
            },
            content: [{
                tag: "picture",
                attrs: { type: "video" },
                content: {
                    url: upload.url,
                    directPath: upload.directPath,
                    mediaKey: upload.mediaKey,
                    fileEncSha256: upload.fileEncSha256,
                    fileSha256: upload.fileSha256,
                    fileLength: upload.fileLength
                }
            }]
        });

        return pvdReply(sock, message, "_Profile video set._");
    } catch (error) {
        console.error("[SPIDER-MD] PVD failed:", error);
        return pvdReply(
            sock,
            message,
            "_Profile video failed: " + (error?.message || "Unknown error.") + "_"
        );
    }
}

async function setBioCommand(sock, message, args) {
    const quoted = quotedMessage(message);
    const quotedContent = quoted ? unwrap(quoted.message) : null;

    const status = args.join(" ").trim() ||
        quotedContent?.conversation ||
        quotedContent?.extendedTextMessage?.text ||
        "";

    if (!status) {
        return reply(
            sock,
            message,
            "*Need Status!*\n*Example: setbio Hey there! I am using WhatsApp*."
        );
    }

    await sock.updateProfileStatus(status);

    return reply(sock, message, "_Profile bio updated_");
}

async function setNameCommand(sock, message, args) {
    const quoted = quotedMessage(message);
    const quotedContent = quoted ? unwrap(quoted.message) : null;

    const name = args.join(" ").trim() ||
        quotedContent?.conversation ||
        quotedContent?.extendedTextMessage?.text ||
        "";

    if (!name) {
        return reply(
            sock,
            message,
            "*Need Name!*\n*Example: setname your name*."
        );
    }

    await sock.updateProfileName(name);

    return reply(sock, message, "_Profile name updated_");
}

async function forwardCommand(sock, message, args) {
    const quoted = quotedMessage(message);

    if (!quoted) {
        return reply(sock, message, "Reply to message");
    }

    const destinations = args
        .map(value => value.trim())
        .filter(Boolean)
        .map(value => {
            if (value.endsWith("@g.us") || value.endsWith("@s.whatsapp.net")) {
                return value;
            }

            const number = value.replace(/\D/g, "");
            return number ? `${number}@s.whatsapp.net` : null;
        })
        .filter(Boolean);

    if (!destinations.length) {
        return reply(
            sock,
            message,
            "*Provide a JID; use 'jid' command to get JID*"
        );
    }

    for (const destination of destinations) {
        await sock.sendMessage(destination, {
            forward: quoted
        });
    }

    return reply(sock, message, "_Message forwarded_");
}

async function captionCommand(sock, message, args) {
    const quoted = quotedMessage(message);
    const current = unwrap(message.message);

    const mediaMessage = quoted || (
        current?.imageMessage || current?.videoMessage
            ? message
            : null
    );

    if (!mediaMessage) {
        return reply(sock, message, "*_Reply to an image or video_*");
    }

    const mediaContent = unwrap(mediaMessage.message);
    const image = mediaContent?.imageMessage;
    const video = mediaContent?.videoMessage;

    if (!image && !video) {
        return reply(sock, message, "*_Reply to an image or video_*");
    }

    const caption = args.join(" ").trim();

    if (!caption) {
        return reply(sock, message, "*Need a query, e.g., .caption Hello*");
    }

    const buffer = await downloadMediaMessage(
        mediaMessage,
        "buffer",
        {}
    );

    if (image) {
        await sock.sendMessage(
            message.key.remoteJid,
            {
                image: buffer,
                caption
            },
            { quoted: message }
        );
    } else {
        await sock.sendMessage(
            message.key.remoteJid,
            {
                video: buffer,
                caption
            },
            { quoted: message }
        );
    }
}

async function msgPinCommand(sock, message) {
    const quoted = quotedMessage(message);

    if (!quoted) {
        return reply(sock, message, "Reply to a message");
    }

    if (typeof sock.sendMessage !== "function") {
        return reply(sock, message, "Message pinning isn't supported by this Baileys build.");
    }

    try {
        await sock.sendMessage(message.key.remoteJid, {
            pin: {
                type: 1,
                time: 86400,
                key: quoted.key
            }
        });

        return reply(sock, message, "_Message pinned_");
    } catch {
        return reply(
            sock,
            message,
            "Message pinning isn't supported by this Baileys build."
        );
    }
}


function normalizeDeleteJid(jid) {
    return String(jid || "").replace(/:\d+@/, "@").toLowerCase();
}

function isDeleteAdmin(participant) {
    return Boolean(
        participant &&
        (
            participant.admin === "admin" ||
            participant.admin === "superadmin" ||
            participant.isAdmin === true
        )
    );
}

async function deleteCommand(sock, message) {
    const jid = message.key.remoteJid;

    if (!jid?.endsWith("@g.us")) {
        return reply(sock, message, "_This command only works in groups._");
    }

    const quoted = quotedMessage(message);

    if (!quoted) {
        return reply(sock, message, "_Reply to the message you want to delete._");
    }

    const senderJids = [
        message.key.participant,
        message.key.participantAlt,
        message.participant,
        ...(message.key.fromMe === true ? [
            sock.user?.id,
            sock.user?.lid,
            sock.user?.phoneNumber
        ] : [])
    ].filter(Boolean);
    const botJids = [
        sock.user?.id,
        sock.user?.lid,
        sock.user?.phoneNumber
    ].filter(Boolean);

    let metadata;

    try {
        metadata = await sock.groupMetadata(jid);
    } catch {
        return reply(sock, message, "_Failed to fetch group information._");
    }

    const findMember = (jids) => {
        const wanted = jids
            .filter(Boolean)
            .map(normalizeDeleteJid);

        return metadata.participants.find(member => {
            const identities = [
                member.id,
                member.jid,
                member.lid,
                member.phoneNumber,
                member.phone_number
            ].filter(Boolean).map(normalizeDeleteJid);

            return identities.some(identity => wanted.includes(identity));
        });
    };

    if (!isDeleteAdmin(findMember(senderJids))) {
        return reply(sock, message, "_Only group admins can use this command._");
    }

    if (!isDeleteAdmin(findMember(botJids))) {
        return reply(sock, message, "_I need to be a group admin to delete messages._");
    }

    const quotedSender = quoted.key.participant;
    const botIdentities = botJids.map(normalizeDeleteJid);

    const targetKey = {
        ...quoted.key,
        fromMe: botIdentities.includes(normalizeDeleteJid(quotedSender))
    };

    try {
        await sock.sendMessage(jid, { delete: targetKey });
        await sock.sendMessage(jid, { delete: message.key });
    } catch (error) {
        console.error("[SPIDER-MD] Delete command error:", error);
        return reply(sock, message, "_Unable to delete the message._");
    }
}

function getMessageContextInfo(messageContent) {
    const content = unwrap(messageContent);
    const visited = new WeakSet();

    function find(node, depth = 0) {
        if (!node || typeof node !== "object" || depth > 12) return null;
        if (visited.has(node)) return null;
        visited.add(node);

        if (
            node.contextInfo &&
            typeof node.contextInfo === "object"
        ) {
            return node.contextInfo;
        }

        for (const [key, value] of Object.entries(node)) {
            if (key === "contextInfo") continue;
            const found = find(value, depth + 1);
            if (found) return found;
        }

        return null;
    }

    return find(content);
}

function extractMessageText(messageContent) {
    const content = unwrap(messageContent);
    const candidates = [
        content?.conversation,
        content?.extendedTextMessage?.text,
        content?.imageMessage?.caption,
        content?.videoMessage?.caption,
        content?.documentMessage?.caption
    ];
    return candidates.find(value => typeof value === "string") ?? "";
}

async function quotedCommand(sock, message) {
    const repliedMessage = quotedMessage(message);

    if (!repliedMessage) {
        return reply(sock, message, "_Reply to a message that quotes another message._");
    }

    // Use SPIDER-MD's own bounded in-memory cache first. The embedded
    // quoted payload can omit nested contextInfo fields on some message types.
    let sourceMessage = repliedMessage;
    const cachedMessage = getStoredMessage(repliedMessage.key?.id);

    if (
        cachedMessage?.message &&
        (!cachedMessage.jid || cachedMessage.jid === message.key.remoteJid)
    ) {
        sourceMessage = cachedMessage;
    }

    // Keep compatibility with sockets that expose an external message store.
    const store = sock.store || sock.messageStore;
    if (
        sourceMessage === repliedMessage &&
        typeof store?.loadMessage === "function" &&
        repliedMessage.key?.id
    ) {
        try {
            const storedMessage = await store.loadMessage(
                message.key.remoteJid,
                repliedMessage.key.id
            );
            if (storedMessage?.message) sourceMessage = storedMessage;
        } catch (error) {
            console.warn(
                "[SPIDER-MD] Quoted command store lookup failed:",
                error?.message || error
            );
        }
    }

    const sourceContext = getMessageContextInfo(sourceMessage.message);
    const originalMessage = sourceContext?.quotedMessage;

    if (!originalMessage) {
        return reply(
            sock,
            message,
            "_The replied message does not contain an earlier quoted message._"
        );
    }

    const originalText = extractMessageText(originalMessage);

    if (originalText.length === 0) {
        return reply(sock, message, "_The earlier quoted message does not contain text._");
    }

    return sock.sendMessage(
        message.key.remoteJid,
        { text: originalText },
        { quoted: message }
    );
}


async function msgUnpinCommand(sock, message) {
    const quoted = quotedMessage(message);
    if (!quoted) return reply(sock, message, "Reply to a message to unpin it.");
    try {
        await sock.sendMessage(message.key.remoteJid, {
            pin: { type: 2, key: quoted.key }
        });
        return reply(sock, message, "_Message unpinned_");
    } catch (error) {
        console.error("[SPIDER-MD] Message unpin failed:", error?.message || error);
        return reply(sock, message, "_Unable to unpin this message._");
    }
}

async function starMessageCommand(sock, message, star) {
    const quoted = quotedMessage(message);
    if (!quoted) return reply(sock, message, "Reply to a message.");
    const ownIds = [sock.user?.id, sock.user?.lid, sock.user?.phoneNumber]
        .filter(Boolean)
        .map(value => String(value).replace(/:\d+@/, "@").toLowerCase());
    const participant = String(quoted.key.participant || "").replace(/:\d+@/, "@").toLowerCase();
    const fromMe = Boolean(quoted.key.fromMe || (participant && ownIds.includes(participant)));
    try {
        await sock.chatModify({
            star: {
                messages: [{ id: quoted.key.id, fromMe }],
                star
            }
        }, message.key.remoteJid);
        return reply(sock, message, star ? "_Message starred successfully._" : "_Message unstarred successfully._");
    } catch (error) {
        console.error("[SPIDER-MD] Message star update failed:", error?.message || error);
        return reply(sock, message, star ? "_Unable to star this message._" : "_Unable to unstar this message._");
    }
}

function makePlugin(name, aliases, execute, ownerOnly = true) {
    return {
        name,
        aliases,
        category: "WHATSAPP",
        ownerOnly,
        description: `${name} WhatsApp command`,
        execute
    };
}

export const whatsappPlugins = [
    makePlugin("quoted", [], quotedCommand, false),
    makePlugin("delete", [], deleteCommand, false),
    makePlugin("whois", [], whoisCommand),
    makePlugin("jid", [], jidCommand),
    makePlugin("pp", ["fullpp", "setpp"], ppCommand),
    makePlugin("fpp", [], fppCommand),
    makePlugin("pvd", [], pvdCommand),
    makePlugin("clear", [], async (sock, message) => {
        await sock.chatModify(
            {
                delete: true,
                lastMessages: [message]
            },
            message.key.remoteJid
        );

        return reply(sock, message, "_Cleared.._");
    }),
    makePlugin("archive", [], async (sock, message) => {
        await sock.chatModify(
            { archive: true },
            message.key.remoteJid
        );

        return reply(sock, message, "_Archived.._");
    }),
    makePlugin("unarchive", [], async (sock, message) => {
        await sock.chatModify(
            { archive: false },
            message.key.remoteJid
        );

        return reply(sock, message, "_Unarchived.._");
    }),
    makePlugin("chatpin", [], async (sock, message) => {
        await sock.chatModify(
            { pin: true },
            message.key.remoteJid
        );

        return reply(sock, message, "_Pined.._");
    }),
    makePlugin("chatunpin", ["unpinchat"], async (sock, message) => {
        await sock.chatModify(
            { pin: false },
            message.key.remoteJid
        );

        return reply(sock, message, "_Unpined.._");
    }),
    makePlugin("block", ["blk"], blockCommand),
    makePlugin("unblock", ["unblk"], unblockCommand),
    makePlugin("setbio", [], setBioCommand),
    makePlugin("setname", [], setNameCommand),
    makePlugin("forward", [], forwardCommand),
    makePlugin("caption", [], captionCommand),
    makePlugin("pin", [], msgPinCommand),
    makePlugin("unpin", [], msgUnpinCommand),
    makePlugin("star", [], async (sock, message) => starMessageCommand(sock, message, true)),
    makePlugin("unstar", [], async (sock, message) => starMessageCommand(sock, message, false)),
    makePlugin("getprivacy", [], async (sock, message) => {
        if (typeof sock.fetchPrivacySettings !== "function") return reply(sock, message, "_Privacy settings are not supported by this Baileys build._");
        try {
            const settings = await sock.fetchPrivacySettings(true);
            const fields = [
                ["Read receipts", settings.readreceipts], ["Profile photo", settings.profile],
                ["Status", settings.status], ["Online", settings.online],
                ["Last seen", settings.last], ["Group add", settings.groupadd],
                ["Calls", settings.calladd]
            ].filter(([, value]) => value !== undefined);
            return reply(sock, message, "*Current WhatsApp Privacy Settings*\n\n" + fields.map(([label, value]) => `*${label}:* ${value}`).join("\n"));
        } catch (error) {
            console.error("[SPIDER-MD] Privacy settings lookup failed:", error?.message || error);
            return reply(sock, message, "_Unable to fetch privacy settings._");
        }
    })
];
