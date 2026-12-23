/*
 * YouTube playback adapter for SPIDER-MD.
 * Independently implemented using the documented YouTube.js and BotGuard APIs.
 * Architecture reference: XBOTMD by Aswin Sparky:
 * https://github.com/Aswin-Sparky/XBOTMD
 *
 * No YouTube Data API key is required.
 */
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const CLIENT_TYPES = ["WEB", "MWEB", "YTMUSIC", "ANDROID"];
const BOTGUARD_REQUEST_KEY = "O43z0dpjhgX20SCx4KAo";
const clients = new Map();

let youtubeLibPromise = null;
let botguardLibPromise = null;

async function getYoutubeLib() {
    if (!youtubeLibPromise) {
        youtubeLibPromise = import("youtubei.js").then(yt => {
            yt.Platform.load({
                ...yt.Platform.shim,
                eval: async data =>
                    new Function(typeof data === "string" ? data : data.output)()
            });
            return yt;
        }).catch(error => {
            youtubeLibPromise = null;
            throw error;
        });
    }

    return youtubeLibPromise;
}

async function getBotguardLibs() {
    if (!botguardLibPromise) {
        botguardLibPromise = Promise.all([
            import("bgutils-js/botguard"),
            import("bgutils-js/webpo"),
            import("bgutils-js/utils"),
            import("jsdom")
        ]).then(([botguard, webpo, utils, jsdom]) => ({
            botguard,
            webpo,
            utils,
            JSDOM: jsdom.JSDOM
        })).catch(error => {
            botguardLibPromise = null;
            throw error;
        });
    }

    return botguardLibPromise;
}

async function getClient(clientType) {
    const { Innertube, UniversalCache } = await getYoutubeLib();
    let pending = clients.get(clientType);

    if (!pending) {
        pending = Innertube.create({
            cache: new UniversalCache(false),
            generate_session_locally: true,
            retrieve_player: true,
            client_type: clientType
        });

        clients.set(clientType, pending);
        pending.catch(() => {
            if (clients.get(clientType) === pending) {
                clients.delete(clientType);
            }
        });
    }

    return pending;
}

let domWindow = null;
let botguardQueue = Promise.resolve();

async function withDom(task) {
    const { JSDOM } = await getBotguardLibs();
    const run = async () => {
        if (!domWindow) {
            domWindow = new JSDOM(
                "<!DOCTYPE html><html><body></body></html>",
                {
                    url: "https://www.youtube.com",
                    referrer: "https://www.youtube.com/"
                }
            ).window;
        }

        const previousWindow = globalThis.window;
        const previousDocument = globalThis.document;
        const previousLocation = globalThis.location;
        const previousOrigin = globalThis.origin;

        globalThis.window = domWindow;
        globalThis.document = domWindow.document;
        globalThis.location = domWindow.location;
        globalThis.origin = domWindow.origin;
        if (!("navigator" in globalThis)) {
            Object.defineProperty(globalThis, "navigator", {
                value: domWindow.navigator,
                configurable: true
            });
        }

        try {
            return await task();
        } finally {
            if (previousWindow === undefined) {
                delete globalThis.window;
            } else {
                globalThis.window = previousWindow;
            }

            if (previousDocument === undefined) {
                delete globalThis.document;
            } else {
                globalThis.document = previousDocument;
            }
            if (previousLocation === undefined) {
                delete globalThis.location;
            } else {
                globalThis.location = previousLocation;
            }
            if (previousOrigin === undefined) {
                delete globalThis.origin;
            } else {
                globalThis.origin = previousOrigin;
            }
        }
    };

    const result = botguardQueue.then(run, run);
    botguardQueue = result.catch(() => {});
    return result;
}

async function createMinter() {
    const { botguard, webpo, utils: bgUtils } = await getBotguardLibs();
    const challenge = await botguard.getChallenge({
        requestKey: BOTGUARD_REQUEST_KEY,
        fetchFunction: (url, init) => fetch(url, init)
    });

    const script =
        challenge?.interpreterJavascript
            ?.privateDoNotAccessOrElseSafeScriptWrappedValue;

    if (!script) {
        throw new Error("BotGuard challenge did not include its interpreter.");
    }

    const webPoSignalOutput = [];

    const snapshot = await withDom(async () => {
        new Function(script)();

        const client = await botguard.BotGuardClient.create({
            program: challenge.program,
            globalName: challenge.globalName,
            globalObject: globalThis
        });

        return client.snapshot({ webPoSignalOutput });
    });

    const response = await fetch(bgUtils.buildURL("GenerateIT"), {
        method: "POST",
        headers: bgUtils.getHeaders(),
        body: JSON.stringify([BOTGUARD_REQUEST_KEY, snapshot]),
        signal: AbortSignal.timeout(20000)
    });

    if (!response.ok) {
        throw new Error("BotGuard token service returned HTTP " + response.status);
    }

    const [
        integrityToken,
        estimatedTtlSecs,
        mintRefreshThreshold,
        websafeFallbackToken
    ] = await response.json();

    if (!integrityToken) {
        throw new Error("BotGuard did not return an integrity token.");
    }

    const minter = await withDom(() =>
        webpo.WebPoMinter.create(
            {
                integrityToken,
                estimatedTtlSecs,
                mintRefreshThreshold,
                websafeFallbackToken
            },
            webPoSignalOutput
        )
    );

    const ttl = Math.max(
        60,
        (estimatedTtlSecs || 0) - (mintRefreshThreshold || 0)
    );

    return {
        minter,
        expiresAt: Date.now() + ttl * 1000
    };
}

