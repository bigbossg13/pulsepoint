// Combines FTCScout and FTC Events API data into the compact dataset the map
// consumes. The official FTC Events API is treated as authoritative for
// registration/venue details; FTCScout contributes performance stats, event
// progress and attendance.

const TYPE_CATEGORIES = [
  [/first ?championship|world/i, "World Championship"],
  [/premier|super ?qual/i, "Premier"],
  [/league ?tournament/i, "League Tournament"],
  [/league ?meet/i, "League Meet"],
  [/championship/i, "Championship"],
  [/qualifier/i, "Qualifier"],
  // FTC Events calls scrimmages "Non-Advancement"; FTCScout calls them "Scrimmage".
  [/scrimmage|non-?advancement/i, "Scrimmage"],
  [/off[ -]?season/i, "Off-Season"],
];

export function eventCategory(type) {
  const label = String(type ?? "").replace(/([a-z])([A-Z])/g, "$1 $2");
  for (const [re, category] of TYPE_CATEGORIES) if (re.test(label)) return category;
  return "Other";
}

const blank = (v) => v === undefined || v === null || v === "";
const pick = (...values) => values.find((v) => !blank(v)) ?? null;
const day = (d) => (d ? String(d).slice(0, 10) : null);

export function eventStatus({ started, ongoing, finished, start, end }, today = new Date().toISOString().slice(0, 10)) {
  if (finished) return "completed";
  if (ongoing) return "ongoing";
  if (started === false && start && start > today) return "upcoming";
  if (end && end < today) return "completed";
  if (start && start <= today) return "ongoing";
  return "upcoming";
}

function stat(s) {
  return s ? { v: round(s.value), r: s.rank } : null;
}
const round = (n) => (typeof n === "number" ? Math.round(n * 100) / 100 : null);

export function mergeTeams({ scoutTeams = [], officialTeams = [], attendance = new Map() }) {
  const byNumber = new Map();
  const get = (n) => {
    if (!byNumber.has(n)) byNumber.set(n, { number: n });
    return byNumber.get(n);
  };

  for (const t of officialTeams) {
    const team = get(t.teamNumber);
    Object.assign(team, {
      name: pick(t.nameShort, t.nameFull),
      school: pick(t.schoolName, t.nameFull !== t.nameShort ? t.nameFull : null),
      city: t.city || null,
      state: t.stateProv || null,
      country: t.country || null,
      rookieYear: t.rookieYear ?? null,
      website: t.website || null,
      robotName: t.robotName || null,
      region: t.homeRegion || null,
    });
  }

  for (const t of scoutTeams) {
    const team = get(t.number);
    team.name = pick(team.name, t.name);
    team.school = pick(team.school, t.schoolName);
    team.city = pick(team.city, t.location?.city, t.city);
    team.state = pick(team.state, t.location?.state, t.state);
    team.country = pick(team.country, t.location?.country, t.country);
    team.rookieYear = pick(team.rookieYear, t.rookieYear);
    team.website = pick(team.website, t.website);
    const q = t.quickStats;
    if (q) {
      team.stats = { tot: stat(q.tot), auto: stat(q.auto), dc: stat(q.dc), eg: stat(q.eg), count: q.count ?? null };
    }
  }

  for (const [n, codes] of attendance) get(n).events = [...codes].sort();

  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

export function mergeEvents({ scoutEvents = [], officialEvents = [], today }) {
  const byCode = new Map();
  const get = (code) => {
    const key = String(code).toUpperCase();
    if (!byCode.has(key)) byCode.set(key, { code });
    return byCode.get(key);
  };

  for (const e of officialEvents) {
    const ev = get(e.code);
    Object.assign(ev, {
      code: e.code,
      name: e.name,
      type: e.typeName || e.type || null,
      venue: e.venue || null,
      address: e.address || null,
      city: e.city || null,
      state: e.stateprov || null,
      country: e.country || null,
      start: day(e.dateStart),
      end: day(e.dateEnd),
      timezone: e.timezone || null,
      region: e.regionCode || null,
      league: e.leagueCode || null,
      division: e.divisionCode || null,
      website: e.website || null,
      liveStream: e.liveStreamUrl || null,
      remote: Boolean(e.remote),
      hybrid: Boolean(e.hybrid),
    });
  }

  for (const e of scoutEvents) {
    const ev = get(e.code);
    ev.code = pick(ev.code, e.code);
    ev.name = pick(ev.name, e.name);
    ev.type = pick(ev.type, e.type);
    ev.venue = pick(ev.venue, e.location?.venue);
    ev.address = pick(ev.address, e.address);
    ev.city = pick(ev.city, e.location?.city, e.city);
    ev.state = pick(ev.state, e.location?.state, e.state);
    ev.country = pick(ev.country, e.location?.country, e.country);
    ev.start = pick(ev.start, day(e.start));
    ev.end = pick(ev.end, day(e.end));
    ev.timezone = pick(ev.timezone, e.timezone);
    ev.region = pick(ev.region, e.regionCode);
    ev.league = pick(ev.league, e.leagueCode);
    ev.division = pick(ev.division, e.divisionCode);
    ev.website = pick(ev.website, e.website);
    ev.liveStream = pick(ev.liveStream, e.liveStreamURL);
    ev.remote = Boolean(ev.remote || e.remote);
    ev.hybrid = Boolean(ev.hybrid || e.hybrid);
    ev.teams = (e.teams ?? []).map((t) => t.teamNumber).sort((a, b) => a - b);
    ev.progress = { started: e.started, ongoing: e.ongoing, finished: e.finished };
  }

  return [...byCode.values()]
    .map(({ progress, ...ev }) => ({
      ...ev,
      category: eventCategory(ev.type),
      status: eventStatus({ ...progress, start: ev.start, end: ev.end }, today),
      teams: ev.teams ?? [],
    }))
    .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? "") || a.code.localeCompare(b.code));
}

