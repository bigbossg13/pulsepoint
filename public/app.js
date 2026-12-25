/* global L */
// PulsePoint: interactive map of FTC teams and events.
// Data is prebuilt by scripts/build-data.js from FTCScout + the FTC Events API.
//
// This file wires the page together: the flat map and its markers, the
// filters, selection and the URL. The modules in js/ hold the rest:
//   config.js       statuses, event categories, ratings and color modes
//   state.js        the loaded season, its indexes and the current filters
//   details.js      the details card and tooltips
//   advancement.js  which teams advanced from where to where
//   search.js       the search boxes
//   globe.js        the 3D globe (loaded on first use)
import { CATEGORIES, COLOR_MODES, RATINGS, STATUSES } from "./js/config.js";
import { cityDetails, eventDetails, eventTooltip, teamDetails, teamTooltip, topTeamsList } from "./js/details.js";
import { esc, seasonLabel } from "./js/format.js";
import { setupSearch } from "./js/search.js";
import { lookup, metric, rating, setData, state } from "./js/state.js";
import { colorFor, colors, css, darkQuery, isDark, isPhone, paletteVersion, prefs, resetPalette } from "./js/theme.js";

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
  // A cluster is colored by the average bucket of its teams.
  iconCreateFunction(cluster) {
    const buckets = cluster.getAllChildMarkers().map((m) => m.options.bucket).filter((b) => b >= 0);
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
  // A cluster shows its liveliest status: live, else upcoming, else done.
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
    const m = L.marker(ev.loc, { pane: "events", icon: eventIcon(ev.status, false), status: ev.status, keyboard: true, title: ev.name });
    m.bindTooltip(() => eventTooltip(ev), { direction: "top", offset: [0, -8] });
    m.on("click", () => select("event", ev.code));
    markers.events.set(ev.code, m);
  }
}

const matchesPlace = (o, f) => (!f.country || o.country === f.country) && (!f.state || o.state === f.state);

function teamVisible(t, f = state.filters) {
  return f.showTeams && t.loc && matchesPlace(t, f) && (!f.onlyStats || (t.stats?.count || t.epa?.count || 0) > 0);
}
function eventVisible(e, f = state.filters) {
  return f.showEvents && e.loc && matchesPlace(e, f) && f.statuses.has(e.status) && f.categories.has(e.category);
}

// What the current selection highlights.
function highlight() {
  const sel = state.selected;
  return {
    team: sel?.kind === "team" ? sel.id : null,
    event: sel?.kind === "event" ? sel.id : null,
    city: sel?.kind === "city" ? new Set(state.cities.get(sel.id)?.teams.map((t) => t.number)) : null,
    cityKey: sel?.kind === "city" ? sel.id : null,
  };
}

// Styles a team dot. Skips markers whose look hasn't changed, which is most of
// them on any render. Returns whether it changed.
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
  for (const ev of state.data.events) {
    const m = markers.events.get(ev.code);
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
      const m = markers.events.get(sel.id);
      if (m) styleEvent(state.eventsByCode.get(sel.id), m, hl);
      continue;
    }
    const teams = sel.kind === "team" ? [state.teamsByNumber.get(sel.id)] : (state.cities.get(sel.id)?.teams ?? []);
    for (const team of teams) {
      const m = team && markers.teams.get(team.number);
      if (m) styleTeam(team, m, mode, hl);
    }
  }
  globe?.setHighlight(hl);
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
  const hint = f.showTeams && f.colorBy !== "none" ? `<span class="hint">Clusters show the average</span>` : "";
  // The legend starts open on a first desktop visit, then remembers the choice.
  const saved = prefs.get("legend");
  const open = el.querySelector("details")?.open ?? (saved ? saved === "open" : !isPhone());
  el.innerHTML = `<details ${open ? "open" : ""}><summary>${esc(title)}${hint}</summary>${teams}${
    keys ? `<div class="keys${f.showTeams ? "" : " bare"}">${keys}</div>` : ""
  }</details>`;
  el.querySelector("details").addEventListener("toggle", (e) => prefs.set("legend", e.target.open ? "open" : "closed"));
  el.hidden = false;
}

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
  const previous = state.selected;
  state.selected = kind ? { kind, id } : null;
  writeHash();
  renderSelection(previous);
  renderDetails();
  if (fly && kind) flyTo(kind, lookup(kind, id));
}

