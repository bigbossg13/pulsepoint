/* global L */
// PulsePoint: interactive map of FTC teams and events.
// Data is prebuilt by scripts/build-data.js from FTCScout + the FTC Events API.

const STATUSES = [
  ["upcoming", "Upcoming"],
  ["ongoing", "Live now"],
  ["completed", "Completed"],
];
const CATEGORIES = [
  "Qualifier",
  "League Meet",
  "League Tournament",
  "Championship",
  "Premier",
  "World Championship",
  "Scrimmage",
  "Off-Season",
  "Other",
];
const DEFAULT_CATEGORIES = new Set(CATEGORIES.filter((c) => c !== "Other"));

// Discrete buckets keep the legend readable; index 0 = lowest.
// Ratings a team can be ranked by: FTCScout's OPR, and EPA from the
// ftcscout.mmathijs.nl mirror. Each is { tot, auto, dc, eg: { v, r }, count }.
const RATINGS = {
  epa: { label: "EPA", of: (t) => t.epa },
  opr: { label: "OPR", of: (t) => t.stats },
};

function rankBucket(rank, ranked) {
  if (!rank || !ranked) return -1;
  const p = rank / ranked;
  if (p <= 0.01) return 5;
  if (p <= 0.05) return 4;
  if (p <= 0.1) return 3;
  if (p <= 0.25) return 2;
  if (p <= 0.5) return 1;
  return 0;
}
const rankMode = (key) => ({
  title: `Season ${RATINGS[key].label}, world rank`,
  buckets: ["Bottom 50%", "Top 50%", "Top 25%", "Top 10%", "Top 5%", "Top 1%"],
  // The legend is narrow: short labels, with "top %" said once in its title.
  short: ["<50%", "50%", "25%", "10%", "5%", "1%"],
  legendTitle: `${RATINGS[key].label} world rank, top %`,
  none: "No matches yet",
  bucket: (team, ctx) => rankBucket(RATINGS[key].of(team)?.tot?.r, ctx.ranked[key]),
});

// Discrete buckets keep the legend readable; index 0 = lowest.
const COLOR_MODES = {
  epa: rankMode("epa"),
  opr: rankMode("opr"),
  rookie: {
    title: "Team experience",
    buckets: ["10+ seasons", "6–9 seasons", "3–5 seasons", "2 seasons", "", "Rookie"],
    // As with the rank legend: short labels, with "seasons" said in the title.
    short: ["10+", "6–9", "3–5", "2", "", "Rookie"],
    legendTitle: "Team experience, seasons",
    none: "Unknown",
    bucket(team, ctx) {
      if (!team.rookieYear) return -1;
      const age = ctx.season - team.rookieYear;
      if (age <= 0) return 5;
      if (age === 1) return 3;
      if (age <= 4) return 2;
      if (age <= 8) return 1;
      return 0;
    },
  },
  none: {
    title: "Teams",
    buckets: ["", "", "Team", "", "", ""],
    none: null,
    bucket: () => 2,
  },
};

