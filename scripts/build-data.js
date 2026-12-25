#!/usr/bin/env node
// Builds public/data/<season>.json by pulling from FTCScout and the FTC Events
// API, merging the two, and geocoding every team and event.
//
//   npm run build-data                    # current season
//   npm run build-data -- --season 2025   # a specific season
//   npm run build-data -- --geocode-limit 500
//   npm run build-data -- --season 2025 --skip-if-final
//
// FTC Events credentials (optional but recommended):
//   FTC_EVENTS_USERNAME=... FTC_EVENTS_TOKEN=...
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as scout from "../lib/ftcscout.js";
import * as official from "../lib/ftcevents.js";
import { applyCorrections } from "../lib/corrections.js";
import { fetchEpa } from "../lib/epa.js";
import { Geocoder, placeKey, spread } from "../lib/geocode.js";
import { activeTeams, addLastSeason, attendanceFromEvents, mergeEvents, mergeTeams, resolveAdvancement, teamCutoff } from "../lib/merge.js";
import { currentSeason } from "../lib/season.js";

const root = fileURLToPath(new URL("../", import.meta.url));

// Bump when the dataset gains fields, so finished seasons are rebuilt once to
// get them. 2: EPA and advancement. 3: FTC Events' "Non-Advancement" and
// "Off-Season" types categorized as scrimmages and off-season events.
const DATA_VERSION = 3;

const { values: args } = parseArgs({
  options: {
    season: { type: "string" },
    "geocode-limit": { type: "string" },
    // Don't rebuild a season that is over and already published with stats.
    "skip-if-final": { type: "boolean", default: false },
    // Leave out EPA and advancement (from ftcscout.mmathijs.nl).
    "no-epa": { type: "boolean", default: false },
    out: { type: "string", default: join(root, "public", "data") },
  },
});

const season = Number(args.season ?? currentSeason());
const geocodeLimit = Number(args["geocode-limit"] ?? process.env.GEOCODE_LIMIT ?? Infinity);

// ---------------------------------------------------------------------------
// Helpers

const log = (...m) => console.log(`[${season}]`, ...m);

// An onProgress callback that logs every `every` items, and the last.
const progress = (every, what) => (done, total) => (done % every === 0 || done === total) && log(`  ${done}/${total} ${what}`);

// Runs a fetch that the build can do without; null when it fails.
async function attempt(label, fn) {
  try {
    return await fn();
  } catch (err) {
    console.warn(`[${season}] ${label} failed: ${err.message}`);
    return null;
  }
}

// A file that may not exist yet; null when it doesn't. One that exists but
// can't be parsed is an error, unless `lenient`.
function readJson(path, { lenient = false } = {}) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    if (lenient || err.code === "ENOENT") return null;
    throw err;
  }
}

const isFinal = (data) =>
  data?.complete && data.version >= DATA_VERSION && data.events?.length && data.events.every((e) => e.status === "completed");

// What the last run published, indexed. It fills in what an API fails to
// return this time.
function indexPrevious(data) {
  const events = new Map((data?.events ?? []).map((e) => [e.code, e]));
  return {
    events,
    teams: new Map((data?.teams ?? []).map((t) => [t.number, t])),
    roster: (code) => events.get(code)?.teams ?? [],
  };
}

const asScoutRoster = (numbers) => numbers.map((teamNumber) => ({ teamNumber }));

// ---------------------------------------------------------------------------
// Build steps

async function fetchOfficial() {
  if (!official.hasCredentials()) {
    console.warn("FTC_EVENTS_USERNAME / FTC_EVENTS_TOKEN not set; skipping the FTC Events API.");
    return { events: null, teams: null };
  }
  log("FTC Events API: fetching events…");
  const events = await attempt("FTC Events events", () => official.fetchEvents(season));
  log("FTC Events API: fetching teams…");
  const teams = await attempt("FTC Events teams", () => official.fetchTeams(season, { onProgress: progress(1, "team pages") }));
  return { events, teams };
}

