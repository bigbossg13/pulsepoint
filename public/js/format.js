// Formatting and small DOM-free helpers shared by the views.

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const fmt = (n, d = 1) => (typeof n === "number" ? n.toFixed(d) : "–");

// "3 teams", "1 event".
export const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

export const place = (o) => [o.city, o.state, o.country].filter(Boolean).join(", ");

export const seasonLabel = (s) => `${s}–${String(s + 1).slice(-2)}`;

export function dateRange(e) {
  if (!e.start) return "Date TBA";
  const opts = { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" };
  const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, opts);
  return !e.end || e.end === e.start ? day(e.start) : `${day(e.start)} – ${day(e.end)}`;
}

// A rank as a share of the field: 92 of 8,308 is the top "1.1%".
export function topShare(rank, of) {
  const pct = (rank / of) * 100;
  return `${pct >= 10 ? Math.round(pct) : Math.max(0.1, pct).toFixed(1)}%`;
}

// Sorts events by start date, undated ones first.
export const byDate = (a, b) => (a.start ?? "").localeCompare(b.start ?? "");

// A link from the listings, or null when it isn't an http(s) URL.
export function safeUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

// A button-styled link that opens in a new tab.
export const extLink = (cls, href, text) =>
  `<a class="btn ${cls}" href="${esc(href)}" target="_blank" rel="noopener">${esc(text)} ↗</a>`;