const $ = (id) => document.getElementById(id);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n, d = 1) => (typeof n === "number" ? n.toFixed(d) : "–");
const place = (o) => [o.city, o.state, o.country].filter(Boolean).join(", ");
const dateRange = (e) => {
  if (!e.start) return "Date TBA";
  const opts = { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" };
  const a = new Date(`${e.start}T00:00:00Z`).toLocaleDateString(undefined, opts);
  if (!e.end || e.end === e.start) return a;
  return `${a} – ${new Date(`${e.end}T00:00:00Z`).toLocaleDateString(undefined, opts)}`;
};
const seasonLabel = (s) => `${s}–${String(s + 1).slice(-2)}`;
// PulseDash, the suite's pit display, opens straight onto an event (and team).
const PIT_DISPLAY = "https://bigbossg13.github.io/pulsedash/view/";
const pitDisplayUrl = (season, code, team) =>
  `${PIT_DISPLAY}?${new URLSearchParams({ season, event: code, ...(team ? { team } : {}) })}`;
// The rating lists and rank badges use: the one teams are colored by, else
// EPA when the season has it.
const metric = () =>
  state.filters.colorBy in RATINGS ? state.filters.colorBy : state.ctx.ranked.epa ? "epa" : "opr";
const rating = (t, m = metric()) => RATINGS[m].of(t);

const state = {
  season: null,
  data: null,
  teamsByNumber: new Map(),
  eventsByCode: new Map(),
  cities: new Map(), // "city|state|country" -> { city, state, country, teams, events }
  markers: { teams: new Map(), events: new Map() },
  filters: {
    country: "",
    state: "",
    showTeams: true,
    showEvents: true,
    onlyStats: false,
    colorBy: "epa", // falls back to OPR for seasons without EPA
    statuses: new Set(STATUSES.map(([s]) => s)),
    categories: new Set(DEFAULT_CATEGORIES),
  },
  selected: null, // { kind: "team" | "event", id }
  ctx: { ranked: { epa: 0, opr: 0 }, season: 0 },
  feeders: new Map(), // event code -> events whose teams advance to it
  // Where advanced teams actually went: championships only say "FIRST
  // Championship & Premier Events", so their teams are matched to the Worlds or
  // Premier event they're registered for once those rosters are published.
  wentTo: new Map(), // "fromCode|team" -> [top-level events]
  arrivals: new Map(), // top-level event code -> Map(team -> event it advanced from)
  view: "map", // "map" (flat Leaflet map) or "globe" (3D MapLibre globe)
  visible: { teams: [], events: [] }, // what the last render showed
};

// ---------------------------------------------------------------------------
// Map setup

// One canvas for every vector layer (team dots, link lines, cluster spider
// legs). A second canvas would be stacked on top and swallow hovers and
// clicks on the team dots, so it is also the map's default renderer.
const renderer = L.canvas({ padding: 0.5 });
const map = L.map("map", { renderer, worldCopyJump: true, zoomControl: true, minZoom: 2 }).setView([30, -30], 2);
const dark = matchMedia("(prefers-color-scheme: dark)");
// Standard OpenStreetMap tiles need no API key. They're toned down (and
// inverted in dark mode) with a CSS filter on .basemap so markers stand out.
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  className: "basemap",
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

// Theme colors, read once per theme: getComputedStyle is too slow to call for
// each of ~10,000 markers on every render.
let palette = null;
let paletteVersion = 0;
const colors = () =>
  (palette ??= { none: css("--t-none"), accent: css("--accent"), ink: css("--ink"), buckets: [0, 1, 2, 3, 4, 5].map((i) => css(`--t${i}`)) });
const colorFor = (bucket) => (bucket < 0 ? colors().none : colors().buckets[bucket]);
dark.addEventListener?.("change", () => {
  palette = null;
  paletteVersion++;
  globe?.setTheme(globeTheme());
  renderAll({ teams: false, events: false });
});

// Event marker icons, shared by every marker with the same status/selection.
const eventIcons = new Map();
function eventIcon(status, selected) {
  const key = `${status}${selected ? " selected" : ""}`;
  if (!eventIcons.has(key)) {
    eventIcons.set(key, L.divIcon({ className: "", html: `<div class="event-marker ${key}"></div>`, iconSize: [16, 16] }));
  }
  return eventIcons.get(key);
}

const teamLayer = L.markerClusterGroup({
  chunkedLoading: true,
  showCoverageOnHover: false,
  spiderfyOnMaxZoom: true,
  maxClusterRadius: (z) => (z < 4 ? 50 : z < 8 ? 40 : 25),
  disableClusteringAtZoom: 11,
  iconCreateFunction(cluster) {
    const kids = cluster.getAllChildMarkers();
    const buckets = kids.map((m) => m.options.bucket).filter((b) => b >= 0);
    const avg = buckets.length ? Math.round(buckets.reduce((a, b) => a + b, 0) / buckets.length) : -1;
    const n = cluster.getChildCount();
    const size = n < 10 ? 28 : n < 100 ? 34 : n < 1000 ? 42 : 50;
    return L.divIcon({
      html: `<div class="team-cluster" style="width:${size}px;height:${size}px;background:${colorFor(avg)}">${n}</div>`,
      className: "",
      iconSize: [size, size],
    });
  },
});
// Events sit in the same cities as teams, so their markers get a pane below
// the team clusters; otherwise they cover the team clusters and take the clicks.
map.createPane("events").style.zIndex = 550;
const eventLayer = L.markerClusterGroup({
  clusterPane: "events",
  showCoverageOnHover: false,
  maxClusterRadius: 30,
  disableClusteringAtZoom: 8,
  iconCreateFunction(cluster) {
    const n = cluster.getChildCount();
    const kids = cluster.getAllChildMarkers().map((m) => m.options.status);
    const status = kids.includes("ongoing") ? "ongoing" : kids.includes("upcoming") ? "upcoming" : "completed";
    return L.divIcon({
      html: `<div class="event-cluster ${status}"><div class="event-marker ${status}"></div><b>${n}</b></div>`,
      className: "",
      iconSize: [26, 26],
    });
  },
});
const linkLayer = L.layerGroup();
map.addLayer(teamLayer);
map.addLayer(eventLayer);
map.addLayer(linkLayer);

// ---------------------------------------------------------------------------
// Data loading

async function loadSeasons() {
  const res = await fetch("data/seasons.json", { cache: "no-cache" });
  if (!res.ok) throw new Error("No data has been built yet. Run `npm run build-data`.");
  return res.json();
}

async function loadSeason(season) {
  $("loading").hidden = false;
  $("loading").textContent = `Loading ${seasonLabel(season)} season…`;
  const res = await fetch(`data/${season}.json`, { cache: "no-cache" });
  if (!res.ok) throw new Error(`Could not load data for ${season}.`);
  const data = await res.json();
  state.season = season;
  state.data = data;
  state.teamsByNumber = new Map(data.teams.map((t) => [t.number, t]));
  state.cities = buildCityIndex(data);
  state.eventsByCode = new Map(data.events.map((e) => [e.code, e]));
  state.ctx = {
    ranked: {
      epa: data.teams.filter((t) => t.epa?.tot?.r).length,
      opr: data.teams.filter((t) => t.stats?.tot?.r).length,
    },
    season,
  };
  state.feeders = new Map();
  for (const e of data.events) {
    if (!e.advancesTo) continue;
    if (!state.feeders.has(e.advancesTo)) state.feeders.set(e.advancesTo, []);
    state.feeders.get(e.advancesTo).push(e);
  }
  buildArrivals(data);
  // A season without EPA can't be colored by it.
  if (state.filters.colorBy === "epa" && !state.ctx.ranked.epa) setColorBy("opr");
  $("color-by").querySelector('[data-color="epa"]').disabled = !state.ctx.ranked.epa;
  populateLocations();
  buildMarkers();
  renderAll();
  const when = new Date(data.generatedAt).toLocaleString();
  const sources = [data.sources?.ftcscout && "FTCScout", data.sources?.ftcEvents && "FTC Events"].filter(Boolean);
  $("generated").textContent = ` Updated ${when} from ${sources.join(" + ") || "cached data"}.`;
  $("loading").hidden = true;
}

// ---------------------------------------------------------------------------
// Markers

function buildMarkers() {
  state.markers.teams.clear();
  state.markers.events.clear();
  for (const team of state.data.teams) {
    if (!team.loc) continue;
    const m = L.circleMarker(team.loc, { renderer, radius: 7, weight: 2, color: "#fff", fillOpacity: 1 });
    m.bindTooltip(() => teamTooltip(team), { direction: "top", offset: [0, -4] });
    m.on("click", () => select("team", team.number));
    state.markers.teams.set(team.number, m);
  }
  for (const ev of state.data.events) {
    if (!ev.loc) continue;
    const m = L.marker(ev.loc, { pane: "events", icon: eventIcon(ev.status, false), status: ev.status, keyboard: true, title: ev.name });
    m.bindTooltip(() => eventTooltip(ev), { direction: "top", offset: [0, -8] });
    m.on("click", () => select("event", ev.code));
    state.markers.events.set(ev.code, m);
  }
}

function teamTooltip(t) {
  const ratings = Object.entries(RATINGS)
    .filter(([, r]) => r.of(t)?.tot)
    .map(([, r]) => ` · ${r.label} ${fmt(r.of(t).tot.v)} (#${r.of(t).tot.r})`)
    .join("");
  const carried = t.lastSeasonOnly ? ` · ${seasonLabel(state.season - 1)} team` : "";
  return `<strong>${t.number}</strong> ${esc(t.name ?? "")}<br><span style="opacity:.75">${esc(place(t))}${ratings}${carried}</span>`;
}
function eventTooltip(e) {
  return `<strong>${esc(e.name)}</strong><br><span style="opacity:.75">${esc(e.category)} · ${esc(dateRange(e))}</span>`;
}

const matchesPlace = (o, f) => (!f.country || o.country === f.country) && (!f.state || o.state === f.state);

function teamVisible(t, f = state.filters) {
  return f.showTeams && t.loc && matchesPlace(t, f) && (!f.onlyStats || (t.stats?.count || t.epa?.count || 0) > 0);
}
function eventVisible(e, f = state.filters) {
  return (
    f.showEvents && e.loc && matchesPlace(e, f) && f.statuses.has(e.status) && f.categories.has(e.category)
  );
}

// What the current selection highlights.
function highlight() {
  const sel = state.selected;
  return {
    team: sel?.kind === "team" ? sel.id : null,
    event: sel?.kind === "event" ? sel.id : null,
    city: sel?.kind === "city" ? new Set(state.cities.get(sel.id)?.teams.map((t) => t.number)) : null,
  };
}

// Styles a team dot. Skips markers whose look hasn't changed, which is most of
// them on any render.
function styleTeam(team, m, mode, hl) {
  const bucket = mode.bucket(team, state.ctx);
  const isSel = team.number === hl.team;
  const inCity = hl.city?.has(team.number) ?? false;
  const key = `${bucket}|${isSel}|${inCity}|${paletteVersion}`;
  m.options.bucket = bucket;
  if (m._ppStyle === key) return false;
  m._ppStyle = key;
  m.setStyle({
    fillColor: colorFor(bucket),
    color: isSel || inCity ? colors().accent : "#fff",
    weight: isSel ? 4 : inCity ? 3 : 2,
  });
  m.setRadius(isSel ? 11 : inCity ? 9 : 7);
  return true;
}

function styleEvent(ev, m, hl) {
  const sel = ev.code === hl.event;
  const icon = eventIcon(ev.status, sel);
  if (m.options.icon !== icon) m.setIcon(icon);
  m.setZIndexOffset(sel ? 1000 : 0);
}

// Re-renders the map. `teams` / `events` say whether that layer's set of
// visible markers may have changed and needs re-clustering; otherwise its
// markers are only restyled (color mode or theme changes).
function renderAll({ teams: relayoutTeams = true, events: relayoutEvents = true } = {}) {
  if (!state.data) return;
  const mode = COLOR_MODES[state.filters.colorBy];
  const hl = highlight();

  const teamMarkers = [];
  const teams = [];
  let restyled = false;
  for (const team of state.data.teams) {
    const m = state.markers.teams.get(team.number);
    if (!m || !teamVisible(team)) continue;
    restyled = styleTeam(team, m, mode, hl) || restyled;
    teamMarkers.push(m);
    teams.push(team);
  }
  const eventMarkers = [];
  const events = [];
  for (const ev of state.data.events) {
    const m = state.markers.events.get(ev.code);
    if (!m || !eventVisible(ev)) continue;
    styleEvent(ev, m, hl);
    eventMarkers.push(m);
    events.push(ev);
  }
  state.visible = { teams, events };
  drawGlobe();
  if (relayoutTeams) {
    teamLayer.clearLayers();
    teamLayer.addLayers(teamMarkers);
  } else if (restyled) {
    teamLayer.refreshClusters(); // cluster colors average their markers' buckets
  }
  if (relayoutEvents) {
    eventLayer.clearLayers();
    eventLayer.addLayers(eventMarkers);
  }

  renderLegend(mode);
  renderSummary(teamMarkers.length, eventMarkers.length);
  renderLinks();
}

// Restyles only the markers a selection change touches.
function renderSelection(previous) {
  const mode = COLOR_MODES[state.filters.colorBy];
  const hl = highlight();
  for (const sel of [previous, state.selected]) {
    if (!sel) continue;
    if (sel.kind === "event") {
      const m = state.markers.events.get(sel.id);
      if (m) styleEvent(state.eventsByCode.get(sel.id), m, hl);
      continue;
    }
    const teams = sel.kind === "team" ? [state.teamsByNumber.get(sel.id)] : (state.cities.get(sel.id)?.teams ?? []);
    for (const team of teams) {
      const m = team && state.markers.teams.get(team.number);
      if (m) styleTeam(team, m, mode, hl);
    }
  }
  globe?.setHighlight(globeHighlight());
  renderLinks();
}

function renderLegend(mode) {
  const f = state.filters;
  const el = $("legend");
  if (!f.showTeams && !f.showEvents) {
    el.hidden = true;
    return;
  }
  const buckets = (mode.short ?? mode.buckets).map((label, i) => ({ label, i })).filter((b) => b.label);
  const cols = `grid-template-columns:repeat(${buckets.length},minmax(0,1fr))`;
  const teams = f.showTeams
    ? `<div class="bar" style="${cols}">${buckets.map((b) => `<span style="background:${colorFor(b.i)}"></span>`).join("")}</div>
       <div class="labels" style="${cols}">${buckets.map((b) => `<span>${esc(b.label)}</span>`).join("")}</div>`
    : "";
  const keys = [
    f.showTeams && mode.none ? `<span><i class="dot" style="background:${colorFor(-1)}"></i>${esc(mode.none)}</span>` : "",
    ...(f.showEvents ? STATUSES.map(([s, label]) => `<span><i class="diamond ${s}"></i>${label}</span>`) : []),
  ].join("");
  const title = f.showTeams ? (mode.legendTitle ?? mode.title) : "Events";
  const hint = f.showTeams && state.filters.colorBy !== "none" ? `<span class="hint">Clusters show the average</span>` : "";
  const open = el.querySelector("details")?.open ?? legendOpenPref();
  el.innerHTML = `<details ${open ? "open" : ""}><summary>${esc(title)}${hint}</summary>${teams}${
    keys ? `<div class="keys"${f.showTeams ? "" : ' style="border:0;padding:0"'}>${keys}</div>` : ""
  }</details>`;
  el.querySelector("details").addEventListener("toggle", (e) => {
    try {
      localStorage.setItem("pulsepoint:legend", e.target.open ? "open" : "closed");
    } catch {
      /* storage may be off */
    }
  });
  el.hidden = false;
}

// The legend starts open on a first desktop visit, then remembers the choice.
function legendOpenPref() {
  try {
    const saved = localStorage.getItem("pulsepoint:legend");
    if (saved) return saved === "open";
  } catch {
    /* storage may be off */
  }
  return !matchMedia("(max-width: 720px)").matches;
}

function renderSummary(teamCount, eventCount) {
  const f = state.filters;
  const where = f.state ? `${f.state}, ${f.country}` : f.country || "Worldwide";
  $("stats-pill").innerHTML = `
    <span><strong>${teamCount.toLocaleString()}</strong> teams</span><span class="sep"></span>
    <span><strong>${eventCount.toLocaleString()}</strong> events</span><span class="sep"></span>
    <span class="where">${esc(where)} · ${seasonLabel(state.season)}</span>`;

  const m = metric();
  const top = state.data.teams
    .filter((t) => teamVisible(t) && rating(t, m)?.tot)
    .sort((a, b) => rating(a, m).tot.r - rating(b, m).tot.r)
    .slice(0, 5);
  $("summary").innerHTML = top.length
    ? `<h2>Top teams ${f.country ? "here" : "worldwide"} by ${RATINGS[m].label}</h2>
       <ul class="list">${top
         .map(
           (t) =>
             `<li data-team="${t.number}"><span class="main"><span>${esc(t.name ?? `Team ${t.number}`)}</span><span class="meta">${t.number} · ${esc(place(t))}</span></span><span class="num">${fmt(rating(t, m).tot.v)}</span></li>`,
         )
         .join("")}</ul>`
    : "";
}

// Lines from the selected team to its events, or from an event to its teams.
// Drawn on whichever view is showing; the globe draws them as great-circle arcs.
function renderLinks() {
  const links = selectionLinks();
  linkLayer.clearLayers();
  if (globe) globe.setLinks(state.view === "globe" ? links : []);
  if (state.view !== "map") return;
  for (const { from, to, color, width, opacity, dash } of links) {
    L.polyline([from, to], { renderer, color, weight: width, opacity, dashArray: dash || undefined, interactive: false }).addTo(linkLayer);
  }
}

// [{ from, to, color, width, opacity, dash }]; `dash` is a Leaflet dash
// pattern, or "" for a solid line.
function selectionLinks() {
  const sel = state.selected;
  if (!sel) return [];
  const links = [];
  const color = colors().accent;
  if (sel.kind === "team") {
    const team = state.teamsByNumber.get(sel.id);
    if (!team?.loc) return [];
    for (const code of team.events ?? []) {
      const ev = state.eventsByCode.get(code);
      if (ev?.loc) links.push({ from: team.loc, to: ev.loc, color, width: 2, opacity: 0.8, dash: "4 6" });
    }
  } else if (sel.kind === "event") {
    const ev = state.eventsByCode.get(sel.id);
    if (!ev?.loc) return [];
    // Teams that advanced from the event get solid lines.
    const advanced = new Set(ev.advanced ?? []);
    for (const n of ev.teams ?? []) {
      const t = state.teamsByNumber.get(n);
      if (!t?.loc) continue;
      const style = advanced.has(n)
        ? { width: 2.5, opacity: 0.95, dash: "" }
        : { width: 1.5, opacity: advanced.size ? 0.35 : 0.6, dash: "3 6" };
      links.push({ from: ev.loc, to: t.loc, color, ...style });
    }
    // The event this one advances teams to, and the events that feed it.
    const ink = colors().ink;
    // Where its advanced teams are registered, once known; else its target.
    const went = [...new Set((ev.advanced ?? []).flatMap((n) => wentTo(ev, n)))];
    const next = state.eventsByCode.get(ev.advancesTo);
    const targets = went.length ? went : next ? [next] : [];
    const arrived = [...new Set(arrivalsAt(ev).values())];
    const sources = arrived.length ? arrived : (state.feeders.get(ev.code) ?? []);
    const flows = [
      ...targets.filter((t) => t.loc).map((t) => [ev.loc, t.loc]),
      ...sources.filter((f) => f.loc).map((f) => [f.loc, ev.loc]),
    ];
    for (const [from, to] of flows) links.push({ from, to, color: ink, width: 3, opacity: 0.7, dash: "10 6" });
  }
  return links;
}

// ---------------------------------------------------------------------------
// Advancement: where advanced teams went

// Worlds' main listing is named "… - Finals Division"; as a destination it's
// just the FIRST World Championship.
const shortName = (e) => e.name.replace(/\s*-\s*Finals Division$/i, "");
// Division events count as their parent event.
const topEvent = (e) => (e?.division && state.eventsByCode.get(e.division)) || e;
// Events a championship's "FIRST Championship & Premier Events" can mean.
const isBigEvent = (e) => e.category === "World Championship" || (e.category === "Premier" && /premier event/i.test(e.name));

function buildArrivals(data) {
  state.wentTo = new Map();
  state.arrivals = new Map();
  for (const from of data.events) {
    if (!from.advanced?.length) continue;
    const after = from.end ?? from.start ?? "";
    for (const n of from.advanced) {
      const team = state.teamsByNumber.get(n);
      const registered = (team?.events ?? []).map((c) => topEvent(state.eventsByCode.get(c))).filter(Boolean);
      let went;
      if (from.advancesToLabel) {
        went = registered.filter((e) => isBigEvent(e) && e.teams?.length && (e.start ?? "") > after);
      } else {
        const next = topEvent(state.eventsByCode.get(from.advancesTo));
        went = next && registered.includes(next) ? [next] : [];
      }
      went = [...new Set(went)];
      state.wentTo.set(`${from.code}|${n}`, went);
      for (const e of went) {
        if (!state.arrivals.has(e.code)) state.arrivals.set(e.code, new Map());
        state.arrivals.get(e.code).set(n, from);
      }
    }
  }
}

// The events a team that advanced from `from` is registered for.
const wentTo = (from, n) => state.wentTo.get(`${from.code}|${n}`) ?? [];

// Teams on this event's roster that advanced to it, with where from.
function arrivalsAt(e) {
  const all = state.arrivals.get(topEvent(e).code);
  if (!all) return new Map();
  const roster = new Set(e.teams ?? []);
  return new Map([...all].filter(([n]) => roster.has(n)));
}

// ---------------------------------------------------------------------------
// Selection + details panel

const cityKey = (o) => (o.city ? [o.city, o.state ?? "", o.country ?? ""].join("|") : null);

function buildCityIndex(data) {
  const cities = new Map();
  const entry = (o) => {
    const key = cityKey(o);
    if (!key) return null;
    if (!cities.has(key)) cities.set(key, { key, city: o.city, state: o.state, country: o.country, teams: [], events: [] });
    return cities.get(key);
  };
  for (const t of data.teams) entry(t)?.teams.push(t);
  for (const e of data.events) entry(e)?.events.push(e);
  return cities;
}

function lookup(kind, id) {
  if (kind === "team") return state.teamsByNumber.get(id);
  if (kind === "event") return state.eventsByCode.get(id);
  if (kind === "city") return state.cities.get(id);
  return null;
}

function select(kind, id, { fly = false } = {}) {
  const previous = state.selected;
  state.selected = kind ? { kind, id } : null;
  writeHash();
  renderSelection(previous);
  renderDetails();
  if (!fly || !kind) return;
  const item = lookup(kind, id);
  if (!item) return;
  const pts = [];
  if (kind === "city") {
    // Frame every team and event in the city.
    pts.push(...item.teams.map((t) => t.loc), ...item.events.map((e) => e.loc));
  } else {
    pts.push(item.loc);
    // Frame an event together with the teams attending it.
    if (kind === "event") pts.push(...(item.teams ?? []).map((n) => state.teamsByNumber.get(n)?.loc));
  }
  if (!pts.filter(Boolean).length) return;
  pts.splice(0, pts.length, ...pts.filter(Boolean));
  // Keep the target in the part of the map the details card doesn't cover.
  const [padTL, padBR] = detailsPadding();
  if (state.view === "globe" && globe) {
    const padding = { top: padTL.y, left: padTL.x, bottom: padBR.y, right: padBR.x };
    globe.fit(pts, padding, pts.length > 1 ? 10 : Math.max(globe.getView().zoom, 10));
    return;
  }
  const maxZoom = Math.max(map.getZoom(), 11);
  map.flyToBounds(L.latLngBounds(pts), {
    paddingTopLeft: padTL,
    paddingBottomRight: padBR,
    maxZoom: pts.length > 1 ? 11 : maxZoom,
  });
}

// The details card covers the map's right side (desktop) or bottom (phones).
function detailsPadding() {
  const card = $("details");
  const mapBox = $("map").getBoundingClientRect();
  if (card.hidden) return [L.point(40, 40), L.point(40, 40)];
  const box = card.getBoundingClientRect();
  if (matchMedia("(max-width: 720px)").matches) {
    return [L.point(24, 130), L.point(24, Math.max(40, mapBox.bottom - box.top + 24))];
  }
  return [L.point(40, 90), L.point(Math.max(40, mapBox.right - box.left + 24), 40)];
}

// `refresh` re-renders the open card in place (keeping its scroll position).
function renderDetails({ refresh = false } = {}) {
  const el = $("details");
  const sel = state.selected;
  if (!sel) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  const item = lookup(sel.kind, sel.id);
  el.innerHTML = sel.kind === "team" ? teamDetails(item) : sel.kind === "event" ? eventDetails(item) : cityDetails(item);
  el.querySelector(".close")?.addEventListener("click", () => select(null));
  // "See its 2025–26 season": switch season and keep the team selected.
  for (const a of el.querySelectorAll("a[data-season]")) {
    a.addEventListener("click", async (e) => {
      e.preventDefault();
      await changeSeason(Number(a.dataset.season));
      select("team", Number(a.dataset.team), { fly: true });
    });
  }
  if (refresh) return;
  el.scrollTop = 0;
  if (matchMedia("(max-width: 720px)").matches) setSidebarOpen(false);
}

const CLOSE_BTN = `<button type="button" class="icon-btn close" aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>`;

function notFound(what) {
  return `<div class="head"><div><h2>${what} not found</h2><span class="sub">It isn't in the ${seasonLabel(state.season)} data.</span></div>${CLOSE_BTN}</div>`;
}

// `note` adds a line about the event's role for a team (e.g. "Advanced").
function eventRow(e, note = "") {
  const meta = `${esc(e.start ? dateRange(e) : "Date TBA")} · ${esc(statusLabel(e.status))}`;
  return `<li data-event="${esc(e.code)}"><i class="diamond ${e.status}"></i><span class="main"><span>${esc(e.name)}</span><span class="meta ${e.status}">${meta}</span>${note}</span></li>`;
}

const eventName = (code) => state.eventsByCode.get(code)?.name ?? code;
const advancedTag = (text = "Advanced") => `<span class="adv-tag">${esc(text)}</span>`;

function rankBadge(t, m = metric()) {
  if (t.lastSeasonOnly) return lastSeasonBadge(t);
  const r = rating(t, m)?.tot?.r;
  if (!r) return `<div class="rank-badge none"><i class="dot" style="background:${colorFor(-1)}"></i>No matches played yet this season</div>`;
  const bucket = COLOR_MODES[m].bucket(t, state.ctx);
  const label = bucket >= 1 ? `<strong>${esc(COLOR_MODES[m].buckets[bucket])} worldwide</strong> · ` : "";
  return `<div class="rank-badge"><i class="dot" style="background:${colorFor(bucket)}"></i><span>${label}rank #${r.toLocaleString()} of ${state.ctx.ranked[m].toLocaleString()} by ${RATINGS[m].label}</span></div>`;
}

// A team carried over from last season's list: its region hasn't started
// this season yet, so it isn't on a roster (or registered) for it yet.
function lastSeasonBadge(t) {
  const prev = state.season - 1;
  const link = state.seasons?.includes(prev)
    ? ` <a href="#season=${prev}&team=${t.number}" data-season="${prev}" data-team="${t.number}">See its ${seasonLabel(prev)} season</a>`
    : "";
  return `<div class="rank-badge none"><i class="dot" style="background:${colorFor(-1)}"></i><span><strong>Competed in ${seasonLabel(prev)}</strong> · not on a ${seasonLabel(
    state.season,
  )} roster yet. Shown until events in its region get going.${link}</span></div>`;
}

const statBox = (label, st, cls = "") =>
  `<div class="stat ${cls}"><span class="l">${label}</span><span class="v">${fmt(st?.v)}</span><span class="r">${st?.r ? `#${st.r.toLocaleString()}` : "–"}</span></div>`;

// One row of Total / Auto / Teleop / Endgame per rating the team has; the
// primary rating first.
function statGrids(t) {
  const m = metric();
  return [m, ...Object.keys(RATINGS).filter((k) => k !== m)]
    .filter((k) => rating(t, k)?.tot)
    .map((k, i) => {
      const s = rating(t, k);
      const label = RATINGS[k].label;
      // Components a rating doesn't break out (EPA has no endgame in some
      // seasons) are left out; with three boxes the total spans the row.
      const parts = [["Auto", s.auto], ["Teleop", s.dc], ["Endgame", s.eg]].filter(([, st]) => st);
      const total = statBox(`Total ${label}`, s.tot, parts.length === 2 ? "wide" : "");
      return `<div class="stat-grid${i ? " compact" : ""}">${total}${parts.map(([l, st]) => statBox(l, st)).join("")}</div>`;
    })
    .join("");
}

function teamDetails(t) {
  if (!t) return notFound("Team");
  const events = (t.events ?? [])
    .map((c) => state.eventsByCode.get(c))
    .filter(Boolean)
    .sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
  const season = state.season;
  // The event a pit display is useful for: one that's live, else the next one.
  const pitEvent = events.find((e) => e.status === "ongoing") ?? events.find((e) => e.status === "upcoming");
  const sub = [place(t) || "Location unknown", t.rookieYear && `Rookie year ${t.rookieYear}`].filter(Boolean).join(" · ");
  const extra = [
    t.school && `<dt>Organization</dt><dd>${esc(t.school)}</dd>`,
    t.robotName && `<dt>Robot</dt><dd>${esc(t.robotName)}</dd>`,
  ].filter(Boolean);
  const advancedFrom = events.filter((e) => e.advanced?.includes(t.number));
  const target = (e) => {
    const went = wentTo(e, t.number);
    if (went.length) return went.map(shortName).join(", ");
    return e.advancesToLabel ?? (e.advancesTo ? eventName(e.advancesTo) : null);
  };
  const note = (e) => {
    if (!e.advanced?.includes(t.number)) return "";
    const unregistered = e.advancesToLabel && !wentTo(e, t.number).length ? " · not registered at one yet" : "";
    return advancedTag(target(e) ? `Advanced to ${target(e)}${unregistered}` : "Advanced");
  };
  return `
    <div class="head">
      <div>
        <span class="eyebrow">Team ${t.number}</span>
        <h2>${esc(t.name ?? `Team ${t.number}`)}</h2>
        <span class="sub">${esc(sub)}</span>
      </div>
      ${CLOSE_BTN}
    </div>
    ${rankBadge(t)}
    ${statGrids(t)}
    ${
      advancedFrom.length
        ? `<div class="rank-badge adv"><span><strong>Advanced ${advancedFrom.length === 1 ? "once" : `${advancedFrom.length} times`}</strong> · to ${esc(
            [...new Set(advancedFrom.map((e) => target(e) ?? "the next level"))].join(", "),
          )}</span></div>`
        : ""
    }
    ${extra.length ? `<dl class="kv">${extra.join("")}</dl>` : ""}
    <h3>This season's events</h3>
    ${events.length ? `<ul class="list">${events.map((e) => eventRow(e, note(e))).join("")}</ul>` : `<p class="sub" style="margin:0">No events found yet.</p>`}
    <div class="actions">
      ${pitEvent ? `<a class="btn brand" href="${esc(pitDisplayUrl(season, pitEvent.code, t.number))}" target="_blank" rel="noopener">Pit display for ${esc(pitEvent.name)} ↗</a>` : ""}
      <a class="btn primary" href="https://ftcscout.org/teams/${t.number}?season=${season}" target="_blank" rel="noopener">Open in FTCScout ↗</a>
      <a class="btn outline" href="https://ftcscout.mmathijs.nl/teams/${t.number}?season=${season}" target="_blank" rel="noopener">EPA ↗</a>
      <a class="btn outline" href="https://ftc-events.firstinspires.org/${season}/team/${t.number}" target="_blank" rel="noopener">FTC Events ↗</a>
      ${safeUrl(t.website) ? `<a class="btn link" href="${esc(safeUrl(t.website))}" target="_blank" rel="noopener">Team website ↗</a>` : ""}
    </div>`;
}

function teamRow(t, note = "") {
  const m = metric();
  const r = rating(t, m)?.tot;
  const meta = `${t.number}${r ? ` · ${RATINGS[m].label} rank #${r.r.toLocaleString()}` : ""}`;
  return `<li data-team="${t.number}"><i class="dot" style="background:${colorFor(COLOR_MODES[m].bucket(t, state.ctx))}"></i><span class="main"><span>${esc(t.name ?? `Team ${t.number}`)}</span><span class="meta">${meta}</span>${note}</span><span class="num">${r ? fmt(r.v) : ""}</span></li>`;
}

const byRank = (a, b) => {
  const m = metric();
  return (rating(a, m)?.tot?.r ?? Infinity) - (rating(b, m)?.tot?.r ?? Infinity) || a.number - b.number;
};

function average(teams) {
  const m = metric();
  const vals = teams.map((t) => rating(t, m)?.tot?.v).filter((v) => typeof v === "number");
  return vals.length ? { v: vals.reduce((a, b) => a + b, 0) / vals.length, n: vals.length, label: RATINGS[m].label } : null;
}

function cityDetails(c) {
  if (!c) return notFound("City");
  const teams = [...c.teams].sort(byRank);
  const events = [...c.events].sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
  const avg = average(teams);
  const n = (k, word) => `${k.toLocaleString()} ${word}${k === 1 ? "" : "s"}`;
  return `
    <div class="head">
      <div>
        <span class="eyebrow">City · ${seasonLabel(state.season)}</span>
        <h2>${esc(c.city)}</h2>
        <span class="sub">${esc([c.state, c.country].filter(Boolean).join(", "))}</span>
      </div>
      ${CLOSE_BTN}
    </div>
    <div class="rank-badge none"><span><strong>${n(teams.length, "team")} · ${n(events.length, "event")}</strong>${
      avg ? ` · average ${avg.label} ${fmt(avg.v)}` : ""
    }</span></div>
    <h3>Teams (${teams.length})</h3>
    ${teams.length ? `<ul class="list scroll">${teams.map((t) => teamRow(t)).join("")}</ul>` : `<p class="sub" style="margin:0">No teams here this season.</p>`}
    ${events.length ? `<h3>Events (${events.length})</h3><ul class="list">${events.map((e) => eventRow(e)).join("")}</ul>` : ""}`;
}

// Where teams go from this event, and which events send teams here.
function advancementSection(e) {
  const parts = [];
  if (e.advancesTo || e.slots) {
    const next = state.eventsByCode.get(e.advancesTo);
    const where = next
      ? `<a href="#" data-event="${esc(next.code)}">${esc(e.advancesToLabel ?? next.name)}</a>`
      : esc(e.advancesToLabel ?? e.advancesTo ?? "the next level");
    const slots = e.slots ? `${e.slots} slot${e.slots === 1 ? "" : "s"}` : "Teams";
    const done = e.advanced?.length ? ` · ${e.advanced.length} advanced` : e.status === "completed" ? "" : " · not decided yet";
    parts.push(`<div class="rank-badge adv"><span><strong>${slots}</strong> advance to ${where}${done}</span></div>`);
    // For "FIRST Championship & Premier Events": where its teams registered.
    if (e.advancesToLabel && e.advanced?.length) {
      const counts = new Map();
      let none = 0;
      for (const n of e.advanced) {
        const went = wentTo(e, n);
        if (!went.length) none++;
        for (const w of went) counts.set(w, (counts.get(w) ?? 0) + 1);
      }
      const items = [...counts]
        .sort((a, b) => b[1] - a[1])
        .map(([w, k]) => `<li data-event="${esc(w.code)}"><i class="diamond ${w.status}"></i><span class="main"><span>${esc(shortName(w))}</span><span class="meta">${esc(dateRange(w))}</span></span><span class="num">${k}</span></li>`);
      parts.push(`<h3>Where its advancing teams registered</h3>
        ${items.length ? `<ul class="list">${items.join("")}</ul>` : ""}
        ${none ? `<p class="sub" style="margin:0">${none} not registered at the FIRST Championship or a Premier event${items.length ? "" : " yet"}.</p>` : ""}`);
    }
  }
  // Teams here that advanced from another event, grouped by that event.
  const arrived = arrivalsAt(e);
  if (arrived.size) {
    const bySource = new Map();
    for (const from of arrived.values()) bySource.set(from, (bySource.get(from) ?? 0) + 1);
    const sources = [...bySource].sort((a, b) => b[1] - a[1] || (a[0].start ?? "").localeCompare(b[0].start ?? ""));
    parts.push(`<h3>Qualified here from (${sources.length} event${sources.length === 1 ? "" : "s"})</h3>
      <ul class="list scroll">${sources.map(([f, k]) => eventRow(f, advancedTag(`${k} team${k === 1 ? "" : "s"}`))).join("")}</ul>
      <p class="sub" style="margin:0">${arrived.size.toLocaleString()} of ${(e.teams ?? []).length.toLocaleString()} teams here advanced from another event.</p>`);
    return parts.join("");
  }
  const feeders = (state.feeders.get(e.code) ?? []).sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
  if (feeders.length) {
    const arrivals = new Set(feeders.flatMap((f) => f.advanced ?? []));
    parts.push(`<h3>Teams advance here from (${feeders.length} event${feeders.length === 1 ? "" : "s"})</h3>
      <ul class="list scroll">${feeders
        .map((f) => eventRow(f, f.advanced?.length ? advancedTag(`${f.advanced.length} advanced`) : f.slots ? advancedTag(`${f.slots} slots`) : ""))
        .join("")}</ul>
      ${arrivals.size ? `<p class="sub" style="margin:0">${arrivals.size.toLocaleString()} teams have advanced here so far.</p>` : ""}`);
  }
  return parts.join("");
}

function eventDetails(e) {
  if (!e) return notFound("Event");
  const order = new Map((e.advanced ?? []).map((n, i) => [n, i]));
  // Teams that advanced first, in advancement order; then by rating.
  const teams = (e.teams ?? [])
    .map((n) => state.teamsByNumber.get(n) ?? { number: n })
    .sort((a, b) => (order.get(a.number) ?? Infinity) - (order.get(b.number) ?? Infinity) || byRank(a, b));
  const avg = average(teams);
  const arrived = arrivalsAt(e);
  const season = state.season;
  const location = [e.address, place(e)].filter(Boolean).join(", ") || (e.remote ? "Remote" : "TBA");
  return `
    <div class="head">
      <div>
        <span class="eyebrow">${esc(e.category)} · ${esc(e.code)}</span>
        <h2>${esc(e.name)}</h2>
        <span class="sub">${esc(dateRange(e))}</span>
      </div>
      ${CLOSE_BTN}
    </div>
    <div class="rank-badge none"><i class="diamond ${e.status}"></i><span><strong>${esc(statusLabel(e.status))}</strong>${
      avg ? ` · field average ${avg.label} ${fmt(avg.v)} (${avg.n} teams rated)` : ""
    }</span></div>
    ${advancementSection(e)}
    <dl class="kv">
      ${e.venue ? `<dt>Venue</dt><dd>${esc(e.venue)}</dd>` : ""}
      <dt>Location</dt><dd>${esc(location)}</dd>
      ${e.type && e.type !== e.category ? `<dt>Type</dt><dd>${esc(e.type)}</dd>` : ""}
      ${e.league ? `<dt>League</dt><dd>${esc(e.league)}</dd>` : ""}
    </dl>
    <h3>Teams (${teams.length})</h3>
    ${
      teams.length
        ? `<ul class="list scroll">${teams
            .map((t) => {
              const from = arrived.get(t.number);
              return teamRow(t, order.has(t.number) ? advancedTag() : from ? advancedTag(`From ${from.name}`) : "");
            })
            .join("")}</ul>`
        : `<p class="sub" style="margin:0">Team list not published yet.</p>`
    }
    <div class="actions">
      ${e.status !== "completed" ? `<a class="btn brand" href="${esc(pitDisplayUrl(season, e.code))}" target="_blank" rel="noopener">Open the pit display ↗</a>` : ""}
      <a class="btn primary" href="https://ftcscout.org/events/${season}/${encodeURIComponent(e.code)}" target="_blank" rel="noopener">Open in FTCScout ↗</a>
      <a class="btn outline" href="https://ftc-events.firstinspires.org/${season}/${encodeURIComponent(e.code)}" target="_blank" rel="noopener">FTC Events ↗</a>
      ${safeUrl(e.liveStream) ? `<a class="btn link" href="${esc(safeUrl(e.liveStream))}" target="_blank" rel="noopener">Watch the livestream ↗</a>` : ""}
      ${safeUrl(e.website) ? `<a class="btn link" href="${esc(safeUrl(e.website))}" target="_blank" rel="noopener">Event website ↗</a>` : ""}
    </div>`;
}

const STATUS_LABELS = Object.fromEntries(STATUSES);
const statusLabel = (s) => STATUS_LABELS[s] ?? s;

function safeUrl(url) {
  if (!url) return null;
  const withScheme = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  try {
    const u = new URL(withScheme);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

// Clicking team/event rows in the sidebar or the details card selects them.
for (const id of ["sidebar", "details"]) {
  $(id).addEventListener("click", (ev) => {
    const row = ev.target.closest("[data-team], [data-event]");
    if (!row) return;
    ev.preventDefault();
    if (row.dataset.team) select("team", Number(row.dataset.team), { fly: true });
    else select("event", row.dataset.event, { fly: true });
  });
}

// ---------------------------------------------------------------------------
// Filters

function populateLocations() {
  const counts = new Map();
  for (const item of [...state.data.teams, ...state.data.events]) {
    if (item.country) counts.set(item.country, (counts.get(item.country) ?? 0) + 1);
  }
  const countries = [...counts.keys()].sort((a, b) => a.localeCompare(b));
  const sel = $("country");
  sel.innerHTML =
    `<option value="">All countries</option>` +
    countries.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  if (!counts.has(state.filters.country)) state.filters.country = "";
  sel.value = state.filters.country;
  populateStates();
}

function populateStates() {
  const f = state.filters;
  const sel = $("state");
  const states = new Set();
  if (f.country) {
    for (const item of [...state.data.teams, ...state.data.events]) {
      if (item.country === f.country && item.state) states.add(item.state);
    }
  }
  sel.innerHTML =
    `<option value="">All</option>` +
    [...states].sort().map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  sel.disabled = states.size === 0;
  if (!states.has(f.state)) f.state = "";
  sel.value = f.state;
}

function fitToFilter() {
  const f = state.filters;
  if (!f.country) return;
  const pts = [
    ...state.data.teams.filter((t) => teamVisible(t)).map((t) => t.loc),
    ...state.data.events.filter((e) => eventVisible(e)).map((e) => e.loc),
  ];
  if (!pts.length) return;
  if (state.view === "globe" && globe) globe.fit(pts, 30, 8);
  else map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 9 });
}

function setupFilters() {
  const f = state.filters;
  $("country").addEventListener("change", (e) => {
    f.country = e.target.value;
    f.state = "";
    populateStates();
    renderAll();
    fitToFilter();
    writeHash();
  });
  $("state").addEventListener("change", (e) => {
    f.state = e.target.value;
    renderAll();
    fitToFilter();
    writeHash();
  });
  $("show-teams").addEventListener("change", (e) => {
    f.showTeams = e.target.checked;
    renderAll({ events: false });
  });
  $("show-events").addEventListener("change", (e) => {
    f.showEvents = e.target.checked;
    renderAll({ teams: false });
  });
  $("only-stats").addEventListener("change", (e) => {
    f.onlyStats = e.target.checked;
    renderAll({ events: false });
  });
  $("color-by").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-color]");
    if (!btn || btn.disabled) return;
    setColorBy(btn.dataset.color);
    renderAll({ teams: false, events: false });
    renderDetails({ refresh: true }); // lists and badges follow the chosen rating
  });

  $("status-filters").innerHTML = STATUSES.map(
    ([s, label]) =>
      `<button type="button" class="chip" data-status="${s}" aria-pressed="true"><i class="diamond ${s}"></i>${label}</button>`,
  ).join("");
  $("status-filters").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-status]");
    if (!chip) return;
    const s = chip.dataset.status;
    if (f.statuses.has(s)) f.statuses.delete(s);
    else f.statuses.add(s);
    chip.setAttribute("aria-pressed", String(f.statuses.has(s)));
    renderAll({ teams: false });
  });

  $("category-filters").innerHTML = CATEGORIES.map(
    (c) => `<button type="button" class="tag" data-category="${esc(c)}" aria-pressed="${f.categories.has(c)}">${esc(c)}</button>`,
  ).join("");
  $("category-filters").addEventListener("click", (e) => {
    const tag = e.target.closest("[data-category]");
    if (!tag) return;
    const c = tag.dataset.category;
    if (f.categories.has(c)) f.categories.delete(c);
    else f.categories.add(c);
    tag.setAttribute("aria-pressed", String(f.categories.has(c)));
    renderAll({ teams: false });
  });

  const setCategories = (all) => {
    f.categories = new Set(all ? CATEGORIES : []);
    for (const tag of $("category-filters").querySelectorAll("[data-category]")) {
      tag.setAttribute("aria-pressed", String(f.categories.has(tag.dataset.category)));
    }
    renderAll({ teams: false });
  };
  $("types-all").addEventListener("click", () => setCategories(true));
  $("types-none").addEventListener("click", () => setCategories(false));

  $("season").addEventListener("change", (e) => changeSeason(Number(e.target.value)));

  // On phones the controls live in a sheet opened from the filter button.
  $("sidebar-open").addEventListener("click", () => setSidebarOpen(true));
  $("sidebar-close").addEventListener("click", () => setSidebarOpen(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("sidebar").classList.contains("open")) setSidebarOpen(false);
    // "/" jumps to search, as the hint in the search box says.
    if (e.key === "/" && !e.target.closest("input, select, textarea")) {
      const input = matchMedia("(max-width: 720px)").matches ? $("search-m") : $("search");
      e.preventDefault();
      input.focus();
    }
  });
}