let minterEntry = null;

async function currentMinter() {
    if (minterEntry && Date.now() < minterEntry.expiresAt) {
        return minterEntry.promise;
    }

    const entry = { expiresAt: Infinity };

    entry.promise = createMinter().then(
        result => {
            entry.expiresAt = result.expiresAt;
            return result.minter;
        },
        error => {
            if (minterEntry === entry) {
                minterEntry = null;
            }
            throw error;
        }
    );

    minterEntry = entry;
    return entry.promise;
}

async function mintPoToken(videoId) {
    const minter = await currentMinter();
    return withDom(() => minter.mintAsWebsafeString(videoId));
}

function mapVideo(video) {
    return {
        id: video.video_id,
        title: String(video.title || "YouTube Video"),
        url: "https://www.youtube.com/watch?v=" + video.video_id,
        duration: video.duration?.text || "Unknown",
        author: video.author?.name || "Unknown"
    };
}

export async function search(query, limit = 5) {
    const errors = [];

    for (const clientType of CLIENT_TYPES) {
        try {
            const innertube = await getClient(clientType);
            const response = await innertube.search(query, { type: "video" });

            const results = (response.videos || [])
                .filter(video => video.type === "Video" && video.video_id)
                .slice(0, limit)
                .map(mapVideo);

            if (results.length) {
                return results;
            }
        } catch (error) {
            errors.push(clientType + ": " + error.message);
        }
    }

    if (errors.length) {
        throw new Error(errors.join(" | "));
    }

    return [];
}

function extractVideoId(input) {
    try {
        const url = new URL(String(input || "").trim());
        const host = url.hostname.toLowerCase();

        if (host === "youtu.be" || host === "www.youtu.be") {
            return url.pathname.split("/").filter(Boolean)[0] || null;
        }

        if (
            host === "youtube.com" ||
            host === "www.youtube.com" ||
            host === "m.youtube.com" ||
            host === "music.youtube.com"
        ) {
            if (url.pathname === "/watch") {
                return url.searchParams.get("v");
            }

            return url.pathname.match(
                /^\/(?:shorts|live|embed|v)\/([\w-]{11})/
            )?.[1] || null;
        }
    } catch {}

    return null;
}

async function streamToMp3(innertube, videoId, poToken) {
    const tempDir = await mkdtemp(join(tmpdir(), "spider-md-youtube-"));
    const sourcePath = join(tempDir, "source-media");
    const outputPath = join(tempDir, "audio.mp3");

    try {
        const options = {
            type: "audio",
            quality: "best",
            format: "mp4",
            codec: "mp4a"
        };

        if (poToken) {
            options.po_token = poToken;
        }

        const mediaStream = await innertube.download(videoId, options);

        if (!mediaStream) {
            throw new Error("YouTube returned an empty audio stream.");
        }

        const readable = typeof mediaStream.getReader === "function"
            ? Readable.fromWeb(mediaStream)
            : mediaStream;

        await pipeline(readable, createWriteStream(sourcePath));

        const sourceStats = await stat(sourcePath);
        if (!sourceStats.size) {
            throw new Error("YouTube returned an empty audio file.");
        }

        await execFileAsync(
            "ffmpeg",
            [
                "-hide_banner",
                "-loglevel", "error",
                "-y",
                "-i", sourcePath,
                "-vn",
                "-codec:a", "libmp3lame",
                "-q:a", "5",
                outputPath
            ],
            {
                timeout: 180000,
                maxBuffer: 8 * 1024 * 1024
            }
        );

        const buffer = await readFile(outputPath);
        if (!buffer.length) {
            throw new Error("FFmpeg produced an empty MP3 file.");
        }

        return buffer;
    } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
}

export async function downloadAudio(videoUrl) {
    const videoId = extractVideoId(videoUrl);

    if (!/^[\w-]{11}$/.test(videoId || "")) {
        throw new Error("A valid YouTube video link is required.");
    }

    let poToken = null;
    let tokenError = null;

    try {
        poToken = await mintPoToken(videoId);
    } catch (error) {
        tokenError = error;
        console.warn("[SPIDER-MD] BotGuard token unavailable:", error.message);
    }

    const errors = [];

    for (const clientType of CLIENT_TYPES) {
        try {
            const innertube = await getClient(clientType);

            try {
                return await streamToMp3(innertube, videoId, poToken);
            } catch (firstError) {
                if (!poToken) {
                    throw firstError;
                }

                console.warn(
                    "[SPIDER-MD] Retrying " + clientType + " without PoToken:",
                    firstError.message
                );

                return await streamToMp3(innertube, videoId, null);
            }
        } catch (error) {
            errors.push(clientType + ": " + error.message);
        }
    }

    if (tokenError) {
        errors.unshift("BotGuard: " + tokenError.message);
    }

    throw new Error(errors.join(" | ") || "All YouTube clients failed.");
}
