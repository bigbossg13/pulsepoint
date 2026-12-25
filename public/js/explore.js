// Cards that aren't about one team, event or city: events near a place,
// what's live, regions, and teams side by side.
import { RATINGS } from "./config.js";
import { average, badge, eventRow, head, list, note, notFound, teamName, teamRow } from "./details.js";
import { dateSpan, inSpan } from "./dates.js";
import { byDate, esc, fmt, plural, safeUrl, seasonLabel, topShare } from "./format.js";
import { formatDistance, nearest, toKm, usesMiles } from "./nearby.js";
import { regionAdvancement } from "./regions.js";
import { byRank, metric, rating, savedFirst, selectedTeams, state } from "./state.js";
import { prefs } from "./theme.js";

const eyebrow = (text) => `${text} · ${seasonLabel(state.season)}`;

// ---------------------------------------------------------------------------
// Events near a place

const miles = usesMiles(navigator.language);
const RADII = [50, 100, 250, 0]; // 0: any distance
const MAX_ROWS = 40;

export const getRadius = () => {
  const saved = Number(prefs.get("radius") ?? 100);
  return RADII.includes(saved) ? saved : 100;
};
export const setRadius = (value) => prefs.set("radius", value);

// "me", or a city's key: { label, point }. A city's point is the middle of
// its teams and events.
export function nearPlace(id) {
  if (id === "me") return state.myLocation && { label: "your location", point: state.myLocation };
  const city = state.cities.get(id);
  const locs = [...(city?.teams ?? []), ...(city?.events ?? [])].map((o) => o.loc).filter(Boolean);
  if (!locs.length) return null;
  const mid = (i) => locs.reduce((sum, l) => sum + l[i], 0) / locs.length;
  return { label: city.city, point: [mid(0), mid(1)] };
}

// Live and upcoming events by distance: those in range, or when there are
// none, the nearest few. Follows the date and type filters, but not the
// country: the closest event may be across a border.
export function nearEvents(id) {
  const place = nearPlace(id);
  if (!place) return null;
  const f = state.filters;
  const span = dateSpan(f.dates);
  const open = state.data.events.filter((e) => e.status !== "completed" && f.categories.has(e.category) && inSpan(e, span));
  const all = nearest(open, place.point);
  const radius = getRadius();
  const inRange = radius ? all.filter((n) => n.km <= toKm(radius, miles)) : all;
  return { ...place, inRange, shown: inRange.length ? inRange.slice(0, MAX_ROWS) : all.slice(0, 3) };
}

export function nearDetails(id) {
  const near = nearEvents(id);
  const unit = miles ? "mi" : "km";
  const picker = `
    <div class="card-search">
      <label for="near-city">${near ? "Look near another city" : "Look near a city"}</label>
      <input id="near-city" type="search" placeholder="City name" autocomplete="off">
      <ul id="near-results" class="search-results" role="listbox" hidden></ul>
    </div>
    ${id === "me" && near ? "" : `<button type="button" class="btn wide ${near ? "outline" : "primary"}" data-locate>Use my location</button>`}`;
  if (!near) {
    return `
      ${head(eyebrow("Events near me"), "Where are you?", "See upcoming events by distance.")}
      ${picker}
      ${note("Your location stays in this browser. It isn't saved or put in links.")}`;
  }
  const { inRange, shown, label } = near;
  const radius = getRadius();
  const found = inRange.length
    ? `<strong>${plural(inRange.length, "event")}</strong>${radius ? ` within ${radius} ${unit}` : ""}${inRange.length > shown.length ? ` · nearest ${shown.length} shown` : ""}`
    : shown.length
      ? `<strong>Nothing within ${radius} ${unit}</strong> · here are the nearest`
      : "<strong>No upcoming events match</strong>";
  const filtered = state.filters.dates.preset !== "any" ? note("Only events in the dates picked in the filters.") : "";
  return `
    ${head(eyebrow("Upcoming events"), `Near ${label}`, "Live and upcoming, nearest first")}
    <label class="inline-field">Distance
      <select id="near-radius">${RADII.map((r) => `<option value="${r}"${r === radius ? " selected" : ""}>${r ? `Within ${r} ${unit}` : "Any distance"}</option>`).join("")}</select>
    </label>
    ${badge("", found)}
    ${filtered}
    ${shown.length ? list(shown.map(({ item, km }) => eventRow(item, "", formatDistance(km, miles)))) : note("Try other dates or event types, or a newer season.")}
    ${picker}`;
}