async function changeSeason(season) {
  state.selected = null;
  renderDetails();
  $("season").value = season;
  await loadSeason(season).catch(showError);
  writeHash();
}

function setColorBy(key) {
  state.filters.colorBy = key;
  for (const b of $("color-by").querySelectorAll("[data-color]")) b.setAttribute("aria-pressed", String(b.dataset.color === key));
}

function setSidebarOpen(open) {
  $("sidebar").classList.toggle("open", open);
  $("sidebar-open").setAttribute("aria-expanded", String(open));
  if (open) $("sidebar-close").focus();
}

// ---------------------------------------------------------------------------
// Search

function setupSearch(input, list) {
  let results = [];
  let active = -1;
  let query = "";

  const run = () => {
    query = input.value.trim();
    results = query ? search(query.toLowerCase()) : [];
    active = results.length ? 0 : -1;
    draw();
  };
  // Seasons to offer when nothing matches: a team number missing from this
  // season is often a team that only competed in another one.
  const otherSeasons = () => (state.seasons ?? []).filter((s) => s !== state.season);
  const draw = () => {
    list.hidden = !query;
    if (results.length) {
      list.innerHTML = results
        .map(
          (r, i) =>
            `<li role="option" aria-selected="${i === active}" data-i="${i}"><span>${esc(r.label)}</span><span class="kind">${esc(r.kind)}</span></li>`,
        )
        .join("");
      return;
    }
    const alt = otherSeasons()
      .map((s) => `<li role="option" class="alt" data-season="${s}" aria-selected="false">Search ${seasonLabel(s)} instead</li>`)
      .join("");
    list.innerHTML = `<li class="empty" role="option" aria-disabled="true" aria-selected="false"><strong>No team, city or event matches “${esc(
      query,
    )}”</strong> in ${seasonLabel(state.season)}. Check the number, or try a team name or city.</li>${alt}`;
  };
  const choose = (r) => {
    if (!r) return;
    input.value = "";
    query = "";
    results = [];
    draw();
    select(r.type, r.id, { fly: true });
  };
  const trySeason = async (season) => {
    await changeSeason(season);
    run();
    input.focus();
  };

  input.addEventListener("input", run);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!results.length) return;
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
      draw();
    } else if (e.key === "Enter") {
      if (results.length) choose(results[active]);
      else if (query && otherSeasons().length) trySeason(otherSeasons()[0]);
    } else if (e.key === "Escape") {
      query = "";
      results = [];
      draw();
    }
  });
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest("[data-i], [data-season]");
    if (!li) return;
    e.preventDefault();
    if (li.dataset.season) trySeason(Number(li.dataset.season));
    else choose(results[Number(li.dataset.i)]);
  });
  input.addEventListener("focus", () => query && draw());
  input.addEventListener("blur", () => setTimeout(() => (list.hidden = true), 100));
}

