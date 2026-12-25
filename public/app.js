/* global L */
// PulsePoint: interactive map of FTC teams and events.
// Data is prebuilt by scripts/build-data.js from FTCScout + the FTC Events API.
//
// This file wires the page together: the flat map and its markers, the
// filters, selection and the URL. The modules in js/ hold the rest:
//   config.js       statuses, event categories, ratings and color modes
//   state.js        the loaded season, its indexes and the current filters
//   details.js      the team, event and city cards, and tooltips
//   explore.js      the other cards: near a place, live, regions, compare
//   saved.js        starred teams and events
//   advancement.js  which teams advanced from where to where
//   search.js       the search boxes
//   globe.js        the 3D globe (loaded on first use)
import { icsFile } from "./js/calendar.js";
import { CATEGORIES, COLOR_MODES, DEFAULT_CATEGORIES, RATINGS, STATUSES } from "./js/config.js";
import { DATE_PRESETS, dateSpan, inSpan, readDates, writeDates } from "./js/dates.js";
import {
  cityDetails, eventDetails, eventRow, eventTooltip, eventUrl, list, note, teamDetails, teamRow, teamTooltip, topTeamsList,
} from "./js/details.js";
import {
  compareDetails, liveDetails, liveEvents, MAX_COMPARE, nearDetails, nearEvents, nearPlace, regionDetails, regionsDetails, setRadius,
} from "./js/explore.js";
import { byDate, dateRange, esc, plural, seasonLabel } from "./js/format.js";
import { savedEvents, savedTeams, toggleSaved } from "./js/saved.js";
import { setupSearch } from "./js/search.js";
import { byRank, eventSaved, hasPlayed, lookup, metric, rating, selectedTeams, setData, state, teamSaved } from "./js/state.js";
import { colorFor, colors, css, darkQuery, inkOn, isDark, isPhone, paletteVersion, prefs, resetPalette } from "./js/theme.js";

const $ = (id) => document.getElementById(id);

// Map markers by team number and event code, rebuilt with each season.
const markers = { teams: new Map(), events: new Map() };

// ---------------------------------------------------------------------------
// Map setup

// One canvas for every vector layer (team dots, link lines, cluster spider
// legs). A second canvas would be stacked on top and swallow hovers and
// clicks on the team dots, so it is also the map's default renderer.
const renderer = L.canvas({ padding: 0.5 });
const map = L.map("map", { renderer, worldCopyJump: true, zoomControl: true, minZoom: 2 }).setView([30, -30], 2);
// Standard OpenStreetMap tiles need no API key. They're toned down (and
// inverted in dark mode) with a CSS filter on .basemap so markers stand out.
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  className: "basemap",
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);

darkQuery.addEventListener?.("change", () => {
  resetPalette();
  globe?.setTheme(globeTheme());
  renderAll({ teams: false, events: false });
});

