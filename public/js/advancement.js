// Advancement: which events send teams where, and where advanced teams went.
//
// An event's `advancesTo` names the event its teams advance to. Championships
// instead say "FIRST Championship & Premier Events" (`advancesToLabel`), so
// their teams are matched to the Worlds or Premier event they're registered
// for, once those rosters are published. Division events count as their
// parent event.

// Worlds' main listing is named "… - Finals Division"; as a destination it's
// just the FIRST World Championship.
export const shortName = (e) => e.name.replace(/\s*-\s*Finals Division$/i, "");

// Events a championship's "FIRST Championship & Premier Events" can mean.
const isBigEvent = (e) => e.category === "World Championship" || (e.category === "Premier" && /premier event/i.test(e.name));

const push = (map, key, value) => {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
};

export function indexAdvancement(events, { eventsByCode, teamsByNumber }) {
  const topEvent = (e) => (e?.division && eventsByCode.get(e.division)) || e;

  const feeders = new Map(); // event code -> events whose teams advance to it
  for (const e of events) if (e.advancesTo) push(feeders, e.advancesTo, e);

  const wentTo = new Map(); // "fromCode|team" -> [top-level events]
  const arrivals = new Map(); // top-level event code -> Map(team -> event it advanced from)
  for (const from of events) {
    if (!from.advanced?.length) continue;
    const after = from.end ?? from.start ?? "";
    for (const n of from.advanced) {
      const registered = (teamsByNumber.get(n)?.events ?? []).map((c) => topEvent(eventsByCode.get(c))).filter(Boolean);
      let went;
      if (from.advancesToLabel) {
        went = registered.filter((e) => isBigEvent(e) && e.teams?.length && (e.start ?? "") > after);
      } else {
        const next = topEvent(eventsByCode.get(from.advancesTo));
        went = next && registered.includes(next) ? [next] : [];
      }
      went = [...new Set(went)];
      wentTo.set(`${from.code}|${n}`, went);
      for (const e of went) {
        if (!arrivals.has(e.code)) arrivals.set(e.code, new Map());
        arrivals.get(e.code).set(n, from);
      }
    }
  }

  return {
    // Events whose teams advance to this one.
    feeders: (e) => feeders.get(e.code) ?? [],
    // The events a team that advanced from `from` is registered for.
    wentTo: (from, n) => wentTo.get(`${from.code}|${n}`) ?? [],
    // Teams on this event's roster that advanced to it: Map(team -> from).
    arrivalsAt(e) {
      const all = arrivals.get(topEvent(e).code);
      if (!all) return new Map();
      const roster = new Set(e.teams ?? []);
      return new Map([...all].filter(([n]) => roster.has(n)));
    },
  };
}