function search(q) {
  const out = [];
  const isNum = /^\d+$/.test(q);
  for (const t of state.data.teams) {
    const num = String(t.number);
    const score = num === q ? 0 : isNum && num.startsWith(q) ? 1 : t.name?.toLowerCase().includes(q) ? 2 : -1;
    if (score >= 0) out.push({ score, type: "team", id: t.number, label: `${t.number} ${t.name ?? ""}`, kind: place(t) || "Team" });
  }
  if (!isNum && q.length >= 2) {
    for (const c of state.cities.values()) {
      const name = c.city.toLowerCase();
      const score = name === q ? 0.5 : name.startsWith(q) ? 1.5 : name.includes(q) ? 2.5 : -1;
      if (score < 0 || !c.teams.length) continue;
      out.push({
        score,
        type: "city",
        id: c.key,
        label: [c.city, c.state, c.country].filter(Boolean).join(", "),
        kind: `City · ${c.teams.length} team${c.teams.length === 1 ? "" : "s"}`,
      });
    }
  }
  for (const e of state.data.events) {
    const hit = e.name?.toLowerCase().includes(q) || e.code.toLowerCase() === q;
    if (hit) out.push({ score: 3, type: "event", id: e.code, label: e.name, kind: `Event · ${e.start ?? "TBA"}` });
  }
  return out.sort((a, b) => a.score - b.score || String(a.label).localeCompare(String(b.label))).slice(0, 10);
}