// Event marker icons, shared by every marker that looks the same.
const eventIcons = new Map();
function eventIcon(status, { selected = false, saved = false } = {}) {
  const key = `${status}${selected ? " selected" : ""}${saved ? " saved" : ""}`;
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
  // A cluster is colored by the average bucket of its teams, and outlined
  // when one of them is starred.
  iconCreateFunction(cluster) {
    const kids = cluster.getAllChildMarkers();
    const saved = kids.some((m) => m.options.saved) ? " saved" : "";
    const buckets = kids.map((m) => m.options.bucket).filter((b) => b >= 0);
    const avg = buckets.length ? Math.round(buckets.reduce((a, b) => a + b, 0) / buckets.length) : -1;
    const n = cluster.getChildCount();
    const size = n < 10 ? 28 : n < 100 ? 34 : n < 1000 ? 42 : 50;
    const fill = colorFor(avg);
    return L.divIcon({
      html: `<div class="team-cluster${saved}" style="width:${size}px;height:${size}px;background:${fill};color:${inkOn(fill)}">${n}</div>`,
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
  // A cluster shows its liveliest status: live, else upcoming, else done.
  iconCreateFunction(cluster) {
    const n = cluster.getChildCount();
    const markers = cluster.getAllChildMarkers();
    const saved = markers.some((m) => m.options.saved) ? " saved" : "";
    const kids = markers.map((m) => m.options.status);
    const status = kids.includes("ongoing") ? "ongoing" : kids.includes("upcoming") ? "upcoming" : "completed";
    return L.divIcon({
      html: `<div class="event-cluster ${status}"><div class="event-marker ${status}${saved}"></div><b>${n}</b></div>`,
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

async function fetchJson(path, error) {
  const res = await fetch(path, { cache: "no-cache" });
  if (!res.ok) throw new Error(error);
  return res.json();
}

async function loadSeason(season) {
  $("loading").hidden = false;
  $("loading").textContent = `Loading ${seasonLabel(season)} season…`;
  const data = await fetchJson(`data/${season}.json`, `Could not load data for ${season}.`);
  setData(season, data);
  // A season without EPA can't be colored by it.
  if (state.filters.colorBy === "epa" && !state.ctx.ranked.epa) setColorBy("opr");
  else setColorBy(state.filters.colorBy); // which colors are offered depends on the season
  populateLocations();
  buildMarkers();
  renderAll();
  renderSaved();
  const live = liveEvents().length;
  $("live-count").textContent = live ? ` (${live})` : "";
  const when = new Date(data.generatedAt).toLocaleString();
  const sources = [data.sources?.ftcscout && "FTCScout", data.sources?.ftcEvents && "FTC Events"].filter(Boolean);
  $("generated").textContent = ` Updated ${when} from ${sources.join(" + ") || "cached data"}.`;
  $("loading").hidden = true;
}

// ---------------------------------------------------------------------------
// Markers

function buildMarkers() {
  markers.teams.clear();
  markers.events.clear();
  for (const team of state.data.teams) {
    if (!team.loc) continue;
    const m = L.circleMarker(team.loc, { renderer, radius: 7, weight: 2, color: "#fff", fillOpacity: 1 });
    m.bindTooltip(() => teamTooltip(team), { direction: "top", offset: [0, -4] });
    m.on("click", () => select("team", team.number));
    markers.teams.set(team.number, m);
  }
  for (const ev of state.data.events) {
    if (!ev.loc) continue;
    const m = L.marker(ev.loc, { pane: "events", icon: eventIcon(ev.status), status: ev.status, keyboard: true, title: ev.name });
    m.bindTooltip(() => eventTooltip(ev), { direction: "top", offset: [0, -8] });
    m.on("click", () => select("event", ev.code));
    markers.events.set(ev.code, m);
  }
}

const matchesPlace = (o, f) => (!f.country || o.country === f.country) && (!f.state || o.state === f.state);

function teamVisible(t, f = state.filters) {
  return f.showTeams && t.loc && matchesPlace(t, f) && (!f.onlyStats || hasPlayed(t));
}
function eventVisible(e, f = state.filters, span = dateSpan(f.dates)) {
  return (
    f.showEvents && e.loc && matchesPlace(e, f) && f.statuses.has(e.status) && f.categories.has(e.category) && inSpan(e, span)
  );
}

const GROUPS = new Set(["city", "region", "compare"]);

// What the current selection highlights.
function highlight() {
  const sel = state.selected;
  return {
    team: sel?.kind === "team" ? sel.id : null,
    event: sel?.kind === "event" ? sel.id : null,
    // The teams of a city, region or comparison.
    group: sel && GROUPS.has(sel.kind) ? new Set(selectedTeams(sel).map((t) => t.number)) : null,
    groupKey: sel && GROUPS.has(sel.kind) ? `${sel.kind}:${sel.id}` : null,
  };
}

// Styles a team dot. Skips markers whose look hasn't changed, which is most of
// them on any render. Returns whether it changed.
function styleTeam(team, m, mode, hl) {
  const bucket = mode.bucket(team, state.ctx);
  const isSel = team.number === hl.team;
  const inGroup = hl.group?.has(team.number) ?? false;
  const saved = teamSaved(team);
  const key = `${bucket}|${isSel}|${inGroup}|${saved}|${paletteVersion}`;
  m.options.bucket = bucket;
  m.options.saved = saved;
  if (m._ppStyle === key) return false;
  m._ppStyle = key;
  m.setStyle({
    fillColor: colorFor(bucket),
    color: isSel || inGroup ? colors().accent : saved ? colors().saved : "#fff",
    weight: isSel ? 4 : inGroup || saved ? 3 : 2,
  });
  m.setRadius(isSel ? 11 : inGroup || saved ? 9 : 7);
  return true;
}

function styleEvent(ev, m, hl) {
  const selected = ev.code === hl.event;
  const saved = eventSaved(ev);
  const icon = eventIcon(ev.status, { selected, saved });
  m.options.saved = saved;
  if (m.options.icon !== icon) m.setIcon(icon);
  m.setZIndexOffset(selected ? 1000 : saved ? 500 : 0);
}

// ---------------------------------------------------------------------------
// Rendering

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
    const m = markers.teams.get(team.number);
    if (!m || !teamVisible(team)) continue;
    restyled = styleTeam(team, m, mode, hl) || restyled;
    teamMarkers.push(m);
    teams.push(team);
  }
  const eventMarkers = [];
  const events = [];
  const span = dateSpan(state.filters.dates);
  for (const ev of state.data.events) {
    const m = markers.events.get(ev.code);
    if (!m || !eventVisible(ev, state.filters, span)) continue;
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
  renderFilterCount();
  if (state.selected?.kind === "near") renderDetails({ refresh: true }); // it follows the event filters
  writeHash();
}

// Restyles only the markers a selection change touches. `previous.teams` are
// the teams it stood for, when that has changed since (a comparison's).
function renderSelection(previous) {
  const mode = COLOR_MODES[state.filters.colorBy];
  const hl = highlight();
  for (const sel of [previous, state.selected]) {
    if (!sel) continue;
    if (sel.kind === "event") {
      const m = markers.events.get(sel.id);
      if (m) styleEvent(state.eventsByCode.get(sel.id), m, hl);
      continue;
    }
    for (const team of sel.teams ?? selectedTeams(sel)) {
      const m = markers.teams.get(team.number);
      if (m) styleTeam(team, m, mode, hl);
    }
  }
  globe?.setHighlight(hl);
  renderLinks();
}

// The key to the map, which is also where its colors and event statuses are
// picked.
function renderLegend(mode) {
  const f = state.filters;
  const el = $("legend");
  if (!f.showTeams && !f.showEvents) {
    el.hidden = true;
    return;
  }
  const buckets = (mode.short ?? mode.buckets).map((label, i) => ({ label, i })).filter((b) => b.label);
  const cols = `grid-template-columns:repeat(${buckets.length},minmax(0,1fr))`;
  const about = [mode.about, f.colorBy !== "none" && "Numbered circles show their teams' average."].filter(Boolean).join(" ");
  const teams = f.showTeams
    ? `<div class="segmented" role="group" aria-label="Color teams by">${mainColors().map(colorButton).join("")}</div>
       <div class="bar" style="${cols}">${buckets.map((b) => `<span style="background:${colorFor(b.i)}"></span>`).join("")}</div>
       <div class="labels" style="${cols}">${buckets.map((b) => `<span>${esc(b.label)}</span>`).join("")}</div>
       <p>${about}${mode.none ? ` <span class="none"><i class="dot" style="background:${colorFor(-1)}"></i> ${esc(mode.none)}</span>` : ""}</p>`
    : "";
  const statuses = f.showEvents
    ? STATUSES.filter(([s]) => state.data.events.some((e) => e.status === s)).map(
        ([s, label]) =>
          `<button type="button" class="chip" data-status="${s}" aria-pressed="${f.statuses.has(s)}" title="Show or hide on the map"><i class="diamond ${s}"></i>${label}</button>`,
      )
    : [];
  // The legend starts open on a first desktop visit, then remembers the choice.
  const saved = prefs.get("legend");
  const open = el.querySelector("details")?.open ?? (saved ? saved === "open" : !isPhone());
  // It's redrawn by its own buttons, so keep the keyboard's place.
  const focused = el.contains(document.activeElement) && document.activeElement.closest("[data-color], [data-status]")?.dataset;
  el.innerHTML = `<details ${open ? "open" : ""}><summary>${esc(f.showTeams ? (mode.legendTitle ?? mode.title) : "Events")}</summary>${teams}${
    statuses.length ? `<div class="chips${f.showTeams ? "" : " bare"}" role="group" aria-label="Events to show">${statuses.join("")}</div>` : ""
  }</details>`;
  el.querySelector("details").addEventListener("toggle", (e) => prefs.set("legend", e.target.open ? "open" : "closed"));
  if (focused) el.querySelector(focused.color ? `[data-color="${focused.color}"]` : `[data-status="${focused.status}"]`)?.focus();
  el.hidden = false;
}

// The legend offers a rating and experience; the rest are in the filters.
const mainColors = () => [state.ctx.ranked.epa ? "epa" : "opr", "rookie"];
const moreColors = () => Object.keys(COLOR_MODES).filter((k) => !mainColors().includes(k) && (k !== "epa" || state.ctx.ranked.epa));
const colorButton = (key) =>
  `<button type="button" data-color="${key}" aria-pressed="${state.filters.colorBy === key}">${COLOR_MODES[key].label}</button>`;

function renderSummary(teamCount, eventCount) {
  const f = state.filters;
  const where = f.state ? `${f.state}, ${f.country}` : f.country || "Worldwide";
  $("stats-pill").innerHTML = `
    <span><strong>${teamCount.toLocaleString()}</strong> teams</span><span class="sep"></span>
    <span><strong>${eventCount.toLocaleString()}</strong> events</span><span class="sep"></span>
    <span class="where">${esc(where)} · ${seasonLabel(state.season)}</span>`;

  const m = metric();
  const top = state.visible.teams
    .filter((t) => rating(t, m)?.tot)
    .sort((a, b) => rating(a, m).tot.r - rating(b, m).tot.r)
    .slice(0, 5);
  $("summary").innerHTML = top.length
    ? `<h2>Top teams ${f.country ? "here" : "worldwide"} by ${RATINGS[m].label}</h2>${topTeamsList(top, m)}`
    : "";
}

// Lines from the selected team to its events, or from an event to its teams.
// Drawn on whichever view is showing; the globe draws them as great-circle arcs.
function renderLinks() {
  const links = selectionLinks();
  linkLayer.clearLayers();
  globe?.setLinks(state.view === "globe" ? links : []);
  if (state.view !== "map") return;
  for (const { from, to, color, width, opacity, dash } of links) {
    L.polyline([from, to], { renderer, color, weight: width, opacity, dashArray: dash || undefined, interactive: false }).addTo(linkLayer);
  }
}

// [{ from, to, color, width, opacity, dash }]; `dash` is a Leaflet dash
// pattern, or "" for a solid line.
function selectionLinks() {
  const sel = state.selected;
  const { accent, ink } = colors();
  if (sel?.kind === "team") {
    const team = state.teamsByNumber.get(sel.id);
    if (!team?.loc) return [];
    return (team.events ?? [])
      .map((code) => state.eventsByCode.get(code))
      .filter((ev) => ev?.loc)
      .map((ev) => ({ from: team.loc, to: ev.loc, color: accent, width: 2, opacity: 0.8, dash: "4 6" }));
  }
  if (sel?.kind === "near") {
    const near = nearEvents(sel.id);
    return (near?.shown ?? []).map(({ item }) => ({ from: near.point, to: item.loc, color: accent, width: 2, opacity: 0.6, dash: "4 6" }));
  }
  if (sel?.kind !== "event") return [];
  const ev = state.eventsByCode.get(sel.id);
  if (!ev?.loc) return [];
  const links = [];
  // Teams that advanced from the event get solid lines.
  const advanced = new Set(ev.advanced ?? []);
  for (const n of ev.teams ?? []) {
    const t = state.teamsByNumber.get(n);
    if (!t?.loc) continue;
    const style = advanced.has(n)
      ? { width: 2.5, opacity: 0.95, dash: "" }
      : { width: 1.5, opacity: advanced.size ? 0.35 : 0.6, dash: "3 6" };
    links.push({ from: ev.loc, to: t.loc, color: accent, ...style });
  }
  // The events this one sends teams to (where its advanced teams registered,
  // once known; else its listed target), and the events that send teams here.
  const { adv } = state;
  const went = [...new Set((ev.advanced ?? []).flatMap((n) => adv.wentTo(ev, n)))];
  const next = state.eventsByCode.get(ev.advancesTo);
  const targets = went.length ? went : next ? [next] : [];
  const arrived = [...new Set(adv.arrivalsAt(ev).values())];
  const sources = arrived.length ? arrived : adv.feeders(ev);
  const flow = { color: ink, width: 3, opacity: 0.7, dash: "10 6" };
  for (const t of targets) if (t.loc) links.push({ from: ev.loc, to: t.loc, ...flow });
  for (const f of sources) if (f.loc) links.push({ from: f.loc, to: ev.loc, ...flow });
  return links;
}

// ---------------------------------------------------------------------------
// Selection + details card

function select(kind, id, { fly = false } = {}) {
  const previous = state.selected && { ...state.selected, teams: selectedTeams(state.selected) };
  state.selected = kind ? { kind, id } : null;
  if (kind === "compare") state.compare = id ? id.split(",").map(Number) : [];
  writeHash();
  renderSelection(previous);
  renderDetails();
  if (fly && kind) flyTo(kind, id);
}

// What to frame for each kind of selection, the most important point first.
const FRAMES = {
  team: (t) => [t?.loc],
  event: (e) => [e?.loc, ...(e?.teams ?? []).map((n) => state.teamsByNumber.get(n)?.loc)],
  city: (c) => [...(c?.teams ?? []), ...(c?.events ?? [])].map((o) => o.loc),
  region: (r) => [...(r?.teams ?? []), ...(r?.events ?? [])].map((o) => o.loc),
  near: (_, id) => [nearPlace(id)?.point, ...(nearEvents(id)?.shown ?? []).map((n) => n.item.loc)],
  compare: () => selectedTeams(state.selected).map((t) => t.loc),
  live: () => liveEvents().map((e) => e.loc),
  regions: () => [],
};

function flyTo(kind, id) {
  const pts = FRAMES[kind](lookup(kind, id), id).filter(Boolean);
  if (!pts.length) return;
  // Keep the target in the part of the map the details card doesn't cover.
  const [padTL, padBR] = detailsPadding();
  if (state.view === "globe" && globe) {
    const padding = { top: padTL.y, left: padTL.x, bottom: padBR.y, right: padBR.x };
    globe.fit(pts, padding, pts.length > 1 ? 10 : Math.max(globe.getView().zoom, 10));
    return;
  }
  map.flyToBounds(L.latLngBounds(pts), {
    paddingTopLeft: padTL,
    paddingBottomRight: padBR,
    maxZoom: pts.length > 1 ? 11 : Math.max(map.getZoom(), 11),
  });
}

// The details card covers the map's right side (desktop) or bottom (phones).
function detailsPadding() {
  const card = $("details");
  const mapBox = $("map").getBoundingClientRect();
  if (card.hidden) return [L.point(40, 40), L.point(40, 40)];
  const box = card.getBoundingClientRect();
  if (isPhone()) return [L.point(24, 130), L.point(24, Math.max(40, mapBox.bottom - box.top + 24))];
  return [L.point(40, 90), L.point(Math.max(40, mapBox.right - box.left + 24), 40)];
}

const DETAILS = {
  team: teamDetails,
  event: eventDetails,
  city: cityDetails,
  region: regionDetails,
  near: (_, id) => nearDetails(id),
  live: liveDetails,
  regions: regionsDetails,
  compare: compareDetails,
};

// `refresh` re-renders the open card in place (keeping its scroll position).
function renderDetails({ refresh = false } = {}) {
  const el = $("details");
  const sel = state.selected;
  el.hidden = !sel;
  el.innerHTML = sel ? DETAILS[sel.kind](lookup(sel.kind, sel.id), sel.id) : "";
  setupCardInputs();
  el.querySelector(".more-stats")?.addEventListener("toggle", (e) => prefs.set("stats", e.target.open ? "open" : "closed"));
  if (!sel || refresh) return;
  el.scrollTop = 0;
  if (isPhone()) setSidebarOpen(false);
}

// The search boxes and pickers some cards have.
function setupCardInputs() {
  if ($("near-city")) {
    setupSearch($("near-city"), $("near-results"), { types: ["city"], onPick: (_, id) => select("near", id, { fly: true }) });
  }
  $("near-radius")?.addEventListener("change", (e) => {
    setRadius(e.target.value);
    select("near", state.selected.id, { fly: true });
  });
  if ($("compare-add")) {
    setupSearch($("compare-add"), $("compare-results"), { types: ["team"], onPick: (_, n) => compare([...state.compare, n]) });
  }
}

// What a click on an element with each data attribute does, in the sidebar or
// the details card.
const ACTIONS = {
  // "See its 2025–26 season": switch season and keep the team selected.
  season: async ({ season, team }) => {
    await changeSeason(Number(season));
    select("team", Number(team), { fly: true });
  },
  star: () => star(state.selected),
  calendar: ({ calendar }) => downloadCalendar(state.eventsByCode.get(calendar)),
  compare: ({ compare: n }) => addToCompare(Number(n)),
  uncompare: ({ uncompare: n }) => compare(state.compare.filter((c) => c !== Number(n))),
  opencompare: () => compare(state.compare),
  locate: () => locate(),
  live: () => select("live", "1", { fly: true }),
  regions: () => select("regions", "1"),
  share: () => copyLink(),
  near: ({ near }) => select("near", near, { fly: true }),
  region: ({ region }) => select("region", region, { fly: true }),
  team: ({ team }) => select("team", Number(team), { fly: true }),
  event: ({ event }) => select("event", event, { fly: true }),
};
const ACTION_SELECTOR = Object.keys(ACTIONS).map((k) => `[data-${k}]`).join(",");

function setupClicks() {
  for (const id of ["sidebar", "details"]) {
    $(id).addEventListener("click", (ev) => {
      if (ev.target.closest('a[target="_blank"], .search-results')) return;
      if (ev.target.closest(".close")) return select(null);
      const el = ev.target.closest(ACTION_SELECTOR);
      if (!el) return;
      ev.preventDefault();
      ACTIONS[Object.keys(ACTIONS).find((k) => k in el.dataset)](el.dataset);
    });
  }
}

function compare(numbers) {
  select("compare", [...new Set(numbers)].slice(0, MAX_COMPARE).join(","), { fly: true });
}
function addToCompare(n) {
  if (!state.compare.includes(n) && state.compare.length >= MAX_COMPARE) {
    flash(`You're already comparing ${MAX_COMPARE} teams. Remove one first.`);
    return compare(state.compare);
  }
  compare([...state.compare, n]);
}

// Opens "Events near me", asking for the visitor's location when it isn't
// known yet. Without it, the card offers a city search instead.
function locate() {
  select("near", "me", { fly: true });
  if (state.myLocation) return;
  if (!navigator.geolocation) return flash("This browser can't share your location. Pick a city instead.");
  flash("Finding your location…");
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      state.myLocation = [coords.latitude, coords.longitude];
      $("loading").hidden = true;
      if (state.selected?.kind === "near") select("near", "me", { fly: true });
    },
    (err) => flash(err.code === err.PERMISSION_DENIED ? "Location is blocked. Pick a city instead." : "Couldn't find your location. Pick a city instead."),
    { timeout: 10_000, maximumAge: 600_000 },
  );
}

function downloadCalendar(e) {
  const url = URL.createObjectURL(new Blob([icsFile(e, state.season, eventUrl(e))], { type: "text/calendar" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${e.code}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function copyLink() {
  writeHash();
  try {
    await navigator.clipboard.writeText(location.href);
    flash("Link copied. It opens this view, filters included.");
  } catch {
    flash("Couldn't copy. The address bar has the link.");
  }
}

// ---------------------------------------------------------------------------
// Starred teams and events

function star({ kind, id }) {
  toggleSaved(kind, id, state.season);
  renderAll({ teams: false, events: false });
  if (kind === "event") eventLayer.refreshClusters();
  renderSaved();
  renderDetails({ refresh: true });
}

// The sidebar's list of starred teams, with what each plays next, and events.
function renderSaved() {
  const numbers = savedTeams();
  const teams = numbers.map((n) => state.teamsByNumber.get(n)).filter(Boolean).sort(byRank);
  const events = savedEvents(state.season).map((c) => state.eventsByCode.get(c)).filter(Boolean).sort(byDate);
  const next = (t) => {
    const e = (t.events ?? []).map((c) => state.eventsByCode.get(c)).filter((x) => x && x.status !== "completed").sort(byDate)[0];
    return e ? `<span class="meta">${e.status === "ongoing" ? "Playing now" : "Next"}: ${esc(e.name)}, ${esc(dateRange(e))}</span>` : "";
  };
  const missing = numbers.length - teams.length;
  $("saved").hidden = !numbers.length && !events.length;
  $("saved").innerHTML = `<h2>My teams and events</h2>${list([...teams.map((t) => teamRow(t, next(t))), ...events.map((e) => eventRow(e))])}${
    missing ? note(`${plural(missing, "saved team")} not in the ${seasonLabel(state.season)} season.`) : ""
  }`;
}

// ---------------------------------------------------------------------------
// Filters

const options = (values, all) =>
  `<option value="">${all}</option>` + values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");

function populateLocations() {
  const f = state.filters;
  const countries = new Set([...state.data.teams, ...state.data.events].map((o) => o.country).filter(Boolean));
  $("country").innerHTML = options([...countries].sort((a, b) => a.localeCompare(b)), "All countries");
  if (!countries.has(f.country)) f.country = "";
  $("country").value = f.country;
  populateStates();
}

function populateStates() {
  const f = state.filters;
  const states = new Set();
  if (f.country) {
    for (const o of [...state.data.teams, ...state.data.events]) if (o.country === f.country && o.state) states.add(o.state);
  }
  const sel = $("state");
  sel.innerHTML = options([...states].sort(), "All");
  $("state-field").hidden = states.size === 0;
  if (!states.has(f.state)) f.state = "";
  sel.value = f.state;
}

function fitToFilter() {
  if (!state.filters.country) return;
  const pts = [...state.visible.teams, ...state.visible.events].map((o) => o.loc);
  if (!pts.length) return;
  if (state.view === "globe" && globe) globe.fit(pts, 30, 8);
  else map.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 9 });
}

// Sets every control to match the filters, after they're read from the URL.
function syncFilters() {
  const f = state.filters;
  $("show-teams").checked = f.showTeams;
  $("show-events").checked = f.showEvents;
  $("only-stats").checked = f.onlyStats;
  setColorBy(f.colorBy);
  setPressed("category-filters", "category", (v) => f.categories.has(v));
  setPressed("date-filters", "date", (v) => f.dates.preset === v);
  $("custom-dates").hidden = f.dates.preset !== "custom";
  $("date-from").value = f.dates.from;
  $("date-to").value = f.dates.to;
}

// How many of the choices in the filters panel are on.
function renderFilterCount() {
  const f = state.filters;
  const usualTypes = CATEGORIES.every((c) => f.categories.has(c) === DEFAULT_CATEGORIES.includes(c));
  const on = [f.country, f.dates.preset !== "any", !usualTypes, !f.showEvents, !f.showTeams, f.onlyStats, moreColors().includes(f.colorBy)];
  const n = on.filter(Boolean).length;
  $("filter-count").textContent = `${n} on`;
  $("filter-count").hidden = !n;
  $("filters-reset").disabled = !n && f.statuses.size === STATUSES.length;
}

function resetFilters() {
  const f = state.filters;
  Object.assign(f, {
    country: "",
    showTeams: true,
    showEvents: true,
    onlyStats: false,
    statuses: new Set(STATUSES.map(([s]) => s)),
    categories: new Set(DEFAULT_CATEGORIES),
    dates: readDates(null),
  });
  if (moreColors().includes(f.colorBy)) f.colorBy = mainColors()[0];
  $("country").value = "";
  populateStates();
  syncFilters();
  renderAll();
  renderDetails({ refresh: true });
}

function setPressed(id, attr, on) {
  for (const b of $(id).querySelectorAll(`[data-${attr}]`)) b.setAttribute("aria-pressed", String(on(b.dataset[attr])));
}

// Pressed-state toggle buttons for a set filter (statuses, categories).
function setupToggles(el, attr, set) {
  el.addEventListener("click", (e) => {
    const btn = e.target.closest(`[data-${attr}]`);
    if (!btn) return;
    const value = btn.dataset[attr];
    if (set().has(value)) set().delete(value);
    else set().add(value);
    btn.setAttribute("aria-pressed", String(set().has(value)));
    renderAll({ teams: false });
  });
}

function setupFilters() {
  const f = state.filters;
  const onPlace = () => {
    renderAll();
    fitToFilter();
  };
  $("country").addEventListener("change", (e) => {
    f.country = e.target.value;
    f.state = "";
    populateStates();
    onPlace();
  });
  $("state").addEventListener("change", (e) => {
    f.state = e.target.value;
    onPlace();
  });
  const checkbox = (id, key, layers) =>
    $(id).addEventListener("change", (e) => {
      f[key] = e.target.checked;
      renderAll(layers);
    });
  checkbox("show-teams", "showTeams", { events: false });
  checkbox("show-events", "showEvents", { teams: false });
  checkbox("only-stats", "onlyStats", { events: false });

  // The colors in the legend and the filters. Pressing a chosen extra color
  // goes back to the usual one.
  for (const id of ["legend", "more-colors"]) {
    $(id).addEventListener("click", (e) => {
      const key = e.target.closest("[data-color]")?.dataset.color;
      if (!key) return;
      setColorBy(key === f.colorBy ? mainColors()[0] : key);
      renderAll({ teams: false, events: false });
      renderDetails({ refresh: true }); // lists and badges follow the chosen rating
    });
  }
  setupToggles($("legend"), "status", () => f.statuses);

  // The panel starts folded, then remembers how it was left.
  $("filters").open = prefs.get("filters") === "open";
  $("filters").addEventListener("toggle", (e) => prefs.set("filters", e.target.open ? "open" : "closed"));
  $("filters-reset").addEventListener("click", resetFilters);

  $("category-filters").innerHTML = CATEGORIES.map(
    (c) => `<button type="button" class="tag" data-category="${esc(c)}" aria-pressed="${f.categories.has(c)}">${esc(c)}</button>`,
  ).join("");
  setupToggles($("category-filters"), "category", () => f.categories);
  const setCategories = (all) => {
    f.categories = new Set(all ? CATEGORIES : []);
    syncFilters();
    renderAll({ teams: false });
  };
  $("types-all").addEventListener("click", () => setCategories(true));
  $("types-none").addEventListener("click", () => setCategories(false));

  $("date-filters").innerHTML = DATE_PRESETS.map(([v, label]) => `<button type="button" data-date="${v}" aria-pressed="false">${label}</button>`).join("");
  const setDates = (dates) => {
    f.dates = dates;
    syncFilters();
    renderAll({ teams: false });
  };
  $("date-filters").addEventListener("click", (e) => {
    const preset = e.target.closest("[data-date]")?.dataset.date;
    if (!preset || preset === f.dates.preset) return;
    // Custom starts from the dates that were showing.
    const [from, to] = preset === "custom" ? dateSpan(f.dates) : ["", ""];
    setDates({ preset, from, to });
  });
  for (const id of ["date-from", "date-to"]) {
    $(id).addEventListener("change", () => setDates({ preset: "custom", from: $("date-from").value, to: $("date-to").value }));
  }

  $("season").addEventListener("change", (e) => changeSeason(Number(e.target.value)));

  // On phones the controls live in a sheet opened from the filter button.
  $("sidebar-open").addEventListener("click", () => setSidebarOpen(true));
  $("sidebar-close").addEventListener("click", () => setSidebarOpen(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("sidebar").classList.contains("open")) setSidebarOpen(false);
    // "/" jumps to search, as the hint in the search box says.
    if (e.key === "/" && !e.target.closest("input, select, textarea")) {
      e.preventDefault();
      $(isPhone() ? "search-m" : "search").focus();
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
  $("more-colors").innerHTML = moreColors().map(colorButton).join("");
}

function setSidebarOpen(open) {
  $("sidebar").classList.toggle("open", open);
  $("sidebar-open").setAttribute("aria-expanded", String(open));
  if (open) $("sidebar-close").focus();
}

// ---------------------------------------------------------------------------
// 3D globe view (js/globe.js, loaded on first use)

let globe = null;
let globeLoading = null;

function globeTheme() {
  const ev = (fill, edge) => ({ fill: css(fill), edge: edge.startsWith("--") ? css(edge) : edge });
  return {
    dark: isDark(),
    accent: colors().accent,
    saved: colors().saved,
    events: {
      upcoming: ev("--ev-upcoming", "--ev-upcoming-edge"),
      ongoing: ev("--ev-live", "#ffffff"),
      completed: ev("--ev-done", "--ev-done-edge"),
    },
  };
}

// Sends what's visible to the globe, if it's showing. Colors come from the
// same buckets the flat map's markers were just styled with.
function drawGlobe() {
  if (!globe || state.view !== "globe") return;
  globe.setHighlight(highlight());
  globe.setData({
    teams: state.visible.teams.map((t) => ({ id: t.number, loc: t.loc, saved: teamSaved(t), color: colorFor(markers.teams.get(t.number).options.bucket) })),
    events: state.visible.events.map((e) => ({ id: e.code, loc: e.loc, saved: eventSaved(e), status: e.status })),
  });
}

// MapLibre's zoom levels are one step out from Leaflet's (512px tiles); the
// world view starts a little closer so the globe fills the screen.
const globeZoom = () => Math.max(1.8, map.getZoom() - 1);
const mapCenter = () => {
  const c = map.getCenter();
  return [c.lng, c.lat];
};

function ensureGlobe() {
  if (globe) return globe;
  globeLoading ??= (async () => {
    const { createGlobe, webglAvailable } = await import("./js/globe.js");
    if (!webglAvailable()) throw new Error("The 3D globe needs WebGL, which this browser doesn't have turned on.");
    globe = await createGlobe($("globe"), {
      view: { center: mapCenter(), zoom: globeZoom() },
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
      if (!fresh) globe.setView({ center: mapCenter(), zoom: globeZoom() });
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
  } else {
    $("globe").hidden = true;
    if (globe) {
      // Carry the view back to the flat map.
      const { center, zoom } = globe.getView();
      const lng = ((((center[0] + 180) % 360) + 360) % 360) - 180;
      map.setView([center[1], lng], Math.max(2, Math.round(zoom + 1)), { animate: false });
    }
  }
  state.view = view;
  const onGlobe = view === "globe";
  document.body.classList.toggle("globe-view", onGlobe);
  btn.setAttribute("aria-pressed", String(onGlobe));
  btn.querySelector(".label").textContent = onGlobe ? "Flat map" : "3D globe";
  btn.title = onGlobe ? "Back to the flat map" : "View on a 3D globe";
  if (!onGlobe) map.invalidateSize();
  drawGlobe();
  renderLinks();
  writeHash();
}

// ---------------------------------------------------------------------------
// Messages

// A short message over the map that fades on its own.
let flashTimer;
function flash(text) {
  const el = $("loading");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (el.hidden = true), 4000);
}

function showError(err) {
  console.error(err);
  $("loading").hidden = false;
  $("loading").textContent = err.message;
}

// ---------------------------------------------------------------------------
// URL state, so a link reopens the same view. Only what differs from the
// defaults is written:
//   season=2025
//   team=1234 | event=USCAFFS | city=Houston|TX|USA | region=USTXHO |
//   near=Houston|TX|USA (or "me") | compare=1,2 | live=1 | regions=1
//   country=USA & state=TX, view=globe, color=opr, dates=weekend
//   status=upcoming,ongoing & types=Qualifier,Premier ("none" for none)
//   hide=teams,events, played=1

const NUMBER_KINDS = new Set(["team"]);

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const f = state.filters;
  f.country = p.get("country") ?? "";
  f.state = p.get("state") ?? "";
  if (p.get("color") in COLOR_MODES) f.colorBy = p.get("color");
  // Values the site doesn't know are dropped.
  const set = (key, all) => new Set(p.get(key).split(",").filter((v) => all.includes(v)));
  if (p.has("status")) f.statuses = set("status", STATUSES.map(([s]) => s));
  if (p.has("types")) f.categories = set("types", CATEGORIES);
  f.dates = readDates(p.get("dates"));
  const hide = (p.get("hide") ?? "").split(",");
  f.showTeams = !hide.includes("teams");
  f.showEvents = !hide.includes("events");
  f.onlyStats = p.get("played") === "1";
  const kind = Object.keys(DETAILS).find((k) => p.has(k));
  return {
    season: Number(p.get("season")),
    view: p.get("view") === "globe" ? "globe" : "map",
    selected: kind && { kind, id: NUMBER_KINDS.has(kind) ? Number(p.get(kind)) : p.get(kind) },
  };
}

function writeHash() {
  const p = new URLSearchParams();
  const f = state.filters;
  const setList = (key, chosen, all, normal) => {
    if (all.every((v) => chosen.has(v) === normal.includes(v))) return;
    p.set(key, all.filter((v) => chosen.has(v)).join(",") || "none");
  };
  if (state.season) p.set("season", state.season);
  if (f.country) p.set("country", f.country);
  if (f.state) p.set("state", f.state);
  if (state.selected) p.set(state.selected.kind, state.selected.id);
  if (state.view === "globe") p.set("view", "globe");
  if (f.colorBy !== "epa") p.set("color", f.colorBy);
  const statuses = STATUSES.map(([s]) => s);
  setList("status", f.statuses, statuses, statuses);
  setList("types", f.categories, CATEGORIES, DEFAULT_CATEGORIES);
  if (writeDates(f.dates)) p.set("dates", writeDates(f.dates));
  const hide = [!f.showTeams && "teams", !f.showEvents && "events"].filter(Boolean);
  if (hide.length) p.set("hide", hide.join(","));
  if (f.onlyStats) p.set("played", "1");
  history.replaceState(null, "", `#${p}`);
}

// ---------------------------------------------------------------------------

async function main() {
  setupFilters();
  setupClicks();
  const searchHooks = { onPick: (type, id) => select(type, id, { fly: true }), onSeason: changeSeason };
  setupSearch($("search"), $("search-results"), searchHooks);
  setupSearch($("search-m"), $("search-results-m"), searchHooks);
  $("view-toggle").addEventListener("click", () => setView(state.view === "globe" ? "map" : "globe"));

  const initial = readHash();
  syncFilters();
  // Pasting another link into the same tab only changes the hash.
  addEventListener("hashchange", () => location.reload());
  const manifest = await fetchJson("data/seasons.json", "No data has been built yet. Run `npm run build-data`.");
  const seasons = manifest.seasons ?? [];
  if (!seasons.length) throw new Error("No seasons available. Run `npm run build-data`.");
  state.seasons = seasons;
  $("season").innerHTML = seasons.map((s) => `<option value="${s}">${seasonLabel(s)}</option>`).join("");
  // Default to the newest season that has match stats, so a season that has
  // only just kicked off doesn't open as a map of empty markers.
  const withStats = seasons.find((s) => manifest.withStats?.[s] > 0 || manifest.withEpa?.[s] > 0);
  const season = seasons.includes(initial.season) ? initial.season : (withStats ?? seasons[0]);
  $("season").value = season;
  await loadSeason(season);
  if (initial.view === "globe") await setView("globe");
  fitToFilter();
  if (initial.selected) select(initial.selected.kind, initial.selected.id, { fly: true });
}

main().catch(showError);
