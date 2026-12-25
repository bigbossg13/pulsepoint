import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { stampHtml, stampModule } from "../lib/stamp.js";

const site = new URL("../public/", import.meta.url);
const read = (file) => readFileSync(new URL(file, site), "utf8");

test("stamps every stylesheet and script of the site, not libraries or other sites", () => {
  const html = stampHtml(read("index.html"), "abc");
  for (const file of ["styles.css", "pulse-tokens.css", "app.js"]) assert.ok(html.includes(`"${file}?v=abc"`), file);
  assert.equal(html.match(/\?v=abc/g).length, 3);
});

test("stamps every import between the site's modules", () => {
  for (const file of ["app.js", ...readdirSync(new URL("js/", site)).map((f) => `js/${f}`)]) {
    const js = read(file);
    const imports = js.match(/["'`]\.{1,2}\/[^"'`]+\.js["'`]/g) ?? [];
    assert.equal((stampModule(js, "abc").match(/\?v=abc/g) ?? []).length, imports.length, file);
  }
  assert.equal(stampModule('await import("./js/globe.js")', "1"), 'await import("./js/globe.js?v=1")');
});