// ---------------------------------------------------------------------------
// 3D globe view (globe.js, loaded on first use)

let globe = null;
let globeLoading = null;

function globeTheme() {
  const root = document.documentElement;
  const isDark = root.dataset.theme === "dark" || (root.dataset.theme !== "light" && dark.matches);
  const ev = (fill, edge) => ({ fill: css(fill), edge: edge.startsWith("--") ? css(edge) : edge });
  return {
    dark: isDark,
    accent: colors().accent,
    events: {
      upcoming: ev("--ev-upcoming", "--ev-upcoming-edge"),
      ongoing: ev("--ev-live", "#ffffff"),
      completed: ev("--ev-done", "--ev-done-edge"),
    },
  };
}

function globeHighlight() {
  const hl = highlight();
  return { ...hl, cityKey: state.selected?.kind === "city" ? state.selected.id : null };
}

// Sends what's visible to the globe, if it's showing. Colors come from the
// same buckets the flat map's markers were just styled with.
function drawGlobe() {
  if (!globe || state.view !== "globe") return;
  globe.setHighlight(globeHighlight());
  globe.setData({
    teams: state.visible.teams.map((t) => ({ id: t.number, loc: t.loc, color: colorFor(state.markers.teams.get(t.number).options.bucket) })),
    events: state.visible.events.map((e) => ({ id: e.code, loc: e.loc, status: e.status })),
  });
}

