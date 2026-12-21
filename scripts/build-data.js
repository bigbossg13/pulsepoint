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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as scout from "../lib/ftcscout.js";
import * as official from "../lib/ftcevents.js";
import { fetchEpa } from "../lib/epa.js";
import { Geocoder, placeKey, spread } from "../lib/geocode.js";
import { applyCorrections } from "../lib/corrections.js";
import { activeTeams, attendanceFromEvents, mergeEvents, mergeTeams, teamCutoff } from "../lib/merge.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Bump when the dataset gains fields, so finished seasons are rebuilt once to
// get them. 2: EPA and advancement. 3: FTC Events' "Non-Advancement" and
// "Off-Season" types categorized as scrimmages and off-season events.
const DATA_VERSION = 3;

// FTC seasons are named by their starting year and kick off in September.
export function currentSeason(now = new Date()) {
  return now.getUTCMonth() >= 8 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
}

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
const log = (...m) => console.log(`[${season}]`, ...m);

async function attempt(label, fn) {
  try {
    return await fn();
  } catch (err) {
    console.warn(`[${season}] ${label} failed: ${err.message}`);
    return null;
  }
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

// The dataset the last run published, when the workflow downloaded it into the
// output folder. It fills in rosters and stats FTCScout fails to return.
const previous = readJson(join(args.out, `${season}.json`));

if (
  args["skip-if-final"] &&
  previous?.complete &&
  previous.version >= DATA_VERSION &&
  previous.events?.length &&
  previous.events.every((e) => e.status === "completed")
) {
  log("Season is over and already published with stats; keeping it as is.");
  process.exit(0);
}

let officialEvents = null;
let officialTeams = null;
if (official.hasCredentials()) {
  log("FTC Events API: fetching events…");
  officialEvents = await attempt("FTC Events events", () => official.fetchEvents(season));
  log("FTC Events API: fetching teams…");
  officialTeams = await attempt("FTC Events teams", () =>
    official.fetchTeams(season, { onProgress: (p, t) => log(`  teams page ${p}/${t}`) }),
  );
} else {
  console.warn("FTC_EVENTS_USERNAME / FTC_EVENTS_TOKEN not set; skipping the FTC Events API.");
}

log("FTCScout: fetching events…");
const scoutEvents = await attempt("FTCScout events", () =>
  scout.fetchEvents(season, { onProgress: (d, t) => (d % 500 === 0 || d === t) && log(`  ${d}/${t} rosters`) }),
);

// Rosters FTCScout didn't return this time come from the last published data.
const previousRosters = new Map((previous?.events ?? []).map((e) => [e.code, e.teams ?? []]));
const asScoutRoster = (numbers) => numbers.map((teamNumber) => ({ teamNumber }));
let carriedRosters = 0;
for (const e of scoutEvents ?? []) {
  if (!e.teams && previousRosters.get(e.code)?.length) {
    e.teams = asScoutRoster(previousRosters.get(e.code));
    carriedRosters++;
  }
}
const attendance = attendanceFromEvents(
  scoutEvents ?? [...previousRosters].map(([code, teams]) => ({ code, teams: asScoutRoster(teams) })),
);

// Only teams that played at an event can have stats, and the FTC Events API
// already covers the rest, so FTCScout is asked about those teams only.
const numbers = [...attendance.keys()].sort((a, b) => a - b);
log(`FTCScout: fetching ${numbers.length} teams…`);
const fetched = numbers.length
  ? await attempt("FTCScout teams", () =>
      scout.fetchTeams(season, numbers, {
        onProgress: (d, t) => (d % 1500 === 0 || d === t) && log(`  ${d}/${t} teams`),
      }),
    )
  : { teams: [], failed: [] };
const scoutTeams = fetched?.teams ?? null;
const failedTeams = new Set(fetched?.failed ?? numbers);

if (!officialEvents && !officialTeams && !scoutEvents) {
  console.error("Neither FTCScout nor the FTC Events API returned data; aborting.");
  process.exit(1);
}

const merged = mergeTeams({ scoutTeams: scoutTeams ?? [], officialTeams: officialTeams ?? [], attendance });
const events = mergeEvents({ scoutEvents: scoutEvents ?? [], officialEvents: officialEvents ?? [] });
const correctionsPath = join(root, "data", "corrections.json");
const corrections = existsSync(correctionsPath) ? JSON.parse(readFileSync(correctionsPath, "utf8")) : {};
const fixedEvents = applyCorrections(events, corrections.events, season, (e) => e.code);
if (fixedEvents.length) log(`Corrected listing typos for events ${fixedEvents.join(", ")}.`);
const fixedTeams = applyCorrections(merged, corrections.teams, season, (t) => String(t.number));
if (fixedTeams.length) log(`Corrected listing typos for teams ${fixedTeams.join(", ")}.`);

// Keep what the last run knew about teams FTCScout couldn't return this time.
const previousTeams = new Map((previous?.teams ?? []).map((t) => [t.number, t]));
let carriedTeams = 0;
for (const team of merged) {
  const prev = failedTeams.has(team.number) && previousTeams.get(team.number);
  if (!prev) continue;
  for (const key of ["name", "school", "city", "state", "country", "rookieYear", "website", "stats"]) {
    if (team[key] == null && prev[key] != null) team[key] = prev[key];
  }
  carriedTeams++;
}
// Teams FTCScout didn't return and the last run had no stats for either. A
// season with any of these is rebuilt even when it's over.
const missingTeams = [...failedTeams].filter((n) => !previousTeams.get(n)?.stats).length;
if (!scoutEvents) {
  for (const ev of events) if (!ev.teams.length && previousRosters.get(ev.code)?.length) ev.teams = previousRosters.get(ev.code);
}
if (carriedRosters || carriedTeams || !scoutEvents) {
  log(`Kept last run's data for ${scoutEvents ? carriedRosters : "all"} event rosters and ${carriedTeams} teams FTCScout didn't return.`);
}
if (failedTeams.size) log(`FTCScout couldn't return ${failedTeams.size} of ${numbers.length} teams.`);

// EPA ratings and advancement, from the FTCScout mirror that computes them.
let epaComplete = false;
if (!args["no-epa"] && events.length) {
  const codes = events.map((e) => e.code);
  log(`EPA: fetching ${codes.length} events…`);
  const epa = await attempt("EPA", () =>
    fetchEpa(season, codes, { onProgress: (d, t) => (d % 500 === 0 || d === t) && log(`  ${d}/${t} events`) }),
  );
  const previousEvents = new Map((previous?.events ?? []).map((e) => [e.code, e]));
  const failedCodes = new Set(epa ? epa.failed : codes);
  for (const ev of events) {
    const got = epa?.events.get(ev.code);
    const prev = failedCodes.has(ev.code) ? previousEvents.get(ev.code) : null;
    const src = got ?? prev ?? {};
    if (src.advancesToLabel) ev.advancesTo = src.advancesToLabel; // re-resolved below
    else if (src.advancesTo) ev.advancesTo = src.advancesTo;
    if (src.slots) ev.slots = src.slots;
    if (src.advanced?.length) ev.advanced = src.advanced;
  }
  for (const team of merged) {
    team.epa = epa?.teams.get(team.number) ?? (failedCodes.size ? previousTeams.get(team.number)?.epa : null) ?? null;
  }
  // Championships send teams to "FIRST Championship & Premier Events", a label
  // rather than an event code. Keep it for display and point at the FIRST
  // Championship itself (its main event, not a division).
  const codesSet = new Set(codes);
  const worlds = events
    .filter((e) => e.category === "World Championship")
    .sort((a, b) => a.code.length - b.code.length)[0]?.code;
  for (const ev of events) {
    if (!ev.advancesTo || codesSet.has(ev.advancesTo)) continue;
    ev.advancesToLabel = ev.advancesTo;
    if (/first championship/i.test(ev.advancesTo) && worlds) ev.advancesTo = worlds;
    else delete ev.advancesTo;
  }
  epaComplete = Boolean(epa) && failedCodes.size === 0;
  log(`EPA: ${merged.filter((t) => t.epa).length} teams rated, ${events.filter((e) => e.advanced).length} events with advancement` +
    (failedCodes.size ? `; kept last run's data for ${failedCodes.size} events it couldn't return` : ""));
}

// Last season's teams (if that season was built first) tell us which
// registrations are likely active early in this season, and stand in for
// teams in regions that haven't started playing yet.
const lastSeasonPath = join(args.out, `${season - 1}.json`);
const lastSeasonData = existsSync(lastSeasonPath) ? JSON.parse(readFileSync(lastSeasonPath, "utf8")) : null;
const lastSeason = lastSeasonData?.teams ?? null;
const cutoff = teamCutoff(lastSeasonData?.events, events);
log(cutoff ? `Teams that haven't played are shown until ${cutoff}.` : "No regional championships to set a cutoff by yet; keeping teams that haven't played.");
const teams = activeTeams(merged, { events, season, lastSeason, cutoff });
const fromLastSeason = teams.filter((t) => t.lastSeasonOnly).length;
const droppedTeams = merged.length - (teams.length - fromLastSeason);
if (droppedTeams) log(`Dropped ${droppedTeams} registered teams that look inactive this season.`);
if (fromLastSeason) log(`Carried ${fromLastSeason} of last season's teams into regions that haven't started playing yet.`);

const geocoder = new Geocoder({ cachePath: join(root, "data", "geocache.json"), limit: geocodeLimit });
log(`Geocoding ${teams.length} teams and ${events.length} events (cache: ${Object.keys(geocoder.cache).length})…`);

const perPlace = new Map();
for (const team of teams) {
  const key = placeKey(team);
  const index = perPlace.get(key) ?? 0;
  perPlace.set(key, index + 1);
  const coords = await geocoder.place(team);
  team.loc = spread(coords, index) ?? null;
}
for (const ev of events) {
  if (ev.remote) {
    ev.loc = null;
    continue;
  }
  const address = [ev.address, ev.city, ev.state, ev.country].filter(Boolean).join(", ");
  ev.loc = (await geocoder.address(ev.address ? address : null, ev)) ?? null;
}
geocoder.save();
log(`Geocoder made ${geocoder.lookups} new lookups.`);

const dataset = {
  season,
  generatedAt: new Date().toISOString(),
  sources: { ftcscout: Boolean(scoutEvents), ftcEvents: Boolean(officialEvents || officialTeams) },
  teams,
  events,
  version: DATA_VERSION,
  // Every team that played has the data FTCScout (and the EPA API) has for it.
  complete: missingTeams === 0 && Boolean(scoutEvents) && (epaComplete || args["no-epa"]),
};

mkdirSync(args.out, { recursive: true });
const manifestPath = join(args.out, "seasons.json");
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : { seasons: [] };

// A season that hasn't started yet has nothing to show; leave it out of the
// season picker rather than defaulting visitors to an empty map.
if (!teams.length && !events.length) {
  log("No teams or events yet; not publishing this season.");
  manifest.seasons = manifest.seasons.filter((s) => s !== season);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  process.exit(0);
}

writeFileSync(join(args.out, `${season}.json`), JSON.stringify(dataset));
manifest.seasons = [...new Set([...manifest.seasons, season])].sort((a, b) => b - a);
manifest.updated = { ...manifest.updated, [season]: dataset.generatedAt };
manifest.withStats = { ...manifest.withStats, [season]: teams.filter((t) => t.stats?.tot).length };
manifest.withEpa = { ...manifest.withEpa, [season]: teams.filter((t) => t.epa?.tot).length };
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

const mapped = teams.filter((t) => t.loc).length;
log(`Wrote ${teams.length} teams (${mapped} mapped) and ${events.length} events.`);
