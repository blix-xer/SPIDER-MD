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
    if (Array.isArray(value)) {
        return value.map(reviveBuffers);
    }

    if (
        !value ||
        typeof value !== "object" ||
        Buffer.isBuffer(value) ||
        value instanceof Uint8Array
    ) {
        return value;
    }

    if (value.type === "Buffer") {
        if (Array.isArray(value.data)) {
            return Buffer.from(value.data);
        }

        if (typeof value.data === "string") {
            return Buffer.from(value.data, "base64");
        }
    }

    const output = {};

    for (const key of Object.keys(value)) {
        output[key] = reviveBuffers(value[key]);
    }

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
    if (!message || typeof message !== "object") {
        return null;
    }

    let root = message;

    for (let i = 0; i < 10; i++) {
        const wrapped =
            root.ephemeralMessage?.message ||
            (
                root.documentWithCaptionMessage?.message &&
                !VV_WRAPPERS.some(key => root[key])
                    ? root.documentWithCaptionMessage.message
                    : null
            );

        if (!wrapped) break;

        root = wrapped;
    }

    const wrapperKey = VV_WRAPPERS.find(
        key => root[key]?.message
    );

    const inner = wrapperKey
        ? root[wrapperKey].message
        : root;

    if (!inner || typeof inner !== "object") {
        return null;
    }

    const type = [
        ...MEDIA_TYPES,
        ...TEXT_TYPES
    ].find(key => inner[key] !== undefined);

    if (!type) return null;

    if (typeof inner[type] === "string") {
        return wrapperKey
            ? {
                type,
                isText: true,
                text: inner[type],
                message: { [type]: inner[type] }
            }
            : null;
    }

    if (!wrapperKey && !inner[type]?.viewOnce) {
        return null;
    }

    const node = { ...inner[type] };
    delete node.viewOnce;

    const isText = TEXT_TYPES.includes(type);

    return {
        type,
        isText,
        text: isText ? node.text || "" : undefined,
        message: {
            ...inner,
            [type]: node
        }
    };
}

export function hasViewOnceContent(viewOnce) {
    if (!viewOnce) return false;

    if (viewOnce.isText) {
        return Boolean(viewOnce.text);
    }

    const node = viewOnce.message?.[viewOnce.type];

    return Boolean(
        node &&
        (node.mediaKey || node.url || node.directPath)
    );
}