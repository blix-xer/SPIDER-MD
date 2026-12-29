import { config } from "../config.js";

const WEEKDAYS = [
    ["ഞായർ", "Sunday"], ["തിങ്കൾ", "Monday"], ["ചൊവ്വ", "Tuesday"],
    ["ബുധൻ", "Wednesday"], ["വ്യാഴം", "Thursday"], ["വെള്ളി", "Friday"],
    ["ശനി", "Saturday"]
];

const MONTHS = [
    ["ചിങ്ങം", "Chingam"], ["കന്നി", "Kanni"], ["തുലാം", "Thulam"],
    ["വൃശ്ചികം", "Vrischikam"], ["ധനു", "Dhanu"], ["മകരം", "Makaram"],
    ["കുംഭം", "Kumbham"], ["മീനം", "Meenam"], ["മേടം", "Medam"],
    ["ഇടവം", "Idavam"], ["മിഥുനം", "Mithunam"], ["കർക്കടകം", "Karkidakam"]
];

const NAKSHATRAS = [
    ["അശ്വതി", "Ashwathi"], ["ഭരണി", "Bharani"], ["കാർത്തിക", "Karthika"],
    ["രോഹിണി", "Rohini"], ["മകയിരം", "Makiryam"], ["തിരുവാതിര", "Thiruvathira"],
    ["പുണർതം", "Punartham"], ["പൂയം", "Pooyam"], ["ആയില്യം", "Aayilyam"],
    ["മകം", "Makam"], ["പൂരം", "Pooram"], ["ഉത്രം", "Uthram"],
    ["അത്തം", "Atham"], ["ചിത്തിര", "Chithira"], ["ചോതി", "Chothi"],
    ["വിശാഖം", "Vishakham"], ["അനിഴം", "Anizham"], ["തൃക്കേട്ട", "Thrikketta"],
    ["മൂലം", "Moolam"], ["പൂരാടം", "Pooradam"], ["ഉത്രാടം", "Uthradam"],
    ["തിരുവോണം", "Thiruvonam"], ["അവിട്ടം", "Avittam"], ["ചതയം", "Chathayam"],
    ["പൂരുരുട്ടാതി", "Pooruruttathi"], ["ഉത്രട്ടാതി", "Uthrattathi"],
    ["രേവതി", "Revathi"]
];

const TITHIS = [
    ["പ്രഥമ", "Prathama"], ["ദ്വിതീയ", "Dwitiya"], ["തൃതീയ", "Tritiya"],
    ["ചതുർത്ഥി", "Chaturthi"], ["പഞ്ചമി", "Panchami"], ["ഷഷ്ഠി", "Shashti"],
    ["സപ്തമി", "Saptami"], ["അഷ്ടമി", "Ashtami"], ["നവമി", "Navami"],
    ["ദശമി", "Dashami"], ["ഏകാദശി", "Ekadashi"], ["ദ്വാദശി", "Dwadashi"],
    ["ത്രയോദശി", "Trayodashi"], ["ചതുർദശി", "Chaturdashi"], ["പൗർണ്ണമി", "Purnima"]
];

const AMAVASYA = ["അമാവാസി", "Amavasya"];

const GREETINGS = [
    [12, "സുപ്രഭാതം", "Good Morning"],
    [17, "ശുഭ ഉച്ച", "Good Afternoon"],
    [20, "ശുഭ സായാഹ്നം", "Good Evening"],
    [24, "ശുഭ രാത്രി", "Good Night"]
];

const HOLIDAY_CACHE = new Map();
const DAY_MS = 86400000;
const DEG = Math.PI / 180;
const norm = value => ((value % 360) + 360) % 360;

function zonedParts(date, timeZone) {
    const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
        hourCycle: "h23"
    }).formatToParts(date);
    return Object.fromEntries(parts.filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
}

function localDate(parts) {
    return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12));
}

function julianDay(date) {
    return date.getTime() / DAY_MS + 2440587.5;
}