// FTCScout's events and the teams that played at them. `failed` lists the
// teams it couldn't return.
async function fetchScout(previous) {
  log("FTCScout: fetching events…");
  const events = await attempt("FTCScout events", () => scout.fetchEvents(season, { onProgress: progress(500, "rosters") }));

  // Rosters it didn't return this time come from the last published data.
  let carriedRosters = 0;
  for (const e of events ?? []) {
    if (e.teams || !previous.roster(e.code).length) continue;
    e.teams = asScoutRoster(previous.roster(e.code));
    carriedRosters++;
  }
  const attendance = attendanceFromEvents(
    events ?? [...previous.events.values()].map((e) => ({ code: e.code, teams: asScoutRoster(e.teams ?? []) })),
  );

  // Only teams that played at an event can have stats, and the FTC Events API
  // already covers the rest, so FTCScout is asked about those teams only.
  const numbers = [...attendance.keys()].sort((a, b) => a - b);
  log(`FTCScout: fetching ${numbers.length} teams…`);
  const fetched = numbers.length
    ? await attempt("FTCScout teams", () => scout.fetchTeams(season, numbers, { onProgress: progress(1500, "teams") }))
    : { teams: [], failed: [] };
  const failed = new Set(fetched?.failed ?? numbers);
  if (failed.size) log(`FTCScout couldn't return ${failed.size} of ${numbers.length} teams.`);
  return { events, teams: fetched?.teams ?? [], failed, attendance, carriedRosters };
}

// Fixes known typos in the listings (data/corrections.json).
function correctListings(teams, events) {
  const corrections = readJson(join(root, "data", "corrections.json")) ?? {};
  const fixedEvents = applyCorrections(events, corrections.events, season, (e) => e.code);
  if (fixedEvents.length) log(`Corrected listing typos for events ${fixedEvents.join(", ")}.`);
  const fixedTeams = applyCorrections(teams, corrections.teams, season, (t) => String(t.number));
  if (fixedTeams.length) log(`Corrected listing typos for teams ${fixedTeams.join(", ")}.`);
}

// Keeps what the last run knew about teams and rosters FTCScout couldn't
// return this time.
function carryForward(teams, events, fromScout, previous) {
  let carriedTeams = 0;
  for (const team of teams) {
    const prev = fromScout.failed.has(team.number) && previous.teams.get(team.number);
    if (!prev) continue;
    for (const key of ["name", "school", "city", "state", "country", "rookieYear", "website", "stats"]) {
      if (team[key] == null && prev[key] != null) team[key] = prev[key];
    }
    carriedTeams++;
  }
  if (!fromScout.events) {
    for (const ev of events) if (!ev.teams.length) ev.teams = previous.roster(ev.code);
  }
  if (fromScout.carriedRosters || carriedTeams || !fromScout.events) {
    const rosters = fromScout.events ? fromScout.carriedRosters : "all";
    log(`Kept last run's data for ${rosters} event rosters and ${carriedTeams} teams FTCScout didn't return.`);
  }
}

// EPA ratings and advancement, from the FTCScout mirror that computes them.
// Returns whether it had data for every event.
async function addEpa(teams, events, previous) {
  const codes = events.map((e) => e.code);
  log(`EPA: fetching ${codes.length} events…`);
  const epa = await attempt("EPA", () => fetchEpa(season, codes, { onProgress: progress(500, "events") }));
  const failed = new Set(epa ? epa.failed : codes);
  for (const ev of events) {
    const src = epa?.events.get(ev.code) ?? (failed.has(ev.code) ? previous.events.get(ev.code) : null) ?? {};
    // A label the last run already resolved goes back in to be resolved again.
    const advancesTo = src.advancesToLabel || src.advancesTo;
    if (advancesTo) ev.advancesTo = advancesTo;
    if (src.slots) ev.slots = src.slots;
    if (src.advanced?.length) ev.advanced = src.advanced;
  }
  for (const team of teams) {
    team.epa = epa?.teams.get(team.number) ?? (failed.size ? previous.teams.get(team.number)?.epa : null) ?? null;
  }
  resolveAdvancement(events);
  log(
    `EPA: ${teams.filter((t) => t.epa).length} teams rated, ${events.filter((e) => e.advanced).length} events with advancement` +
      (failed.size ? `; kept last run's data for ${failed.size} events it couldn't return` : ""),
  );
  return failed.size === 0;
}

// Last season's teams (if that season was built first) tell us which
// registrations are likely active early in this season, and stand in for
// teams in regions that haven't started playing yet. Their ratings are kept to
// show how a team compares with a year ago.
function pickTeams(teams, events) {
  const last = readJson(join(args.out, `${season - 1}.json`));
  const cutoff = teamCutoff(last?.events, events);
  log(
    cutoff
      ? `Teams that haven't played are shown until ${cutoff}.`
      : "No regional championships to set a cutoff by yet; keeping teams that haven't played.",
  );
  const shown = activeTeams(teams, { events, season, lastSeason: last?.teams ?? null, cutoff });
  const carried = shown.filter((t) => t.lastSeasonOnly).length;
  const dropped = teams.length - (shown.length - carried);
  if (dropped) log(`Dropped ${dropped} registered teams that look inactive this season.`);
  if (carried) log(`Carried ${carried} of last season's teams into regions that haven't started playing yet.`);
  addLastSeason(shown, last?.teams ?? []);
  return shown;
}

