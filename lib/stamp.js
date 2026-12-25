// Adds ?v=<version> to the site's own scripts and stylesheets, so browsers
// load every file of a new deploy together instead of mixing in cached ones.
// Libraries in vendor/ are left alone.

export const stampHtml = (html, version) =>
  html.replace(/\b(href|src)="((?!vendor\/|[a-z]+:|\/)[\w./-]+\.(?:css|js))"/g, `$1="$2?v=${version}"`);

// Relative imports: `from "./x.js"` and `import("./x.js")`.
export const stampModule = (js, version) => js.replace(/(\bfrom |\bimport\()"(\.{1,2}\/[\w./-]+\.js)"/g, `$1"$2?v=${version}"`);
