// Client for the FTCScout mirror at ftcscout.mmathijs.nl, which adds EPA
// ratings and advancement (which teams advance from an event, and to which
// event) to FTCScout's API.
//
// Its rules (https://ftcscout.mmathijs.nl/llms.txt): one request at a time, at
// most about one per second, ask for whole sets instead of single items, honor
// 429 Retry-After, and send an identifying User-Agent. So events are fetched
// 50 per query (about 145k of the 600k query cost limit), with each event's
// teams and their season EPA, rather than team by team.
import { fetchJson } from "./http.js";
import { inBatches } from "./ftcscout.js";

export const EPA_URL = process.env.EPA_URL || "https://ftcscout-api.mmathijs.nl/graphql";
const USER_AGENT = process.env.EPA_USER_AGENT || "pulsepoint-ftc-map (https://github.com/bigbossg13/pulsepoint)";

async function gql(query) {
  // At most two retries after a server error, as the mirror asks.
  const json = await fetchJson(EPA_URL, {
    method: "POST",
    retries: 2,
    headers: { "content-type": "application/json", "user-agent": USER_AGENT },
    body: JSON.stringify({ query }),
  });
  if (json.errors?.length) {
    throw new Error(`EPA API error: ${[...new Set(json.errors.map((e) => e.message))].join("; ")}`);
  }
  return json.data;
}

const STAT = "epa rank";
const eventQuery = (season, code, i) =>
  `e${i}: eventByCode(season: ${Number(season)}, code: ${JSON.stringify(code)}) {
    code
    advancementInfo { advancementSlots advancesTo }
    advancement { teamNumber advanced advancementRank }
    teams { teamNumber team { epaGroup(season: ${Number(season)}) {
      total { ${STAT} matchesPlayed } auto { ${STAT} } dc { ${STAT} } eg { ${STAT} }
    } } }
  }`;

const stat = (s) => (s ? { v: Math.round(s.epa * 100) / 100, r: s.rank } : null);

// Returns { events: Map(code -> { advancesTo, slots, advanced: [team numbers
// in advancement order] }), teams: Map(number -> epa), failed: [codes] }.
export async function fetchEpa(season, codes, { batchSize = 50, pauseMs = 1100, onProgress } = {}) {
  const { results, failed } = await inBatches(
    codes,
    batchSize,
    async (batch) => {
      const data = await gql(`{ ${batch.map((c, i) => eventQuery(season, c, i)).join("\n")} }`);
      return Object.values(data).filter(Boolean);
    },
    { pauseMs, onProgress },
  );
  const events = new Map();
  const teams = new Map();
  for (const e of results) collectEvent(e, events, teams);
  return { events, teams, failed };
}

function collectEvent(e, events, teams) {
  const info = e.advancementInfo ?? {};
  const advanced = (e.advancement ?? [])
    .filter((a) => a.advanced)
    .sort((a, b) => (a.advancementRank ?? Infinity) - (b.advancementRank ?? Infinity))
    .map((a) => a.teamNumber);
  events.set(e.code, { advancesTo: info.advancesTo ?? null, slots: info.advancementSlots ?? null, advanced });
  for (const { teamNumber, team } of e.teams ?? []) {
    const g = team?.epaGroup;
    if (!g?.total || teams.has(teamNumber)) continue;
    teams.set(teamNumber, {
      tot: stat(g.total),
      auto: stat(g.auto),
      dc: stat(g.dc),
      eg: stat(g.eg),
      count: g.total.matchesPlayed ?? null,
    });
  }
}