// MapLibre's zoom levels are one step out from Leaflet's (512px tiles); the
// world view starts a little closer so the globe fills the screen.
const globeZoom = () => Math.max(1.8, map.getZoom() - 1);

async function ensureGlobe() {
  if (globe) return globe;
  globeLoading ??= (async () => {
    const { createGlobe, webglAvailable } = await import("./globe.js");
    if (!webglAvailable()) throw new Error("The 3D globe needs WebGL, which this browser doesn't have turned on.");
    const c = map.getCenter();
    const view = { center: [c.lng, c.lat], zoom: globeZoom() };
    globe = await createGlobe($("globe"), {
      view,
      theme: globeTheme(),
      onSelect: (kind, id) => select(kind, id),
      tooltip: (kind, id) => (kind === "team" ? teamTooltip(state.teamsByNumber.get(id)) : eventTooltip(state.eventsByCode.get(id))),
    });
    return globe;
  })().finally(() => (globeLoading = null));
  return globeLoading;
}

async function setView(view) {
  if (view === state.view) return;
  const btn = $("view-toggle");
  if (view === "globe") {
    btn.disabled = true;
    btn.classList.add("busy");
    $("globe").hidden = false;
    try {
      const fresh = !globe;
      await ensureGlobe();
      if (!fresh) {
        const c = map.getCenter();
        globe.setView({ center: [c.lng, c.lat], zoom: globeZoom() });
      }
      globe.resize();
    } catch (err) {
      console.error(err);
      $("globe").hidden = true;
      flash(err.message?.includes("WebGL") ? err.message : "The 3D globe couldn't load. Try again in a moment.");
      return;
    } finally {
      btn.disabled = false;
      btn.classList.remove("busy");
    }
  } else if (globe) {
    // Carry the view back to the flat map.
    const { center, zoom } = globe.getView();
    const lng = ((((center[0] + 180) % 360) + 360) % 360) - 180;
    $("globe").hidden = true;
    map.setView([center[1], lng], Math.max(2, Math.round(zoom + 1)), { animate: false });
  } else {
    $("globe").hidden = true;
  }
  state.view = view;
  document.body.classList.toggle("globe-view", view === "globe");
  btn.setAttribute("aria-pressed", String(view === "globe"));
  btn.querySelector(".label").textContent = view === "globe" ? "Flat map" : "3D globe";
  btn.title = view === "globe" ? "Back to the flat map" : "View on a 3D globe";
  if (view === "map") map.invalidateSize();
  drawGlobe();
  renderLinks();
  writeHash();
}

