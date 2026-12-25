import { test } from "node:test";
import assert from "node:assert/strict";
import { indexAdvancement } from "../public/js/advancement.js";
import { resolveAdvancement } from "../lib/merge.js";

const LABEL = "FIRST Championship & Premier Events";

function index(events, teams) {
  return indexAdvancement(events, {
    eventsByCode: new Map(events.map((e) => [e.code, e])),
    teamsByNumber: new Map(teams.map((t) => [t.number, t])),
  });
}

test("follows advanced teams to the event they're registered for", () => {
  const q = { code: "Q", name: "Qualifier", advancesTo: "CMP", advanced: [1, 2], teams: [1, 2, 3] };
  const cmp = { code: "CMP", name: "Championship", teams: [1] };
  const adv = index([q, cmp], [{ number: 1, events: ["Q", "CMP"] }, { number: 2, events: ["Q"] }]);
  assert.deepEqual(adv.feeders(cmp), [q]);
  assert.deepEqual(adv.wentTo(q, 1), [cmp]);
  assert.deepEqual(adv.wentTo(q, 2), []);
  assert.deepEqual([...adv.arrivalsAt(cmp)], [[1, q]]);
});

test("matches a championship's teams to Worlds through its divisions, and only to later events", () => {
  const cmp = { code: "CMP", name: "Championship", end: "2026-03-01", advancesTo: "W", advancesToLabel: LABEL, advanced: [1, 2] };
  const worlds = { code: "W", name: "Worlds", category: "World Championship", start: "2026-04-29", teams: [1] };
  const division = { code: "W1", name: "Division", division: "W", category: "World Championship", start: "2026-04-29", teams: [1] };
  const early = { code: "P", name: "Early Premier Event", category: "Premier", start: "2026-01-01", teams: [2] };
  const adv = index([cmp, worlds, division, early], [{ number: 1, events: ["CMP", "W1"] }, { number: 2, events: ["CMP", "P"] }]);
  assert.deepEqual(adv.wentTo(cmp, 1), [worlds]);
  assert.deepEqual(adv.wentTo(cmp, 2), []);
  assert.deepEqual([...adv.arrivalsAt(division).keys()], [1]);
});

test("resolveAdvancement points the championship label at Worlds' main event", () => {
  const events = [
    { code: "Q", advancesTo: "CMP" },
    { code: "CMP", advancesTo: LABEL },
    { code: "X", advancesTo: "Somewhere else" },
    { code: "WORLD1", category: "World Championship" },
    { code: "WORLD", category: "World Championship" },
  ];
  resolveAdvancement(events);
  assert.deepEqual(events.slice(0, 3), [
    { code: "Q", advancesTo: "CMP" },
    { code: "CMP", advancesTo: "WORLD", advancesToLabel: LABEL },
    { code: "X", advancesToLabel: "Somewhere else" },
  ]);
});