async function geocode(teams, events) {
  const geocoder = new Geocoder({ cachePath: join(root, "data", "geocache.json"), limit: geocodeLimit });
  log(`Geocoding ${teams.length} teams and ${events.length} events (cache: ${Object.keys(geocoder.cache).length})…`);
  const perPlace = new Map();
  for (const team of teams) {
    const key = placeKey(team);
    const index = perPlace.get(key) ?? 0;
    perPlace.set(key, index + 1);
    team.loc = spread(await geocoder.place(team), index) ?? null;
  }
  for (const ev of events) {
    const address = ev.address ? [ev.address, ev.city, ev.state, ev.country].filter(Boolean).join(", ") : null;
    ev.loc = ev.remote ? null : ((await geocoder.address(address, ev)) ?? null);
  }
  geocoder.save();
  log(`Geocoder made ${geocoder.lookups} new lookups.`);
}

// Writes the dataset and lists its season in seasons.json.
function publish(dataset) {
  const { teams, events } = dataset;
  mkdirSync(args.out, { recursive: true });
  const manifestPath = join(args.out, "seasons.json");
  const manifest = readJson(manifestPath) ?? { seasons: [] };
  const saveManifest = () => writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

  // A season that hasn't started yet has nothing to show; leave it out of the
  // season picker rather than defaulting visitors to an empty map.
  if (!teams.length && !events.length) {
    log("No teams or events yet; not publishing this season.");
    manifest.seasons = manifest.seasons.filter((s) => s !== season);
    saveManifest();
    return;
  }

  writeFileSync(join(args.out, `${season}.json`), JSON.stringify(dataset));
  manifest.seasons = [...new Set([...manifest.seasons, season])].sort((a, b) => b - a);
  manifest.updated = { ...manifest.updated, [season]: dataset.generatedAt };
  manifest.withStats = { ...manifest.withStats, [season]: teams.filter((t) => t.stats?.tot).length };
  manifest.withEpa = { ...manifest.withEpa, [season]: teams.filter((t) => t.epa?.tot).length };
  saveManifest();
  log(`Wrote ${teams.length} teams (${teams.filter((t) => t.loc).length} mapped) and ${events.length} events.`);
}

// ---------------------------------------------------------------------------

async function main() {
  const previousData = readJson(join(args.out, `${season}.json`), { lenient: true });
  if (args["skip-if-final"] && isFinal(previousData)) {
    log("Season is over and already published with stats; keeping it as is.");
    return;
  }
  const previous = indexPrevious(previousData);

  const fromOfficial = await fetchOfficial();
  const fromScout = await fetchScout(previous);
  if (!fromOfficial.events && !fromOfficial.teams && !fromScout.events) {
    throw new Error("Neither FTCScout nor the FTC Events API returned data; aborting.");
  }

  const registered = mergeTeams({
    scoutTeams: fromScout.teams,
    officialTeams: fromOfficial.teams ?? [],
    attendance: fromScout.attendance,
  });
  const events = mergeEvents({ scoutEvents: fromScout.events ?? [], officialEvents: fromOfficial.events ?? [] });
  correctListings(registered, events);
  carryForward(registered, events, fromScout, previous);
  const epaComplete = !args["no-epa"] && events.length > 0 && (await addEpa(registered, events, previous));
  const teams = pickTeams(registered, events);
  await geocode(teams, events);

  // Teams FTCScout didn't return and the last run had no stats for either. A
  // season with any of these is rebuilt even when it's over.
  const missingStats = [...fromScout.failed].some((n) => !previous.teams.get(n)?.stats);
  publish({
    season,
    generatedAt: new Date().toISOString(),
    sources: { ftcscout: Boolean(fromScout.events), ftcEvents: Boolean(fromOfficial.events || fromOfficial.teams) },
    teams,
    events,
    version: DATA_VERSION,
    // Every team that played has the data FTCScout (and the EPA API) has for it.
    complete: !missingStats && Boolean(fromScout.events) && (epaComplete || args["no-epa"]),
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