// Low-precision Meeus solar longitude; sufficient for a calendar display, not
// for selecting ritual muhurta or replacing a published regional panchangam.
function solarLongitude(jd) {
    const t = (jd - 2451545) / 36525;
    const l0 = norm(280.46646 + 36000.76983 * t + 0.0003032 * t * t);
    const m = norm(357.52911 + 35999.05029 * t - 0.0001537 * t * t) * DEG;
    const c = (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(m)
        + (0.019993 - 0.000101 * t) * Math.sin(2 * m)
        + 0.000289 * Math.sin(3 * m);
    return norm(l0 + c);
}

// Compact lunar longitude approximation with the largest periodic terms.
function lunarLongitude(jd) {
    const t = (jd - 2451545) / 36525;
    const lp = norm(218.3164477 + 481267.88123421 * t - 0.0015786 * t * t);
    const d = norm(297.8501921 + 445267.1114034 * t - 0.0018819 * t * t) * DEG;
    const m = norm(357.5291092 + 35999.0502909 * t - 0.0001536 * t * t) * DEG;
    const mp = norm(134.9633964 + 477198.8675055 * t + 0.0087414 * t * t) * DEG;
    const f = norm(93.2720950 + 483202.0175233 * t - 0.0036539 * t * t) * DEG;
    const terms = [
        [6.289, mp], [1.274, 2 * d - mp], [0.658, 2 * d],
        [0.214, 2 * mp], [-0.186, m], [-0.114, 2 * f],
        [0.059, 2 * d - 2 * mp], [0.057, 2 * d - m - mp],
        [0.053, 2 * d + mp], [0.046, 2 * d - m],
        [0.041, m - mp], [-0.035, d], [-0.031, m + mp],
        [-0.015, 2 * f - 2 * d], [0.011, 2 * d - 4 * mp]
    ];
    return norm(lp + terms.reduce((sum, [coefficient, angle]) => sum + coefficient * Math.sin(angle), 0));
}

function lahiriAyanamsa(year) {
    return 23.85675 + 0.013968 * (year - 2000);
}

function getPanchangam(date, coordinates) {
    const jd = julianDay(date);
    const year = date.getUTCFullYear();
    const ayanamsa = lahiriAyanamsa(year);
    const sunTropical = solarLongitude(jd);
    const moonTropical = lunarLongitude(jd);
    const sunSidereal = norm(sunTropical - ayanamsa);
    const moonSidereal = norm(moonTropical - ayanamsa);
    const elongation = norm(moonTropical - sunTropical);
    const tithiNumber = Math.floor(elongation / 12);
    const paksha = tithiNumber < 15 ? "Shukla Paksha" : "Krishna Paksha";
    const tithiIndex = tithiNumber % 15;
    const tithi = tithiIndex === 14 && tithiNumber >= 15 && elongation >= 348
        ? AMAVASYA
        : (TITHIS[tithiIndex] || TITHIS[14]);
    const nakshatraIndex = Math.floor(moonSidereal / (360 / 27));
    const nakshatra = NAKSHATRAS[nakshatraIndex];

    // Kerala solar months begin with Chingam at sidereal Leo (120 degrees).
    const sign = Math.floor(sunSidereal / 30);
    const monthIndex = (sign - 4 + 12) % 12;
    let daysSinceIngress = 0;
    for (let offset = 0; offset <= 32; offset++) {
        const previous = norm(solarLongitude(jd - offset) - lahiriAyanamsa(year));
        if (Math.floor(previous / 30) !== sign) {
            daysSinceIngress = Math.max(0, offset - 1);
            break;
        }
    }
    const solarDay = daysSinceIngress + 1;
    const pakshaName = paksha;
    return {
        month: MONTHS[monthIndex],
        solarDay,
        nakshatra,
        tithi,
        paksha: pakshaName,
        tithiNumber: tithiIndex + 1,
        sunSidereal,
        moonSidereal,
        coordinates
    };
}

function getGreeting(hour) {
    return GREETINGS.find(([limit]) => hour < limit) || GREETINGS[0];
}

function validCoordinates() {
    const latitude = Number(process.env.CALENDAR_LATITUDE ?? 10.8505);
    const longitude = Number(process.env.CALENDAR_LONGITUDE ?? 76.2711);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        return { latitude: 10.8505, longitude: 76.2711 };
    }
    return { latitude, longitude };
}