// Frames a selection: a city with its teams and events, an event with the
// teams attending it.
function flyTo(kind, item) {
  if (!item) return;
  const pts = (
    kind === "city"
      ? [...item.teams.map((t) => t.loc), ...item.events.map((e) => e.loc)]
      : [item.loc, ...(kind === "event" ? (item.teams ?? []).map((n) => state.teamsByNumber.get(n)?.loc) : [])]
  ).filter(Boolean);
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

const DETAILS = { team: teamDetails, event: eventDetails, city: cityDetails };

// `refresh` re-renders the open card in place (keeping its scroll position).
function renderDetails({ refresh = false } = {}) {
  const el = $("details");
  const sel = state.selected;
  el.hidden = !sel;
  el.innerHTML = sel ? DETAILS[sel.kind](lookup(sel.kind, sel.id)) : "";
  if (!sel || refresh) return;
  el.scrollTop = 0;
  if (isPhone()) setSidebarOpen(false);
}

// Rows in the sidebar or the details card select what they name; the close
// button clears the selection; "See its 2025–26 season" switches seasons
// with the team kept selected.
function setupSelectionClicks() {
  for (const id of ["sidebar", "details"]) {
    $(id).addEventListener("click", async (ev) => {
      if (ev.target.closest(".close")) return select(null);
      const season = ev.target.closest("a[data-season]");
      if (season) {
        ev.preventDefault();
        await changeSeason(Number(season.dataset.season));
        return select("team", Number(season.dataset.team), { fly: true });
      }
      const row = ev.target.closest("[data-team], [data-event]");
      if (!row) return;
      ev.preventDefault();
      if (row.dataset.team) select("team", Number(row.dataset.team), { fly: true });
      else select("event", row.dataset.event, { fly: true });
    });
  }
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
  sel.disabled = states.size === 0;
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
    writeHash();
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

  $("color-by").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-color]");
    if (!btn || btn.disabled) return;
    setColorBy(btn.dataset.color);
    renderAll({ teams: false, events: false });
    renderDetails({ refresh: true }); // lists and badges follow the chosen rating
  });

  $("status-filters").innerHTML = STATUSES.map(
    ([s, label]) => `<button type="button" class="chip" data-status="${s}" aria-pressed="true"><i class="diamond ${s}"></i>${label}</button>`,
  ).join("");
  setupToggles($("status-filters"), "status", () => f.statuses);

  const categoryTags = () => $("category-filters").querySelectorAll("[data-category]");
  $("category-filters").innerHTML = CATEGORIES.map(
    (c) => `<button type="button" class="tag" data-category="${esc(c)}" aria-pressed="${f.categories.has(c)}">${esc(c)}</button>`,
  ).join("");
  setupToggles($("category-filters"), "category", () => f.categories);
  const setCategories = (all) => {
    f.categories = new Set(all ? CATEGORIES : []);
    for (const tag of categoryTags()) tag.setAttribute("aria-pressed", String(f.categories.has(tag.dataset.category)));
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
  for (const b of $("color-by").querySelectorAll("[data-color]")) b.setAttribute("aria-pressed", String(b.dataset.color === key));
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
    teams: state.visible.teams.map((t) => ({ id: t.number, loc: t.loc, color: colorFor(markers.teams.get(t.number).options.bucket) })),
    events: state.visible.events.map((e) => ({ id: e.code, loc: e.loc, status: e.status })),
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
// URL state: #season=2025&team=1234 / &event=USCAFFS / &city=Houston|TX|USA /
// &country=USA&state=TX / &view=globe

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const num = (k) => (p.get(k) ? Number(p.get(k)) : null);
  return {
    season: num("season"),
    team: num("team"),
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

// ---------------------------------------------------------------------------

async function main() {
  setupFilters();
  setupSelectionClicks();
  const searchHooks = { onPick: (type, id) => select(type, id, { fly: true }), onSeason: changeSeason };
  setupSearch($("search"), $("search-results"), searchHooks);
  setupSearch($("search-m"), $("search-results-m"), searchHooks);
  $("view-toggle").addEventListener("click", () => setView(state.view === "globe" ? "map" : "globe"));

  const initial = readHash();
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
  state.filters.country = initial.country;
  state.filters.state = initial.state;
  await loadSeason(season);
  if (initial.view === "globe") await setView("globe");
  fitToFilter();
  const pick = ["team", "event", "city"].find((k) => initial[k]);
  if (pick) select(pick, initial[pick], { fly: true });
  else writeHash();
}

main().catch(showError);
