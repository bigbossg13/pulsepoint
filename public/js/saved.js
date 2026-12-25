// Starred teams and events, kept in this browser. A team stays starred from
// season to season; an event belongs to one.
import { prefs } from "./theme.js";

const load = () => {
  try {
    const { teams, events } = JSON.parse(prefs.get("saved")) ?? {};
    return { team: new Set(teams), event: new Set(events) };
  } catch {
    return { team: new Set(), event: new Set() };
  }
};
const saved = load();
const eventKey = (season, code) => `${season}:${code}`;
const keyOf = (kind, id, season) => (kind === "event" ? eventKey(season, id) : id);

export const isSaved = (kind, id, season) => saved[kind].has(keyOf(kind, id, season));

export function toggleSaved(kind, id, season) {
  const key = keyOf(kind, id, season);
  if (!saved[kind].delete(key)) saved[kind].add(key);
  prefs.set("saved", JSON.stringify({ teams: [...saved.team], events: [...saved.event] }));
}

export const savedTeams = () => [...saved.team];
export const savedEvents = (season) =>
  [...saved.event].filter((k) => k.startsWith(`${season}:`)).map((k) => k.slice(String(season).length + 1));
