import assert from "node:assert/strict";
import { test } from "node:test";
import { activeTeams, attendanceFromEvents, eventCategory, eventStatus, mergeEvents, mergeTeams } from "../lib/merge.js";
import { Geocoder, spread } from "../lib/geocode.js";

const scoutEvents = [
  {
    season: 2025, code: "USCAQ1", name: "SoCal Qualifier", type: "Qualifier",
    address: "123 Main St", location: { venue: "High School", city: "Irvine", state: "CA", country: "USA" },
    start: "2025-11-08", end: "2025-11-08", started: true, ongoing: false, finished: true,
    remote: false, hybrid: false, liveStreamURL: null, teams: [{ teamNumber: 13 }, { teamNumber: 42 }],
  },
  {
    season: 2025, code: "FTCCMP1", name: "World Championship", type: "FIRSTChampionship",
    address: null, location: { venue: "GRB", city: "Houston", state: "TX", country: "USA" },
    start: "2026-04-29", end: "2026-05-02", started: false, ongoing: false, finished: false, teams: [{ teamNumber: 13 }],
  },
];

const officialTeams = [
  { teamNumber: 13, nameShort: "Thirteen", nameFull: "Thirteen Robotics Club", schoolName: "Some HS",
    city: "Irvine", stateProv: "CA", country: "USA", rookieYear: 2015, robotName: "Lucky", homeRegion: "USCASO" },
];
const scoutTeams = [
  { number: 13, name: "13 (scout)", location: { city: "Irvine", state: "CA", country: "USA" }, rookieYear: 2015,
    quickStats: { tot: { value: 123.456, rank: 2 }, auto: { value: 40, rank: 5 }, dc: { value: 60, rank: 3 }, eg: { value: 23.4, rank: 9 }, count: 3 } },
  { number: 42, name: "Answer", location: { city: "Irvine", state: "CA", country: "USA" }, rookieYear: 2025, quickStats: null },
];

test("event categories normalise both APIs' type labels", () => {
  assert.equal(eventCategory("LeagueMeet"), "League Meet");
  assert.equal(eventCategory("League Meet"), "League Meet");
  assert.equal(eventCategory("FIRSTChampionship"), "World Championship");
  assert.equal(eventCategory("Championship"), "Championship");
  assert.equal(eventCategory("SuperQualifier"), "Premier");
  assert.equal(eventCategory("OffSeason"), "Off-Season");
  // FTC Events' labels for the same types.
  assert.equal(eventCategory("Off-Season"), "Off-Season");
  assert.equal(eventCategory("Non-Advancement"), "Scrimmage");
  assert.equal(eventCategory("Scrimmage"), "Scrimmage");
  assert.equal(eventCategory("Kickoff"), "Other");
  assert.equal(eventCategory("Demo / Exhibition"), "Other");
  assert.equal(eventCategory("Volunteer Signup"), "Other");
});

test("event status prefers FTCScout progress, falls back to dates", () => {
  assert.equal(eventStatus({ finished: true }), "completed");
  assert.equal(eventStatus({ ongoing: true }), "ongoing");
  assert.equal(eventStatus({ start: "2025-01-01", end: "2025-01-02" }, "2025-06-01"), "completed");
  assert.equal(eventStatus({ start: "2025-06-01", end: "2025-06-02" }, "2025-06-01"), "ongoing");
  assert.equal(eventStatus({ start: "2025-07-01" }, "2025-06-01"), "upcoming");
});

test("teams prefer FTC Events registration data and take stats from FTCScout", () => {
  const teams = mergeTeams({ scoutTeams, officialTeams, attendance: attendanceFromEvents(scoutEvents) });
  assert.equal(teams.length, 2);
  const [t13, t42] = teams;
  assert.equal(t13.name, "Thirteen");
  assert.equal(t13.robotName, "Lucky");
  assert.deepEqual(t13.stats.tot, { v: 123.46, r: 2 });
  assert.deepEqual(t13.events, ["FTCCMP1", "USCAQ1"]);
  assert.equal(t42.name, "Answer");
  assert.equal(t42.city, "Irvine");
  assert.equal(t42.stats, undefined);
});

test("events merge by code, keeping official venue data and FTCScout rosters", () => {
  const events = mergeEvents({
    scoutEvents,
    officialEvents: [{ code: "USCAQ1", name: "SoCal Qualifier #1", typeName: "Qualifier", venue: "Official HS",
      address: "123 Main Street", city: "Irvine", stateprov: "CA", country: "USA", dateStart: "2025-11-08T00:00:00", dateEnd: "2025-11-08T00:00:00",
      liveStreamUrl: "https://twitch.tv/x", remote: false }],
    today: "2026-01-01",
  });
  const q = events.find((e) => e.code === "USCAQ1");
  assert.equal(q.name, "SoCal Qualifier #1");
  assert.equal(q.venue, "Official HS");
  assert.equal(q.start, "2025-11-08");
  assert.equal(q.status, "completed");
  assert.deepEqual(q.teams, [13, 42]);
  const w = events.find((e) => e.code === "FTCCMP1");
  assert.equal(w.category, "World Championship");
  assert.equal(w.status, "upcoming");
});

