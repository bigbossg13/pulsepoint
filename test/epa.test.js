import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";

let server;
let fetchEpa;
const bodies = [];

const event = (code, extra = {}) => ({
  code,
  advancementInfo: { advancementSlots: 2, advancesTo: "CMP" },
  advancement: [
    { teamNumber: 3, advanced: true, advancementRank: 2 },
    { teamNumber: 1, advanced: false, advancementRank: null },
    { teamNumber: 2, advanced: true, advancementRank: 1 },
  ],
  teams: [
    { teamNumber: 1, team: { epaGroup: { total: { epa: 10.123, rank: 30, matchesPlayed: 5 }, auto: null, dc: { epa: 8, rank: 31 }, eg: null } } },
    { teamNumber: 2, team: { epaGroup: { total: { epa: 50, rank: 1, matchesPlayed: 5 }, auto: { epa: 20, rank: 1 }, dc: null, eg: null } } },
    { teamNumber: 3, team: { epaGroup: null } },
  ],
  ...extra,
});

before(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    bodies.push({ body, ua: req.headers["user-agent"] });
    res.setHeader("content-type", "application/json");
    if (body.includes("BROKEN")) return res.end(JSON.stringify({ errors: [{ message: "query too costly" }] }));
    res.end(JSON.stringify({ data: { e0: event("QUAL"), e1: null } }));
  });
  await new Promise((r) => server.listen(0, r));
  process.env.EPA_URL = `http://127.0.0.1:${server.address().port}/graphql`;
  ({ fetchEpa } = await import("../lib/epa.js"));
});

after(() => server.close());

test("fetchEpa reads advancement in order and each team's season EPA", async () => {
  const { events, teams, failed } = await fetchEpa(2025, ["QUAL", "GONE"], { pauseMs: 0 });
  assert.deepEqual(failed, []);
  assert.deepEqual(events.get("QUAL"), { advancesTo: "CMP", slots: 2, advanced: [2, 3] });
  assert.equal(events.has("GONE"), false);
  assert.deepEqual(teams.get(1), { tot: { v: 10.12, r: 30 }, auto: null, dc: { v: 8, r: 31 }, eg: null, count: 5 });
  assert.equal(teams.has(3), false);
  assert.match(bodies.at(-1).ua, /pulsepoint/);
});

test("fetchEpa reports the events of a failed batch", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const { failed } = await fetchEpa(2025, ["BROKEN"], { pauseMs: 0 });
    assert.deepEqual(failed, ["BROKEN"]);
  } finally {
    console.warn = warn;
  }
});
