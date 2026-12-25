// What the map can filter and color by.

export const STATUSES = [
  ["upcoming", "Upcoming"],
  ["ongoing", "Live now"],
  ["completed", "Completed"],
];
const STATUS_LABELS = Object.fromEntries(STATUSES);
export const statusLabel = (s) => STATUS_LABELS[s] ?? s;

export const CATEGORIES = [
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
export const DEFAULT_CATEGORIES = CATEGORIES.filter((c) => c !== "Other");

// Ratings a team can be ranked by: FTCScout's OPR, and EPA from the
// ftcscout.mmathijs.nl mirror. Each is { tot, auto, dc, eg: { v, r }, count }.
export const RATINGS = {
  epa: { label: "EPA", of: (t) => t.epa, about: "the points a team typically adds to a match" },
  opr: { label: "OPR", of: (t) => t.stats, about: "a similar estimate, worked out from alliance scores" },
};

export function rankBucket(rank, ranked) {
  if (!rank || !ranked) return -1;
  const p = rank / ranked;
  if (p <= 0.01) return 5;
  if (p <= 0.05) return 4;
  if (p <= 0.1) return 3;
  if (p <= 0.25) return 2;
  if (p <= 0.5) return 1;
  return 0;
}

// Discrete buckets keep the legend readable; index 0 = lowest. `short` labels
// fit the narrow legend, with the unit said once in `legendTitle`. `ctx` is
// { season, ranked: { epa, opr } } (how many teams each rating ranks).
const rankMode = (key) => ({
  label: RATINGS[key].label,
  about: `${RATINGS[key].label}: ${RATINGS[key].about}.`,
  title: `Season ${RATINGS[key].label}, world rank`,
  buckets: ["Bottom 50%", "Top 50%", "Top 25%", "Top 10%", "Top 5%", "Top 1%"],
  short: ["<50%", "50%", "25%", "10%", "5%", "1%"],
  legendTitle: `${RATINGS[key].label} world rank, top %`,
  none: "No matches yet",
  bucket: (team, ctx) => rankBucket(RATINGS[key].of(team)?.tot?.r, ctx.ranked[key]),
});

export const COLOR_MODES = {
  epa: rankMode("epa"),
  opr: rankMode("opr"),
  rookie: {
    label: "Experience",
    title: "Team experience",
    buckets: ["10+ seasons", "6–9 seasons", "3–5 seasons", "2 seasons", "", "Rookie"],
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
    label: "Plain",
    title: "Teams",
    buckets: ["", "", "Team", "", "", ""],
    none: null,
    bucket: () => 2,
  },
};
