export const VV_WRAPPERS = [
    "viewOnceMessage",
    "viewOnceMessageV2",
    "viewOnceMessageV2Extension"
];

export const MEDIA_TYPES = [
    "imageMessage",
    "videoMessage",
    "audioMessage",
    "documentMessage"
];

export const TEXT_TYPES = [
    "extendedTextMessage",
    "conversation"
];

export function reviveBuffers(value) {
    if (Array.isArray(value)) return value.map(reviveBuffers);

    if (
        !value ||
        typeof value !== "object" ||
        Buffer.isBuffer(value) ||
        value instanceof Uint8Array
    ) return value;

    if (value.type === "Buffer") {
        if (Array.isArray(value.data)) return Buffer.from(value.data);
        if (typeof value.data === "string") return Buffer.from(value.data, "base64");
    }

    const output = {};
    for (const key of Object.keys(value)) output[key] = reviveBuffers(value[key]);
    return output;
}

export function unwrapMessage(message) {
    let current = message || {};

    for (let i = 0; i < 10; i++) {
        const wrapped =
            current.ephemeralMessage?.message ||
            current.documentWithCaptionMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message;

        if (!wrapped) break;
        current = wrapped;
    }

    return current;
}

export function extractViewOnce(message) {
    if (!message || typeof message !== "object") return null;

    let current = message;
    let foundViewOnceWrapper = false;

    // WhatsApp may nest View Once inside ephemeral/document wrappers (or vice versa).
    // Walk the full wrapper chain instead of assuming View Once is only one level deep.
    for (let i = 0; i < 10; i++) {
        const viewOnceKey = VV_WRAPPERS.find(key => current[key]?.message);

        if (viewOnceKey) {
            foundViewOnceWrapper = true;
            current = current[viewOnceKey].message;
            continue;
        }

        const ordinaryWrapper =
            current.ephemeralMessage?.message ||
            current.documentWithCaptionMessage?.message;

        if (ordinaryWrapper) {
            current = ordinaryWrapper;
            continue;
        }

        break;
    }

    if (!current || typeof current !== "object") return null;

    const type = [...MEDIA_TYPES, ...TEXT_TYPES].find(
        key => current[key] !== undefined
    );

    if (!type) return null;

    const value = current[type];

    if (typeof value === "string") {
        return foundViewOnceWrapper
            ? {
                type,
                isText: true,
                text: value,
                message: { [type]: value }
            }
            : null;
    }

    if (!value || typeof value !== "object") return null;
    if (!foundViewOnceWrapper && value.viewOnce !== true) return null;

    const node = { ...value };
    delete node.viewOnce;

    const isText = TEXT_TYPES.includes(type);

    return {
        type,
        isText,
        text: isText ? node.text || "" : undefined,
        message: {
            ...current,
            [type]: node
        }
    };
}

export function hasViewOnceContent(viewOnce) {
    if (!viewOnce) return false;
    if (viewOnce.isText) return Boolean(viewOnce.text);

    const node = viewOnce.message?.[viewOnce.type];

    return Boolean(node && (node.mediaKey || node.url || node.directPath));
}
