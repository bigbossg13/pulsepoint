// The app's state, shared by every view module. Only app.js changes it.
import { DEFAULT_CATEGORIES, RATINGS, STATUSES } from "./config.js";
import { indexAdvancement } from "./advancement.js";

export const state = {
  seasons: [],
  season: null,
  data: null,
  teamsByNumber: new Map(),
  eventsByCode: new Map(),
  cities: new Map(), // cityKey -> { key, city, state, country, teams, events }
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
  },
  selected: null, // { kind: "team" | "event" | "city", id }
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

// Swaps in a season's dataset and the indexes built from it.
export function setData(season, data) {
  const teamsByNumber = new Map(data.teams.map((t) => [t.number, t]));
  const eventsByCode = new Map(data.events.map((e) => [e.code, e]));
  Object.assign(state, {
    season,
    data,
    teamsByNumber,
    eventsByCode,
    cities: indexCities(data),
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
  return null;
}

// The rating lists and rank badges use: the one teams are colored by, else
// EPA when the season has it.
export const metric = () =>
  state.filters.colorBy in RATINGS ? state.filters.colorBy : state.ctx.ranked.epa ? "epa" : "opr";
export const rating = (t, m = metric()) => RATINGS[m].of(t);

// Best-ranked first by the current rating; unrated teams last.
export const byRank = (a, b) => {
  const m = metric();
  return (rating(a, m)?.tot?.r ?? Infinity) - (rating(b, m)?.tot?.r ?? Infinity) || a.number - b.number;
};
