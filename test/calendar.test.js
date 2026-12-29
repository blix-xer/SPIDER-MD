import test from "node:test";
import assert from "node:assert/strict";
import { buildCalendarResponse, calendarInternals } from "../src/plugins/calendar.js";

test("calendar uses the requested timezone for the displayed local date", () => {
    const result = buildCalendarResponse(new Date("2026-12-29T19:00:00.000Z"), {
        timeZone: "Asia/Kolkata"
    });
    assert.equal(result.date, "2026-12-30");
    assert.match(result.lines.join("\n"), /Wednesday/);
});

test("calendar supports Malayalam output without decorative Unicode fonts", () => {
    const result = buildCalendarResponse(new Date("2026-12-29T12:00:00.000Z"), {
        timeZone: "Asia/Kolkata",
        language: "ml"
    });
    const output = result.lines.join("\n");
    assert.match(output, /ഇന്നത്തെ മലയാളം കലണ്ടർ/);
    assert.match(output, /പഞ്ചാംഗം/);
    assert.doesNotMatch(output, /[𝘈-𝙕𝐀-𝐙]/u);
});

test("Panchangam calculations return valid month, nakshatra and tithi indexes", () => {
    const date = new Date("2026-12-29T12:00:00.000Z");
    const result = calendarInternals.getPanchangam(date, {
        latitude: 10.8505,
        longitude: 76.2711
    });
    assert.ok(result.month[1]);
    assert.ok(result.solarDay >= 1 && result.solarDay <= 32);
    assert.ok(result.nakshatra[1]);
    assert.ok(result.tithi[1]);
    assert.ok(result.tithiNumber >= 1 && result.tithiNumber <= 15);
});

test("invalid coordinate overrides safely fall back to central Kerala", () => {
    const originalLatitude = process.env.CALENDAR_LATITUDE;
    const originalLongitude = process.env.CALENDAR_LONGITUDE;
    process.env.CALENDAR_LATITUDE = "999";
    process.env.CALENDAR_LONGITUDE = "NaN";
    assert.deepEqual(calendarInternals.validCoordinates(), {
        latitude: 10.8505,
        longitude: 76.2711
    });
    if (originalLatitude === undefined) delete process.env.CALENDAR_LATITUDE;
    else process.env.CALENDAR_LATITUDE = originalLatitude;
    if (originalLongitude === undefined) delete process.env.CALENDAR_LONGITUDE;
    else process.env.CALENDAR_LONGITUDE = originalLongitude;
});
