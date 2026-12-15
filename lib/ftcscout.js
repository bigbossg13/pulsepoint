// Client for the FTCScout GraphQL API (https://ftcscout.org/api).
// Supplies team info, season stats (OPR-based quick stats), event status and
// which teams attended which events.
//
// Queries are built against the live schema (via introspection) so fields
// that FTCScout renames or removes are skipped instead of failing the build.
import { fetchJson, sleep } from "./http.js";

export const FTCSCOUT_URL = process.env.FTCSCOUT_URL || "https://api.ftcscout.org/graphql";

// Errors FTCScout returns when it is overloaded ("too many clients" is its
// database running out of connections). Worth retrying after a pause.
const TRANSIENT = /too many clients|timeout|timed out|connection|ECONNRESET|temporar/i;

export async function gql(query, variables = {}, { retries = 3, retryDelayMs = 2000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const json = await fetchJson(FTCSCOUT_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "pulsepoint-map" },
      body: JSON.stringify({ query, variables }),
    });
    if (!json.errors?.length) return json.data;
    const messages = [...new Set(json.errors.map((e) => e.message))];
    const err = new Error(`FTCScout GraphQL error: ${messages.join("; ")}`);
    if (attempt >= retries || !messages.some((m) => TRANSIENT.test(m))) throw err;
    await sleep(retryDelayMs * 2 ** attempt);
  }
}

// Runs `run` over `items` in batches. A batch that still fails after gql's
// retries is skipped and its items reported in `failed`, so one bad batch
// doesn't cost the whole season. Several failures in a row mean FTCScout is
// down; stop instead of hammering it.
export async function inBatches(items, size, run, { onProgress, maxConsecutiveFailures = 5, pauseMs = 0 } = {}) {
  const results = [];
  const failed = [];
  let streak = 0;
  for (let i = 0; i < items.length; i += size) {
    const batch = items.slice(i, i + size);
    try {
      results.push(...(await run(batch)));
      streak = 0;
    } catch (err) {
      failed.push(...batch);
      console.warn(`FTCScout: batch of ${batch.length} failed: ${err.message}`);
      if (++streak >= maxConsecutiveFailures) {
        throw new Error(`FTCScout: ${streak} batches in a row failed, giving up (${err.message})`);
      }
    }
    onProgress?.(Math.min(i + size, items.length), items.length);
    if (pauseMs && i + size < items.length) await sleep(pauseMs);
  }
  return { results, failed };
}

const INTROSPECTION = `{ __schema { types { name fields { name type { name ofType { name ofType { name ofType { name } } } } } } } }`;

const namedType = (t) => (t ? t.name ?? namedType(t.ofType) : null);

// typeName -> Map(fieldName -> named type of that field)
export async function loadSchema() {
  const data = await gql(INTROSPECTION);
  const schema = new Map();
  for (const type of data.__schema.types) {
    if (type.fields) schema.set(type.name, new Map(type.fields.map((f) => [f.name, namedType(f.type)])));
  }
  return schema;
}

// Builds a selection set containing only the wanted fields that exist.
// `spec` entries are field names, or [name, subSpec, args?] for object fields.
export function selection(schema, typeName, spec) {
  const fields = schema.get(typeName);
  if (!fields) return "";
  const parts = [];
  for (const entry of spec) {
    const [name, sub, args = ""] = Array.isArray(entry) ? entry : [entry];
    if (!fields.has(name)) continue;
    if (!sub) {
      parts.push(name);
      continue;
    }
    const inner = selection(schema, fields.get(name), sub);
    if (inner) parts.push(`${name}${args} { ${inner} }`);
  }
  return parts.join(" ");
}

const LOCATION = ["venue", "city", "state", "country"];

const EVENT_SPEC = [
  "season", "code", "name", "type", "regionCode", "leagueCode", "divisionCode",
  "address", ["location", LOCATION], "city", "state", "country",
  "start", "end", "timezone", "website", "liveStreamURL",
  "remote", "hybrid", "started", "ongoing", "finished",
  ["teams", ["teamNumber"]],
];

const STAT = ["value", "rank"];
const TEAM_SPEC = (season) => [
  "number", "name", "schoolName", "rookieYear", "website",
  ["location", LOCATION], "city", "state", "country",
  ["quickStats", [["tot", STAT], ["auto", STAT], ["dc", STAT], ["eg", STAT], "count"], `(season: ${Number(season)})`],
];

let schemaPromise;
const getSchema = () => (schemaPromise ??= loadSchema());

// Events come in one request, but their team rosters are fetched separately in
// batches: asking for every roster in one query takes FTCScout over a minute
// and times out. Events whose roster couldn't be fetched have no `teams`.
export async function fetchEvents(season, { batchSize = 50, onProgress } = {}) {
  const schema = await getSchema();
  const fields = selection(schema, "Event", EVENT_SPEC.filter((f) => !Array.isArray(f) || f[0] !== "teams"));
  const data = await gql(`query ($season: Int!) { eventsSearch(season: $season) { ${fields} } }`, { season });
  const events = data.eventsSearch ?? [];
  const roster = selection(schema, "Event", [["teams", ["teamNumber"]]]);
  if (!roster || !schema.get("Query")?.has("eventByCode")) return events;

  const rosterQuery = (codes) =>
    `{ ${codes.map((c, i) => `e${i}: eventByCode(season: ${Number(season)}, code: ${JSON.stringify(c)}) { code ${roster} }`).join("\n")} }`;
  let results = [];
  try {
    const codes = events.map((e) => e.code);
    ({ results } = await inBatches(codes, batchSize, async (b) => Object.values(await gql(rosterQuery(b))).filter(Boolean), { onProgress }));
  } catch (err) {
    console.warn(`${err.message}; keeping events without rosters`);
  }
  const rosters = new Map(results.map((e) => [e.code, e.teams ?? []]));
  for (const e of events) if (rosters.has(e.code)) e.teams = rosters.get(e.code);
  return events;
}

// Fetches teams in batches of aliased teamByNumber lookups. Batches stay small:
// each team's quickStats is its own database query on FTCScout's side, and
// 100 at once exhausts its connection pool ("too many clients already").
// Requests are spaced out to stay under FTCScout's rate limit, and batches
// that still fail get one more try after a pause.
// Returns the teams fetched and the numbers that couldn't be.
export async function fetchTeams(season, numbers, { batchSize = 30, pauseMs = 200, retryPauseMs = 30_000, onProgress } = {}) {
  const schema = await getSchema();
  const fields = selection(schema, "Team", TEAM_SPEC(season));
  const run = async (batch) => {
    const query = `{ ${batch.map((n) => `t${n}: teamByNumber(number: ${Number(n)}) { ${fields} }`).join("\n")} }`;
    return Object.values(await gql(query)).filter(Boolean);
  };
  const first = await inBatches(numbers, batchSize, run, { onProgress, pauseMs });
  if (!first.failed.length) return { teams: first.results, failed: [] };
  console.warn(`FTCScout: retrying ${first.failed.length} teams after a pause`);
  await sleep(retryPauseMs);
  const second = await inBatches(first.failed, batchSize, run, { pauseMs: pauseMs * 5 });
  return { teams: [...first.results, ...second.results], failed: second.failed };
}
