// Stamps asset URLs in public/ with a version (see lib/stamp.js). Run on
// deploy only, since it edits the files in place:
//   node scripts/stamp-assets.js <version>
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stampHtml, stampModule } from "../lib/stamp.js";

const version = process.argv[2];
if (!version) throw new Error("Usage: node scripts/stamp-assets.js <version>");

const site = fileURLToPath(new URL("../public/", import.meta.url));
const edit = (file, stamp) => writeFileSync(site + file, stamp(readFileSync(site + file, "utf8"), version));

edit("index.html", stampHtml);
edit("app.js", stampModule);
for (const file of readdirSync(`${site}js`)) edit(`js/${file}`, stampModule);
