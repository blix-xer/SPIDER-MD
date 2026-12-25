const REQUEST_TIMEOUT = 18000;
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36";

function jid(message) {
    return message?.key?.remoteJid;
}

function reply(sock, message, text) {
    return sock.sendMessage(jid(message), { text }, { quoted: message });
}

function clean(value, max = 500) {
    return String(value || "")
        .replace(/<[^>]*>/g, " ")
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);
}

function decodeHtml(value) {
    return String(value || "")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)));
}

async function fetchText(url, options = {}) {
    const response = await fetch(url, {
        method: "GET",
        redirect: "follow",
        headers: {
            "user-agent": USER_AGENT,
            "accept": options.accept || "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            ...(options.headers || {})
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT)
    });

    if (!response.ok) throw new Error("Provider returned HTTP " + response.status + ".");
    const length = Number(response.headers.get("content-length") || 0);
    if (length > 5 * 1024 * 1024) throw new Error("Provider response is too large.");
    const body = await response.text();
    if (body.length > 5 * 1024 * 1024) throw new Error("Provider response is too large.");
    return body;
}

function parseMeta(html, key) {
    const escaped = key.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    const patterns = [
        new RegExp('<meta[^>]+(?:property|name)=["\\']' + escaped + '["\\'][^>]+content=["\\']([^"\\']*)["\\']', "i"),
        new RegExp('<meta[^>]+content=["\\']([^"\\']*)["\\'][^>]+(?:property|name)=["\\']' + escaped + '["\\']', "i")
    ];
    for (const pattern of patterns) {
        const match = html.match(pattern);
        if (match) return clean(decodeHtml(match[1]), 1000);
    }
    return "";
}

function parseXmlTag(xml, tag) {
    const match = xml.match(new RegExp("<" + tag + ">([\\\\s\\\\S]*?)</" + tag + ">", "i"));
    return match ? clean(decodeHtml(match[1]), 700) : "";
}

function validUsername(value) {
    const username = String(value || "").trim().replace(/^@/, "");
    if (!/^[A-Za-z0-9._]{1,30}$/.test(username)) throw new Error("Enter a valid public username.");
    return username;
}

function safeWebsiteUrl(value) {
    let url;
    try { url = new URL(String(value || "").trim()); }
    catch { throw new Error("Provide a valid website URL."); }

    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new Error("Only public HTTP or HTTPS website URLs are supported.");
    }

    const host = url.hostname.toLowerCase();
    if (
        !host || host === "localhost" || host.endsWith(".localhost") ||
        host.endsWith(".local") || host.endsWith(".internal") ||
        host.endsWith(".test") || host.endsWith(".invalid") ||
        /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")
    ) {
        throw new Error("Private or local network addresses are not supported.");
    }
    return url;
}

async function githubInfo(sock, message, args) {
    const username = validUsername(args.join(" "));
    const response = await fetch("https://api.github.com/users/" + encodeURIComponent(username), {
        headers: { "accept": "application/vnd.github+json", "user-agent": "SPIDER-MD" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT)
    });

    if (response.status === 404) return reply(sock, message, "_GitHub user not found._");
    if (response.status === 403 || response.status === 429) {
        return reply(sock, message, "_GitHub rate limit reached. Try again later._");
    }
    if (!response.ok) throw new Error("GitHub returned HTTP " + response.status + ".");

    const user = await response.json();
    const lines = [
        "*GitHub Profile*", "",
        "*Username:* " + clean(user.login, 80),
        "*Name:* " + clean(user.name || "Not public", 120),
        "*Bio:* " + clean(user.bio || "Not public", 300),
        "*Account type:* " + clean(user.type, 40),
        "*Followers:* " + Number(user.followers || 0),
        "*Following:* " + Number(user.following || 0),
        "*Public repositories:* " + Number(user.public_repos || 0),
        "*Public gists:* " + Number(user.public_gists || 0),
        "*Profile:* " + user.html_url
    ];

    if (user.avatar_url) {
        return sock.sendMessage(jid(message), {
            image: { url: user.avatar_url },
            caption: lines.join("\n")
        }, { quoted: message });
    }
    return reply(sock, message, lines.join("\n"));
}

async function bingSearch(sock, message, args) {
    const query = args.join(" ").trim();
    if (!query) return reply(sock, message, "_Provide a search query. Example: .bing latest technology news_");

    const xml = await fetchText(
        "https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query),
        { accept: "application/rss+xml,application/xml,text/xml,*/*" }
    );
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].slice(0, 5);
    if (!items.length) return reply(sock, message, "_No search results found._");

    const results = items.map((item, index) => {
        const block = item[1];
        const title = parseXmlTag(block, "title");
        const description = parseXmlTag(block, "description");
        const link = parseXmlTag(block, "link");
        return (index + 1) + ". *" + (title || "Search result") + "*\n" +
            (description ? description + "\n" : "") + (link || "");
    });
    return reply(sock, message, "*Bing Search: " + clean(query, 150) + "*\n\n" + results.join("\n\n"));
}