async function fetchPublicHolidays(year) {
    const cached = HOLIDAY_CACHE.get(year);
    if (cached && Date.now() - cached.at < 12 * 60 * 60 * 1000) return cached.items;
    try {
        const response = await fetch("https://date.nager.at/api/v3/PublicHolidays/" + year + "/IN", {
            signal: AbortSignal.timeout(4500),
            headers: { accept: "application/json" }
        });
        if (!response.ok) throw new Error("Holiday service HTTP " + response.status);
        const data = await response.json();
        if (!Array.isArray(data)) throw new Error("Invalid holiday response");
        const items = data.map(item => ({
            date: String(item.date || ""),
            name: String(item.localName || item.name || "").trim()
        })).filter(item => /^\d{4}-\d{2}-\d{2}$/.test(item.date) && item.name);
        HOLIDAY_CACHE.set(year, { at: Date.now(), items });
        return items;
    } catch (error) {
        console.warn("[SPIDER-MD] Public holiday lookup unavailable:", error?.message || error);
        return cached?.items || [];
    }
}

function formatDate(date, timeZone, locale) {
    return new Intl.DateTimeFormat(locale, {
        timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric"
    }).format(date);
}

export function buildCalendarResponse(now = new Date(), options = {}) {
    const timeZone = options.timeZone || config.timezone || "Asia/Kolkata";
    const language = options.language || "en";
    const parts = zonedParts(now, timeZone);
    const date = localDate(parts);
    const weekday = WEEKDAYS[date.getUTCDay()];
    const greeting = getGreeting(parts.hour);
    const panchang = getPanchangam(date, validCoordinates());
    const isMalayalam = language === "ml";
    const lines = [];

    lines.push("🌸 *" + greeting[isMalayalam ? 1 : 2] + "!* 🌸", "");
    lines.push(isMalayalam ? "📅 *ഇന്നത്തെ മലയാളം കലണ്ടർ*" : "📅 *Daily Calendar*", "");
    lines.push("🗓️ *" + formatDate(now, timeZone, isMalayalam ? "ml-IN" : "en-IN") + "*");
    lines.push("📆 " + (isMalayalam ? "ദിവസം" : "Day") + ": *" + weekday[isMalayalam ? 0 : 1] + "*", "");
    lines.push(isMalayalam ? "🌙 *പഞ്ചാംഗം*" : "🌙 *Panchangam*");
    lines.push((isMalayalam ? "മലയാള മാസം" : "Malayalam Month") + ": *" +
        panchang.month[isMalayalam ? 0 : 1] + " " + panchang.solarDay + "*");
    lines.push((isMalayalam ? "നക്ഷത്രം" : "Nakshatram") + ": *" +
        panchang.nakshatra[isMalayalam ? 0 : 1] + "*");
    lines.push((isMalayalam ? "തിഥി" : "Tithi") + ": *" +
        panchang.tithi[isMalayalam ? 0 : 1] + "* (" + panchang.paksha + ")", "");

    return { lines, year: parts.year, date: date.toISOString().slice(0, 10), timeZone };
}

export async function getCalendarResponse(now = new Date(), options = {}) {
    const result = buildCalendarResponse(now, options);
    const holidays = await fetchPublicHolidays(result.year);
    const holiday = holidays.find(item => item.date === result.date);
    if (holiday) {
        result.lines.push((options.language === "ml" ? "🎉 *പ്രത്യേക ദിനം*" : "🎉 *Public holiday / observance*"));
        result.lines.push("• " + holiday.name, "");
    }
    result.lines.push(options.language === "ml" ? "🙏 നല്ലൊരു ദിവസം ആശംസിക്കുന്നു!" : "🙏 Wishing you a wonderful day!");
    return result.lines.join("\n");
}

export const calendarInternals = Object.freeze({
    zonedParts,
    solarLongitude,
    lunarLongitude,
    lahiriAyanamsa,
    getPanchangam,
    validCoordinates
});

export const calendarPlugin = {
    name: "calendar",
    category: "TOOLS",
    description: "Show today's Gregorian and Malayalam calendar with Panchangam details.",
    async execute(sock, message, args = []) {
        const language = String(args[0] || "").toLowerCase() === "ml" ? "ml" : "en";
        try {
            const response = await getCalendarResponse(new Date(), {
                timeZone: config.timezone || "Asia/Kolkata",
                language
            });
            return sock.sendMessage(message.key.remoteJid, { text: response }, { quoted: message });
        } catch (error) {
            console.error("[SPIDER-MD] Calendar command failed:", error?.message || error);
            return sock.sendMessage(message.key.remoteJid, {
                text: "Calendar is temporarily unavailable. Please try again later."
            }, { quoted: message });
        }
    }
};