function setupGlobeToggle() {
  $("view-toggle").addEventListener("click", () => setView(state.view === "globe" ? "map" : "globe"));
}

// A short message over the map that fades on its own.
function flash(text) {
  const el = $("loading");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => (el.hidden = true), 4000);
}

// ---------------------------------------------------------------------------
// URL state: #season=2025&team=1234 / &event=USCAFFS / &city=Houston|TX|USA / &country=USA

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  return {
    season: p.get("season") ? Number(p.get("season")) : null,
    team: p.get("team") ? Number(p.get("team")) : null,
    event: p.get("event"),
    city: p.get("city"),
    country: p.get("country") ?? "",
    state: p.get("state") ?? "",
    view: p.get("view") === "globe" ? "globe" : "map",
  };
}

function writeHash() {
  const p = new URLSearchParams();
  if (state.season) p.set("season", state.season);
  if (state.filters.country) p.set("country", state.filters.country);
  if (state.filters.state) p.set("state", state.filters.state);
  if (state.selected) p.set(state.selected.kind, state.selected.id);
  if (state.view === "globe") p.set("view", "globe");
  history.replaceState(null, "", `#${p}`);
}

function showError(err) {
  console.error(err);
  $("loading").hidden = false;
  $("loading").textContent = err.message;
}