async function imageSearch(sock, message, args) {
    const raw = args.join(" ").trim();
    if (!raw) return reply(sock, message, "_Provide a query. Example: .img nature, 3_");

    const parts = raw.match(/^(.*?)(?:,\s*(\d{1,2}))?$/);
    const query = (parts?.[1] || raw).trim();
    const count = Math.min(5, Math.max(1, Number(parts?.[2] || 3)));
    const html = await fetchText(
        "https://www.bing.com/images/search?q=" + encodeURIComponent(query) + "&form=HDRSC3",
        { accept: "text/html" }
    );

    const found = [];
    const seen = new Set();
    const blocks = html.match(/<a\b[^>]*class=["'][^"']*\biusc\b[^"']*["'][^>]*>/gi) || [];

    for (const block of blocks) {
        const attr = block.match(/\bm=["']([^"']+)["']/i);
        if (!attr) continue;
        let data;
        try { data = JSON.parse(decodeHtml(attr[1])); }
        catch { continue; }

        const imageUrl = String(data.murl || "");
        if (!/^https?:\/\//i.test(imageUrl) || seen.has(imageUrl)) continue;
        seen.add(imageUrl);
        found.push({ url: imageUrl, title: clean(data.t || query, 120) });
        if (found.length >= count) break;
    }

    if (!found.length) return reply(sock, message, "_No images found. Try a different search query._");

    for (let index = 0; index < found.length; index++) {
        const item = found[index];
        try {
            await sock.sendMessage(jid(message), {
                image: { url: item.url },
                caption: (index === 0 ? "*Image results for:* " + clean(query, 150) + "\n" : "") + item.title
            }, { quoted: message });
        } catch {
            // Continue if an individual image host is unavailable.
        }
    }
}

async function websiteScreenshot(sock, message, args) {
    const input = args.join(" ").trim();
    if (!input) return reply(sock, message, "_Provide a public website URL. Example: .ss https://example.com_");
    const target = safeWebsiteUrl(input);
    const screenshotUrl = "https://image.thum.io/get/width/1200/crop/900/noanimate/" + target.toString();
    return sock.sendMessage(jid(message), {
        image: { url: screenshotUrl },
        caption: "*Website screenshot*\n" + target.toString()
    }, { quoted: message });
}

async function instagramProfile(sock, message, args) {
    const username = validUsername(args.join(" "));
    const url = "https://www.instagram.com/" + encodeURIComponent(username) + "/";
    const html = await fetchText(url, {
        accept: "text/html,application/xhtml+xml",
        headers: { "accept-language": "en-US,en;q=0.9" }
    });
    const title = parseMeta(html, "og:title");
    const description = parseMeta(html, "og:description");
    const image = parseMeta(html, "og:image");

    if (!title && !description) {
        return reply(sock, message, "_Instagram did not provide public profile details. The account may be private or temporarily unavailable._");
    }

    const caption = [
        "*Public Instagram Profile*", "*Username:* @" + username,
        title ? "*Profile:* " + title : "",
        description ? "*Public details:* " + description : "",
        "*Link:* " + url
    ].filter(Boolean).join("\n");

    if (image && /^https:\/\//i.test(image)) {
        return sock.sendMessage(jid(message), { image: { url: image }, caption }, { quoted: message });
    }
    return reply(sock, message, caption);
}

function findTikTokProfile(value) {
    if (!value || typeof value !== "object") return null;
    if (value.userInfo?.user && value.userInfo?.stats) return value.userInfo;
    if (value.UserModule?.users) {
        const key = Object.keys(value.UserModule.users)[0];
        const user = value.UserModule.users[key];
        const stats = value.UserModule.stats?.[key];
        if (user && stats) return { user, stats };
    }
    for (const child of Object.values(value)) {
        if (child && typeof child === "object") {
            const found = findTikTokProfile(child);
            if (found) return found;
        }
    }
    return null;
}

async function tiktokProfile(sock, message, args) {
    const username = validUsername(args.join(" "));
    const url = "https://www.tiktok.com/@" + encodeURIComponent(username);
    const html = await fetchText(url, {
        accept: "text/html,application/xhtml+xml",
        headers: { "accept-language": "en-US,en;q=0.9" }
    });

    let profile = null;
    const scripts = [
        html.match(/<script[^>]+id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i)?.[1],
        html.match(/<script[^>]+id=["']SIGI_STATE["'][^>]*>([\s\S]*?)<\/script>/i)?.[1]
    ].filter(Boolean);

    for (const script of scripts) {
        try {
            profile = findTikTokProfile(JSON.parse(script));
            if (profile) break;
        } catch {
            // Try the other public page data format.
        }
    }

    if (!profile) {
        const title = parseMeta(html, "og:title");
        const description = parseMeta(html, "og:description");
        if (!title && !description) {
            return reply(sock, message, "_TikTok did not provide public profile details. Try again later._");
        }
        return reply(sock, message, "*Public TikTok Profile*\n" +
            "*Username:* @" + username + "\n" +
            (title ? "*Profile:* " + title + "\n" : "") +
            (description ? "*Public details:* " + description + "\n" : "") +
            "*Link:* " + url);
    }

    const user = profile.user || {};
    const stats = profile.stats || {};
    const caption = [
        "*Public TikTok Profile*",
        "*Username:* @" + clean(user.uniqueId || username, 80),
        "*Name:* " + clean(user.nickname || "Not public", 100),
        "*Bio:* " + clean(user.signature || "Not public", 250),
        "*Verified:* " + (user.verified ? "Yes" : "No"),
        "*Followers:* " + Number(stats.followerCount || 0).toLocaleString("en-US"),
        "*Following:* " + Number(stats.followingCount || 0).toLocaleString("en-US"),
        "*Likes:* " + Number(stats.heartCount || 0).toLocaleString("en-US"),
        "*Videos:* " + Number(stats.videoCount || 0).toLocaleString("en-US"),
        "*Link:* " + url
    ].join("\n");

    const avatar = user.avatarLarger || user.avatarMedium || user.avatarThumb;
    if (avatar && /^https:\/\//i.test(avatar)) {
        return sock.sendMessage(jid(message), { image: { url: avatar }, caption }, { quoted: message });
    }
    return reply(sock, message, caption);
}

async function telegramPublicProfile(sock, message, args) {
    const username = validUsername(args.join(" "));
    const url = "https://t.me/" + encodeURIComponent(username);
    const html = await fetchText(url, { accept: "text/html" });
    const title = parseMeta(html, "og:title");
    const description = parseMeta(html, "og:description");
    const image = parseMeta(html, "og:image");

    if (!title && !description) {
        return reply(sock, message, "_No public Telegram page was found for that username._");
    }

    const caption = [
        "*Public Telegram Page*", "*Username:* @" + username,
        title ? "*Name:* " + title : "",
        description ? "*About:* " + description : "",
        "*Link:* " + url
    ].filter(Boolean).join("\n");

    if (image && /^https:\/\//i.test(image)) {
        return sock.sendMessage(jid(message), { image: { url: image }, caption }, { quoted: message });
    }
    return reply(sock, message, caption);
}

async function gmailCheck(sock, message, args) {
    const email = args.join("").trim().toLowerCase();
    if (!email || email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_{|}~-]+@(?:gmail\.com|googlemail\.com)$/i.test(email)) {
        return reply(sock, message, "_Provide a valid Gmail address. Example: .gm example@gmail.com_");
    }
    return reply(sock, message,
        "*Gmail address format check*\n" +
        "*Address:* " + email + "\n*Format:* Valid\n\n" +
        "_This only checks the address format. It does not look up account identity, private profile details, IP addresses or account activity._");
}

function plugin(name, description, execute, aliases = []) {
    return { name, aliases, category: "SEARCH", description, execute };
}

export const searchStalkPlugins = [
    plugin("img", "Search public web images.", imageSearch),
    plugin("bing", "Search the web with Bing.", bingSearch, ["bg"]),
    plugin("ss", "Take a screenshot of a public website.", websiteScreenshot),
    plugin("ig", "Show publicly available Instagram profile details.", instagramProfile),
    plugin("gitinfo", "Show public GitHub profile information.", githubInfo),
    plugin("tkt", "Show publicly available TikTok profile details.", tiktokProfile),
    plugin("tgram", "Show a public Telegram channel, group or bot page.", telegramPublicProfile),
    plugin("gm", "Check Gmail address format only.", gmailCheck)
];