test("geocoder caches results and falls back from city to country", async () => {
  const calls = [];
  const geo = new Geocoder({
    fetcher: async (p) => {
      calls.push(p);
      return p.city === "Nowhere" ? null : [1, 2];
    },
  });
  assert.deepEqual(await geo.place({ city: "Irvine", state: "CA", country: "USA" }), [1, 2]);
  assert.deepEqual(await geo.place({ city: "Irvine", state: "CA", country: "USA" }), [1, 2]);
  assert.equal(calls.length, 1);
  assert.deepEqual(await geo.place({ city: "Nowhere", country: "USA" }), [1, 2]);
  assert.deepEqual(calls.at(-1), { country: "USA" });
});

test("spread keeps the first team in place and nudges the rest", () => {
  assert.deepEqual(spread([10, 20], 0), [10, 20]);
  const moved = spread([10, 20], 3);
  assert.notDeepEqual(moved, [10, 20]);
  assert.ok(Math.abs(moved[0] - 10) < 0.05 && Math.abs(moved[1] - 20) < 0.05);
});

test("Chinese Taipei is geocoded as Taiwan, restricted to Taiwan", async () => {
  const calls = [];
  const geo = new Geocoder({ fetcher: async (p) => (calls.push(p), [25.03, 121.56]) });
  await geo.place({ city: "Taipei", country: "Chinese Taipei" });
  assert.deepEqual(calls.at(-1), { city: "Taipei", country: "Taiwan", countrycodes: "tw" });
  assert.ok("place|taipei||taiwan" in geo.cache);
  await geo.address("1 Main Rd, Taipei, Chinese Taipei", { city: "Taipei", country: "Chinese Taipei" });
  assert.deepEqual(calls.at(-1), { q: "1 Main Rd, Taipei, Taiwan", countrycodes: "tw" });
});

test("activeTeams keeps returning teams and rookies early, only competitors late", () => {
  const teams = [
    { number: 1, events: ["A"] },              // on a roster
    { number: 2, rookieYear: 2026 },           // rookie
    { number: 3, rookieYear: 2015 },           // competed last season
    { number: 4, rookieYear: 2010 },           // long inactive
  ];
  const early = [{ status: "completed" }, { status: "upcoming" }, { status: "upcoming" }];
  const late = [{ status: "completed" }, { status: "completed" }, { status: "upcoming" }];
  const last = [{ number: 3 }];
  const nums = (ts) => ts.map((t) => t.number);
  assert.deepEqual(nums(activeTeams(teams, { events: early, season: 2026, lastSeason: last })), [1, 2, 3]);
  assert.deepEqual(nums(activeTeams(teams, { events: late, season: 2026, lastSeason: last })), [1]);
  assert.deepEqual(nums(activeTeams(teams, { events: early, season: 2026 })), [1, 2, 3, 4]);
  assert.deepEqual(nums(activeTeams([{ number: 5 }], { events: late, season: 2026 })), [5]);
});

test("activeTeams judges each region on its own events and carries last season's teams into regions yet to start", () => {
  // The US is well into its season; South Africa has only held a kickoff.
  const events = [
    { region: "USCA", status: "completed" },
    { region: "USCA", status: "completed" },
    { region: "USCA", status: "upcoming" },
    { region: "ZA", status: "completed" },
    { region: "ZA", status: "upcoming" },
    { region: "ZA", status: "upcoming" },
  ];
  const teams = [
    { number: 1, region: "USCA", events: ["A"] }, // played
    { number: 2, region: "USCA", rookieYear: 2015 }, // returning, but its region is late and it hasn't played
    { number: 3, region: "ZA", rookieYear: 2018 }, // registered again, region not started
  ];
  const lastSeason = [
    { number: 2, region: "USCA" },
    { number: 3, region: "ZA", stats: { tot: { v: 10 } } },
    { number: 4, region: "ZA", name: "Not registered yet", stats: { tot: { v: 20 } }, epa: { tot: { v: 30 } }, events: ["ZAQ"], loc: [0, 0] },
    { number: 5, region: "USCA", name: "Gone quiet" }, // region is late: not carried
    { number: 6, region: "USTX", country: "USA" }, // region retired, its country plays on: not carried
    { number: 7, region: "NG", country: "Nigeria" }, // no events scheduled in Nigeria yet: carried
  ];
  const events2 = events.map((e) => ({ ...e, country: e.region === "ZA" ? "South Africa" : "USA" }));
  const out = activeTeams(teams, { events: events2, season: 2026, lastSeason });
  assert.deepEqual(out.map((t) => t.number), [1, 3, 4, 7]);
  // Carried teams have none of last season's results, and say where they came from.
  assert.deepEqual(out[2], { number: 4, region: "ZA", name: "Not registered yet", events: [], lastSeasonOnly: true });
  assert.equal(out[1].lastSeasonOnly, undefined);

  // Once South Africa is under way, only its teams that have played stay.
  const later = events2.map((e) => (e.region === "ZA" ? { ...e, status: "completed" } : e));
  const zaPlayed = [...teams.slice(0, 2), { number: 3, region: "ZA", events: ["ZAQ"] }];
  assert.deepEqual(activeTeams(zaPlayed, { events: later, season: 2026, lastSeason }).map((t) => t.number), [1, 3, 7]);
});
