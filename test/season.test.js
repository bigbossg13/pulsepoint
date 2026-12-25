import { test } from "node:test";
import assert from "node:assert/strict";
import { currentSeason } from "../lib/season.js";

test("a season starts in September", () => {
  assert.equal(currentSeason(new Date("2026-08-31T23:59:59Z")), 2025);
  assert.equal(currentSeason(new Date("2026-09-01T00:00:00Z")), 2026);
  assert.equal(currentSeason(new Date("2027-01-15T00:00:00Z")), 2026);
});
