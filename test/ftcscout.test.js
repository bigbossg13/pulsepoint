import assert from "node:assert/strict";
import { test } from "node:test";
import { inBatches, selection } from "../lib/ftcscout.js";

const schema = new Map([
  ["Team", new Map([["number", "Int"], ["name", "String"], ["location", "Location"], ["quickStats", "QuickStats"]])],
  ["Location", new Map([["city", "String"], ["state", "String"], ["country", "String"]])],
  ["QuickStats", new Map([["tot", "QuickStat"], ["count", "Int"]])],
  ["QuickStat", new Map([["value", "Float"], ["rank", "Int"]])],
]);

test("selection keeps only fields that exist in the schema", () => {
  const sel = selection(schema, "Team", [
    "number", "name", "city", ["location", ["venue", "city", "state"]],
    ["quickStats", [["tot", ["value", "rank"]], ["auto", ["value"]], "count"], "(season: 2025)"],
  ]);
  assert.equal(sel, "number name location { city state } quickStats(season: 2025) { tot { value rank } count }");
});

test("selection drops object fields whose sub-selection would be empty", () => {
  assert.equal(selection(schema, "Team", ["number", ["location", ["zip"]]]), "number");
});

test("inBatches keeps the batches that worked and reports the ones that failed", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const { results, failed } = await inBatches([1, 2, 3, 4, 5], 2, async (b) => {
      if (b.includes(3)) throw new Error("too many clients already");
      return b.map((n) => n * 10);
    });
    assert.deepEqual(results, [10, 20, 50]);
    assert.deepEqual(failed, [3, 4]);
  } finally {
    console.warn = warn;
  }
});

test("inBatches gives up after several failures in a row", async () => {
  const warn = console.warn;
  console.warn = () => {};
  let calls = 0;
  try {
    await assert.rejects(
      inBatches([1, 2, 3, 4, 5, 6], 1, async () => {
        calls++;
        throw new Error("down");
      }, { maxConsecutiveFailures: 3 }),
      /3 batches in a row failed/,
    );
    assert.equal(calls, 3);
  } finally {
    console.warn = warn;
  }
});