// Championships send teams to "FIRST Championship & Premier Events", a label
// rather than an event code. Keeps it for display (`advancesToLabel`) and
// points `advancesTo` at the FIRST Championship itself (its main event, not a
// division), or drops it when there's no event to point at.
export function resolveAdvancement(events) {
  const codes = new Set(events.map((e) => e.code));
  const worlds = events
    .filter((e) => e.category === "World Championship")
    .sort((a, b) => a.code.length - b.code.length)[0]?.code;
  for (const ev of events) {
    if (!ev.advancesTo || codes.has(ev.advancesTo)) continue;
    ev.advancesToLabel = ev.advancesTo;
    if (/first championship/i.test(ev.advancesTo) && worlds) ev.advancesTo = worlds;
    else delete ev.advancesTo;
  }
}

// Adds each team's ratings from last season, as `last`: { epa, opr }, each
// { v, r, of } (value, world rank, teams ranked). Points can't be compared
// between games, so the site compares rank / of. Replaces any `last` a team
// carried over from last season's own data.
export function addLastSeason(teams, lastTeams) {
  const ranked = (of) => lastTeams.filter((t) => of(t)?.tot?.r).length;
  const ratings = [["epa", (t) => t.epa], ["opr", (t) => t.stats]].map(([key, of]) => ({ key, of, count: ranked(of) }));
  const byNumber = new Map(lastTeams.map((t) => [t.number, t]));
  for (const team of teams) {
    delete team.last;
    const prev = byNumber.get(team.number);
    if (!prev) continue;
    const last = {};
    for (const { key, of, count } of ratings) {
      const tot = of(prev)?.tot;
      if (tot?.r) last[key] = { v: tot.v, r: tot.r, of: count };
    }
    if (Object.keys(last).length) team.last = last;
  }
}

// teamNumber -> Set(eventCode), from FTCScout event rosters.
export function attendanceFromEvents(scoutEvents) {
  const map = new Map();
  for (const e of scoutEvents) {
    for (const { teamNumber } of e.teams ?? []) {
      if (!map.has(teamNumber)) map.set(teamNumber, new Set());
      map.get(teamNumber).add(e.code);
    }
  }
  return map;
}