// ---------------------------------------------------------------------------
// Live now

export const liveEvents = () => state.data.events.filter((e) => e.status === "ongoing");

export function liveDetails() {
  const live = liveEvents().sort((a, b) => a.name.localeCompare(b.name));
  const upcoming = state.data.events.filter((e) => e.status === "upcoming" && e.start).sort(byDate);
  const watch = (e) =>
    safeUrl(e.liveStream) ? `<a class="watch" href="${esc(safeUrl(e.liveStream))}" target="_blank" rel="noopener">Watch the livestream ↗</a>` : "";
  const streams = live.filter((e) => safeUrl(e.liveStream)).length;
  return `
    ${head(eyebrow("Live now"), live.length ? plural(live.length, "live event") : "Nothing live", "Events under way today, in their own time zone")}
    ${live.length ? badge(`<i class="diamond ongoing"></i>`, `<strong>${streams ? plural(streams, "livestream") : "No livestreams listed"}</strong>`) : ""}
    ${live.length ? list(live.map((e) => eventRow(e, watch(e)))) : ""}
    ${upcoming.length ? `<h3>Up next</h3>${list(upcoming.slice(0, 8).map((e) => eventRow(e, watch(e))))}` : live.length ? "" : note("No upcoming events in this season.")}`;
}

// ---------------------------------------------------------------------------
// Regions

export function regionsDetails() {
  const regions = [...state.regions.values()].sort((a, b) => a.name.localeCompare(b.name));
  const row = (r) =>
    `<li data-region="${esc(r.code)}"><span class="main"><span>${esc(r.name)}</span><span class="meta">${plural(r.events.length, "event")}</span></span><span class="num">${plural(r.teams.length, "team")}</span></li>`;
  return `
    ${head(eyebrow("Regions"), plural(regions.length, "region"), "FIRST's program areas. Each runs its own events and championship.")}
    ${list(regions.map(row))}`;
}

export function regionDetails(r) {
  if (!r) return notFound("Region");
  const m = metric();
  const avg = average(r.teams);
  const top = r.teams.filter((t) => rating(t, m)?.tot?.r).sort(byRank).slice(0, 10);
  const rest = r.teams.filter((t) => !top.includes(t)).sort(savedFirst);
  const open = r.events.filter((e) => e.status !== "completed").sort(byDate);
  const past = r.events.filter((e) => e.status === "completed").sort(byDate).reverse();
  const adv = regionAdvancement(r.events);
  const lines = [
    adv.spots && `<strong>${plural(adv.spots, "spot")}</strong> up for grabs at the ${plural(adv.eventsWithSpots, "event")} that list them`,
    adv.advanced && `<strong>${plural(adv.advanced, "team")}</strong> advanced so far`,
    ...adv.championships.map(
      (e) =>
        `<a href="#" data-event="${esc(e.code)}">${esc(e.name)}</a>${e.slots ? ` sends <strong>${plural(e.slots, "team")}</strong> on` : ": spots not published yet"}`,
    ),
  ].filter(Boolean);
  return `
    ${head(eyebrow("Region"), r.name, `${plural(r.teams.length, "team")} · ${plural(r.events.length, "event")}`)}
    ${badge("", avg ? `<strong>Average ${avg.label} ${fmt(avg.v)}</strong> · ${plural(avg.n, "team")} rated` : "<strong>No teams rated yet</strong>")}
    <h3>Advancement</h3>
    ${lines.length ? `<ul class="facts">${lines.map((l) => `<li>${l}</li>`).join("")}</ul>` : note("Not published yet.")}
    ${top.length ? `<h3>Top teams by ${RATINGS[m].label}</h3>${list(top.map((t) => teamRow(t)))}` : ""}
    <h3>Upcoming events (${open.length})</h3>
    ${open.length ? list(open.map((e) => eventRow(e)), true) : note("Nothing scheduled.")}
    ${past.length ? `<h3>Past events (${past.length})</h3>${list(past.map((e) => eventRow(e)), true)}` : ""}
    ${rest.length ? `<h3>${top.length ? "More teams" : "Teams"} (${rest.length})</h3>${list(rest.map((t) => teamRow(t)), true)}` : ""}
    <button type="button" class="btn wide outline" data-regions>All regions</button>`;
}