// ---------------------------------------------------------------------------

async function main() {
  setupFilters();
  setupSearch($("search"), $("search-results"));
  setupSearch($("search-m"), $("search-results-m"));
  setupGlobeToggle();
  const initial = readHash();
  const manifest = await loadSeasons();
  const seasons = manifest.seasons ?? [];
  if (!seasons.length) throw new Error("No seasons available. Run `npm run build-data`.");
  state.seasons = seasons;
  $("season").innerHTML = seasons.map((s) => `<option value="${s}">${seasonLabel(s)}</option>`).join("");
  // Default to the newest season that has match stats, so a season that has
  // only just kicked off doesn't open as a map of empty markers.
  const withStats = seasons.find((s) => manifest.withStats?.[s] > 0 || manifest.withEpa?.[s] > 0);
  const season = seasons.includes(initial.season) ? initial.season : (withStats ?? seasons[0]);
  $("season").value = season;
  state.filters.country = initial.country;
  state.filters.state = initial.state;
  await loadSeason(season);
  $("state").value = state.filters.state;
  if (initial.view === "globe") await setView("globe");
  fitToFilter();
  if (initial.team) select("team", initial.team, { fly: true });
  else if (initial.event) select("event", initial.event, { fly: true });
  else if (initial.city) select("city", initial.city, { fly: true });
  else writeHash();
}

main().catch(showError);
