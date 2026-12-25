// The app's state, shared by every view module. Only app.js changes it.
import { DEFAULT_CATEGORIES, RATINGS, STATUSES } from "./config.js";
import { indexAdvancement } from "./advancement.js";
import { todayIn } from "./dates.js";
import { indexRegions } from "./regions.js";
import { isSaved } from "./saved.js";

export const state = {
  seasons: [],
  season: null,
  data: null,
  teamsByNumber: new Map(),
  eventsByCode: new Map(),
  cities: new Map(), // cityKey -> { key, city, state, country, teams, events }
  regions: new Map(), // region code -> { code, name, teams, events }
  ctx: { ranked: { epa: 0, opr: 0 }, season: 0 }, // what the color modes need
  adv: indexAdvancement([], { eventsByCode: new Map(), teamsByNumber: new Map() }),
  filters: {
    country: "",
    state: "",
    showTeams: true,
    showEvents: true,
    onlyStats: false,
    colorBy: "epa", // falls back to OPR for seasons without EPA
    statuses: new Set(STATUSES.map(([s]) => s)),
    categories: new Set(DEFAULT_CATEGORIES),
    dates: { preset: "any", from: "", to: "" }, // see dates.js
  },
  // { kind, id }: a team (number), event (code), city (cityKey), region
  // (code), "near" (a cityKey, or "me"), "compare" ("1,2,3"), "live" or
  // "regions".
  selected: null,
  myLocation: null, // [lat, lng], once the visitor shares it; never stored
  compare: [], // team numbers being compared
  view: "map", // "map" (flat Leaflet map) or "globe" (3D MapLibre globe)
  visible: { teams: [], events: [] }, // what the last render showed
};

export const cityKey = (o) => (o.city ? [o.city, o.state ?? "", o.country ?? ""].join("|") : null);

function indexCities(data) {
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

// The dataset is a few hours old at most, but an event can start or end in
// between: bring its status in line with today's date where it is.
function refreshStatus(e) {
  if (e.status === "completed" || !e.start) return;
  const today = todayIn(e.timezone);
  if ((e.end || e.start) < today) e.status = "completed";
  else if (e.start <= today) e.status = "ongoing";
}

// Swaps in a season's dataset and the indexes built from it.
export function setData(season, data) {
  data.events.forEach(refreshStatus);
  const teamsByNumber = new Map(data.teams.map((t) => [t.number, t]));
  const eventsByCode = new Map(data.events.map((e) => [e.code, e]));
  Object.assign(state, {
    season,
    data,
    teamsByNumber,
    eventsByCode,
    cities: indexCities(data),
    regions: indexRegions(data),
    ctx: {
      season,
      ranked: {
        epa: data.teams.filter((t) => t.epa?.tot?.r).length,
        opr: data.teams.filter((t) => t.stats?.tot?.r).length,
      },
    },
    adv: indexAdvancement(data.events, { eventsByCode, teamsByNumber }),
  });
}

export function lookup(kind, id) {
  if (kind === "team") return state.teamsByNumber.get(id);
  if (kind === "event") return state.eventsByCode.get(id);
  if (kind === "city") return state.cities.get(id);
  if (kind === "region") return state.regions.get(id);
  return null;
}

// The teams a selection stands for.
export function selectedTeams(sel) {
  if (sel?.kind === "compare") return state.compare.map((n) => state.teamsByNumber.get(n)).filter(Boolean);
  const item = sel && lookup(sel.kind, sel.id);
  if (sel?.kind === "team") return item ? [item] : [];
  return sel?.kind === "city" || sel?.kind === "region" ? (item?.teams ?? []) : [];
}

export const teamSaved = (t) => isSaved("team", t.number);
export const eventSaved = (e) => isSaved("event", e.code, state.season);

// Whether a team has played: it has a rating from at least one match.
export const hasPlayed = (t) => (t.stats?.count || t.epa?.count || 0) > 0;

// The rating lists and rank badges use: the one teams are colored by, else
// EPA when the season has it.
export const metric = () =>
  state.filters.colorBy in RATINGS ? state.filters.colorBy : state.ctx.ranked.epa ? "epa" : "opr";
export const rating = (t, m = metric()) => RATINGS[m].of(t);

// Starred teams first, then best-ranked by the current rating; unrated last.
export const savedFirst = (a, b) => teamSaved(b) - teamSaved(a) || byRank(a, b);
// Best-ranked first by the current rating; unrated teams last.
export const byRank = (a, b) => {
  const m = metric();
  return (rating(a, m)?.tot?.r ?? Infinity) - (rating(b, m)?.tot?.r ?? Infinity) || a.number - b.number;
};
