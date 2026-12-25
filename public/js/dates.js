// Dates as "YYYY-MM-DD" strings, the form the data uses, and the date filter.

export const isoDate = (d) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");

export function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Today where the event is, so one in Australia is "live" on its own Saturday.
export function todayIn(timeZone, now = new Date()) {
  try {
    const part = Object.fromEntries(
      new Intl.DateTimeFormat("en", { timeZone: timeZone || undefined, year: "numeric", month: "2-digit", day: "2-digit" })
        .formatToParts(now)
        .map((p) => [p.type, p.value]),
    );
    return `${part.year}-${part.month}-${part.day}`;
  } catch {
    return isoDate(now);
  }
}

export const DATE_PRESETS = [
  ["any", "Any"],
  ["weekend", "Weekend"],
  ["30days", "30 days"],
  ["custom", "Custom"],
];

const ISO = /^\d{4}-\d{2}-\d{2}$/;

// The [from, to] a date filter covers, either end "" when open.
export function dateSpan({ preset, from = "", to = "" }, today = isoDate(new Date())) {
  if (preset === "weekend") {
    // This Saturday and Sunday; on a Sunday, the weekend under way.
    const day = new Date(`${today}T00:00:00Z`).getUTCDay();
    const saturday = addDays(today, day === 0 ? -1 : 6 - day);
    return [saturday, addDays(saturday, 1)];
  }
  if (preset === "30days") return [today, addDays(today, 30)];
  if (preset === "custom") return from && to && from > to ? [to, from] : [from, to];
  return ["", ""];
}

// Whether any day of the event falls in the span. Undated events only match
// an open one.
export function inSpan(e, [from, to]) {
  if (!from && !to) return true;
  if (!e.start) return false;
  return (!to || e.start <= to) && (!from || (e.end || e.start) >= from);
}

// The date filter in the URL: "weekend", "30days" or "2026-12-01..2026-12-31".
export function writeDates({ preset, from, to }) {
  if (preset === "any") return "";
  if (preset === "custom") return from || to ? `${from}..${to}` : "";
  return preset;
}
export function readDates(text) {
  if (text === "weekend" || text === "30days") return { preset: text, from: "", to: "" };
  const [from, to] = (text ?? "").split("..").map((d) => (ISO.test(d) ? d : ""));
  return from || to ? { preset: "custom", from: from ?? "", to: to ?? "" } : { preset: "any", from: "", to: "" };
}