// ---------------------------------------------------------------------------
// Teams side by side

export const MAX_COMPARE = 4;

// Rows of the comparison: [label, value, how to show it, "high" or "low" when
// one end is better].
const share = (t, key) => t.last?.[key] && t.last[key].r / t.last[key].of;
const COMPARE_ROWS = [
  ...Object.entries(RATINGS).flatMap(([key, { label, of }]) => [
    [`${label} rank`, (t) => of(t)?.tot?.r, (v) => `#${v.toLocaleString()}`, "low"],
    [`Total ${label}`, (t) => of(t)?.tot?.v, (v) => fmt(v), "high"],
    ["Auto", (t) => of(t)?.auto?.v, (v) => fmt(v), "high"],
    ["Teleop", (t) => of(t)?.dc?.v, (v) => fmt(v), "high"],
    ["Endgame", (t) => of(t)?.eg?.v, (v) => fmt(v), "high"],
    ["Last season, top", (t) => share(t, key), (v) => topShare(v, 1), "low"],
  ]),
  ["Events", (t) => t.events?.length, String],
  ["Advanced", (t) => (t.events ?? []).filter((c) => state.eventsByCode.get(c)?.advanced?.includes(t.number)).length || null, (v) => `${v}×`],
  ["Rookie year", (t) => t.rookieYear, String],
];

export function compareDetails() {
  const teams = selectedTeams({ kind: "compare" });
  const missing = state.compare.length - teams.length;
  const add =
    state.compare.length < MAX_COMPARE
      ? `<div class="card-search">
          <label for="compare-add">${teams.length ? "Add a team" : "Pick a team"}</label>
          <input id="compare-add" type="search" placeholder="Team number or name" autocomplete="off">
          <ul id="compare-results" class="search-results" role="listbox" hidden></ul>
        </div>`
      : note("That's the most you can compare. Remove one to add another.");
  const rows = COMPARE_ROWS.map(([label, of, show, better]) => {
    const values = teams.map((t) => of(t) ?? null);
    const known = values.filter((v) => v !== null);
    if (!known.length) return "";
    const best = better && known.length > 1 ? (better === "high" ? Math.max(...known) : Math.min(...known)) : null;
    return `<tr><th scope="row">${label}</th>${values
      .map((v) => `<td${best !== null && v === best ? ` class="best"` : ""}>${v === null ? "–" : esc(show(v))}</td>`)
      .join("")}</tr>`;
  });
  const columns = teams.map(
    (t) =>
      `<th scope="col"><a href="#" data-team="${t.number}" title="${esc(teamName(t))}">${t.number}</a><span>${esc(teamName(t))}</span><button type="button" data-uncompare="${t.number}" aria-label="Remove team ${t.number}">Remove</button></th>`,
  );
  return `
    ${head(eyebrow("Compare teams"), teams.length > 1 ? "Side by side" : "Compare teams", `Up to ${MAX_COMPARE} teams`)}
    ${teams.length ? `<table class="compare"><thead><tr><td></td>${columns.join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>` : ""}
    ${missing ? note(`${plural(missing, "team")} not in the ${seasonLabel(state.season)} data.`) : ""}
    ${add}`;
}
