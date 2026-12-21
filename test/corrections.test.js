import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyCorrections } from "../lib/corrections.js";

test("applies a season's fixes by id and skips notes", () => {
  const events = [{ code: "USARLRAN", city: "Raleigh", state: "ND" }, { code: "OTHER", state: "TX" }];
  const table = { 2026: { USARLRAN: { state: "NC", _why: "typo" } } };
  assert.deepEqual(applyCorrections(events, table, 2026, (e) => e.code), ["USARLRAN"]);
  assert.deepEqual(events, [{ code: "USARLRAN", city: "Raleigh", state: "NC" }, { code: "OTHER", state: "TX" }]);
});

test("leaves other seasons and a missing table alone", () => {
  const events = [{ code: "USARLRAN", state: "ND" }];
  assert.deepEqual(applyCorrections(events, { 2026: { USARLRAN: { state: "NC" } } }, 2025, (e) => e.code), []);
  assert.deepEqual(applyCorrections(events, undefined, 2026, (e) => e.code), []);
  assert.equal(events[0].state, "ND");
});

test("the shipped corrections file parses and fixes the Raleigh scrimmage", () => {
  const corrections = JSON.parse(readFileSync(new URL("../data/corrections.json", import.meta.url)));
  const ev = { code: "USARLRAN", state: "ND" };
  applyCorrections([ev], corrections.events, 2026, (e) => e.code);
  assert.equal(ev.state, "NC");
});