// When a team that hasn't played stops being shown: when the season's last
// regional championships are over. Seasons follow the same calendar each
// year, so it's taken from last season: the end of its latest regional
// championship that finished before Worlds (usually the UK's; April 22 in
// 2026), a year on. Championships held after Worlds (Israel's ran in July
// 2026, Québec's and the UAE's in May) don't count. Without last season's
// events, this season's own schedule is used; if that has no championship
// before Worlds yet either, there's no cutoff (null) and no one is dropped.
export function teamCutoff(lastSeasonEvents = null, thisSeasonEvents = null) {
  const fromLast = lastRegionalChampionship(lastSeasonEvents);
  if (fromLast) return `${Number(fromLast.slice(0, 4)) + 1}${fromLast.slice(4)}`;
  return lastRegionalChampionship(thisSeasonEvents);
}

// The end date of a season's latest regional championship before Worlds.
function lastRegionalChampionship(events) {
  const worlds = (events ?? [])
    .filter((e) => e.category === "World Championship" && e.start)
    .map((e) => e.start)
    .sort()[0];
  return (
    (events ?? [])
      .filter((e) => e.category === "Championship" && !e.division && e.end && (!worlds || e.end < worlds))
      .map((e) => e.end)
      .sort()
      .at(-1) ?? null
  );
}

// Which registered teams to show. The FTC Events team list includes many
// registrations that never compete, so after `cutoff` (see teamCutoff) only
// teams that have played (are on an event roster) are shown, except in a
// region whose own championship hasn't happened yet. Until then, this
// season's rookies and teams that competed last season are shown too, so
// regions whose season starts later (South Africa plays from January) aren't
// reduced to the few teams on early rosters. A team that plays at any point
// is on a roster, so it shows up whatever the date.
//
// `lastSeason` is last season's published team list. In a region that hasn't
// got going yet (under half its events done), its teams that aren't in this
// season's list at all (not registered yet) are carried over without stats,
// marked `lastSeasonOnly`. Without last season's list, every registration is
// kept until the cutoff.
export function activeTeams(
  teams,
  { events = [], season, lastSeason = null, cutoff = null, today = new Date().toISOString().slice(0, 10) },
) {
  if (!teams.some((t) => t.events?.length)) return teams;
  const byRegion = new Map();
  for (const e of events) {
    if (!e.region) continue;
    if (!byRegion.has(e.region)) byRegion.set(e.region, []);
    byRegion.get(e.region).push(e);
  }
  const started = (region) => {
    const evs = byRegion.get(region) ?? [];
    return evs.length > 0 && evs.filter((e) => e.status === "completed").length / evs.length >= 0.5;
  };
  // Catch-all for regions whose championship comes after the cutoff (some
  // run after Worlds): until a region's own championship is over, its season
  // isn't, whatever the date. Teams that play after the cutoff are on a
  // roster and always shown anyway.
  const championshipPending = (region) =>
    (byRegion.get(region) ?? []).some((e) => e.category === "Championship" && !e.division && e.status !== "completed");
  const past = Boolean(cutoff) && today > cutoff;
  const over = (t) => past && !championshipPending(t.region);

  const returning = lastSeason ? new Set(lastSeason.map((t) => t.number)) : null;
  const kept = teams.filter(
    (t) =>
      t.events?.length ||
      t.stats?.tot ||
      (!over(t) && (!returning || (t.rookieYear && t.rookieYear >= season) || returning.has(t.number))),
  );
  if (!lastSeason) return kept;

  // A region with no events yet may simply not have scheduled any, or may
  // have been renamed or split (Texas became seven regions in 2026). If its
  // country has events this season, it's the latter, and there's no region
  // left to stand in for.
  const countries = new Set(events.map((e) => e.country).filter(Boolean));
  const waiting = (t) => (byRegion.has(t.region) ? !started(t.region) : !countries.has(t.country));
  const listed = new Set(teams.map((t) => t.number));
  const carried = lastSeason
    .filter((t) => t.region && !listed.has(t.number) && waiting(t) && !over(t))
    .map(({ stats, epa, events: _events, loc, lastSeasonOnly, ...t }) => ({ ...t, events: [], lastSeasonOnly: true }));
  return [...kept, ...carried].sort((a, b) => a.number - b.number);
}
