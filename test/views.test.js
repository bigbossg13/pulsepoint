import { test } from "node:test";
import assert from "node:assert/strict";
import { googleCalendarUrl, icsFile } from "../public/js/calendar.js";
import { dateSpan, inSpan, readDates, todayIn, writeDates } from "../public/js/dates.js";
import { distanceKm, formatDistance, nearest, usesMiles } from "../public/js/nearby.js";
import { indexRegions, regionAdvancement, regionName } from "../public/js/regions.js";
import { addLastSeason } from "../lib/merge.js";

test("date presets", () => {
  assert.deepEqual(dateSpan({ preset: "weekend" }, "2026-12-25"), ["2026-12-26", "2026-12-27"]); // Friday
  assert.deepEqual(dateSpan({ preset: "weekend" }, "2026-12-26"), ["2026-12-26", "2026-12-27"]);
  assert.deepEqual(dateSpan({ preset: "weekend" }, "2026-12-27"), ["2026-12-26", "2026-12-27"]);
  assert.deepEqual(dateSpan({ preset: "30days" }, "2026-12-25"), ["2026-12-25", "2027-01-24"]);
  assert.deepEqual(dateSpan({ preset: "custom", from: "2027-02-01", to: "2027-01-01" }), ["2027-01-01", "2027-02-01"]);
});

test("events match a span they overlap", () => {
  const e = { start: "2026-12-25", end: "2026-12-26" };
  assert.ok(inSpan(e, ["2026-12-26", "2026-12-27"]));
  assert.ok(!inSpan(e, ["2026-12-27", ""]));
  assert.ok(inSpan(e, ["", "2026-12-25"]));
  assert.ok(!inSpan({ start: null }, ["2026-12-27", ""]));
  assert.ok(inSpan({ start: null }, ["", ""]));
});

test("the date filter survives a trip through the URL", () => {
  for (const f of [
    { preset: "any", from: "", to: "" },
    { preset: "weekend", from: "", to: "" },
    { preset: "custom", from: "2026-12-01", to: "" },
    { preset: "custom", from: "2026-12-01", to: "2026-12-31" },
  ]) assert.deepEqual(readDates(writeDates(f)), f);
  assert.equal(readDates("nonsense").preset, "any");
  assert.equal(readDates(null).preset, "any");
});

test("today is the event's own day", () => {
  const now = new Date("2026-12-25T20:00:00Z");
  assert.equal(todayIn("Australia/Sydney", now), "2026-12-26");
  assert.equal(todayIn("America/Los_Angeles", now), "2026-12-25");
  assert.match(todayIn("Not/AZone", now), /^2026-12-2/);
});

test("distances", () => {
  const houston = [29.76, -95.37], austin = [30.27, -97.74];
  assert.ok(Math.abs(distanceKm(houston, austin) - 235) < 5);
  assert.ok(distanceKm([0, 179.5], [0, -179.5]) < 112); // across the antimeridian
  assert.deepEqual(nearest([{ id: 1, loc: austin }, { id: 2, loc: houston }, { id: 3 }], houston, 300).map((n) => n.item.id), [2, 1]);
  assert.equal(formatDistance(160.9, true), "100 mi");
  assert.ok(usesMiles("en-US") && !usesMiles("de-DE") && !usesMiles("en"));
});

test("calendar entries are all-day, escaped and folded", () => {
  const e = { code: "X", name: `Long, name; ${"é".repeat(60)}`, start: "2026-12-31", end: "2027-01-01", venue: "Gym", city: "Austin" };
  const ics = icsFile(e, 2026, "https://x.test/#event=X", new Date("2026-12-25T01:02:03.456Z"));
  assert.match(ics, /DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270102\r\n/);
  assert.match(ics, /DTSTAMP:20261225T010203Z/);
  assert.match(ics, /SUMMARY:Long\\, name\\; /);
  for (const line of ics.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75, line);
  assert.ok(ics.replaceAll("\r\n ", "").includes("é".repeat(60)));
  assert.equal(new URL(googleCalendarUrl(e, "u")).searchParams.get("dates"), "20261231/20270102");
});

test("regions", () => {
  assert.equal(regionName("USTXHO"), "Texas (Houston)");
  assert.equal(regionName("USMN"), "Minnesota");
  assert.equal(regionName("CAON"), "Ontario");
  assert.equal(regionName("RO"), "Romania");
  assert.equal(regionName("ZZZZ9"), "Region ZZZZ9");
  const r = indexRegions({ teams: [{ region: "RO" }, { region: null }], events: [{ region: "RO" }, { region: "FPE" }] });
  assert.deepEqual([...r.keys()], ["RO"]);
  assert.equal(r.get("RO").events.length, 1);
  const adv = regionAdvancement([
    { category: "Qualifier", slots: 3, advanced: [1, 2] },
    { category: "Qualifier", advanced: [2, 3] },
    { category: "Championship", slots: 5, advanced: [1] },
  ]);
  assert.deepEqual([adv.spots, adv.eventsWithSpots, adv.advanced, adv.championships.length], [3, 1, 3, 1]);
});

test("last season's ratings come with their rank's share, and don't linger a second year", () => {
  const teams = [{ number: 1 }, { number: 2, last: { epa: {} } }];
  addLastSeason(teams, [
    { number: 1, epa: { tot: { v: 50, r: 1 } }, stats: { tot: { v: 40, r: 2 } } },
    { number: 3, epa: { tot: { v: 10, r: 2 } }, stats: { tot: { v: 60, r: 1 } } },
  ]);
  assert.deepEqual(teams, [{ number: 1, last: { epa: { v: 50, r: 1, of: 2 }, opr: { v: 40, r: 2, of: 2 } } }, { number: 2 }]);
});
