// Events as calendar entries: an .ics file, or a prefilled Google Calendar page.
// FTC listings only give dates, so entries are all-day.
import { addDays } from "./dates.js";
import { place } from "./format.js";

const compact = (iso) => iso.replaceAll("-", "");
const where = (e) => [e.venue, e.address, place(e)].filter(Boolean).join(", ");
// Calendars take the end of an all-day event as the day after its last.
const span = (e) => [compact(e.start), compact(addDays(e.end || e.start, 1))];

const escapeText = (s) => String(s).replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, "\\n");

// Lines longer than 75 bytes continue on the next, after a space.
function fold(line) {
  const bytes = new TextEncoder();
  const out = [];
  let current = "";
  let size = 0;
  for (const ch of line) {
    const n = bytes.encode(ch).length;
    if (size + n > 74) {
      out.push(current);
      current = "";
      size = 0;
    }
    current += ch;
    size += n;
  }
  return [...out, current].join("\r\n ");
}

export function icsFile(e, season, url, now = new Date()) {
  const [start, end] = span(e);
  return (
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//PulsePoint//FTC events//EN",
      "BEGIN:VEVENT",
      `UID:${season}-${e.code}@pulsepoint`,
      `DTSTAMP:${now.toISOString().replace(/[-:]|\.\d+/g, "")}`,
      `DTSTART;VALUE=DATE:${start}`,
      `DTEND;VALUE=DATE:${end}`,
      `SUMMARY:${escapeText(e.name)}`,
      ...(where(e) ? [`LOCATION:${escapeText(where(e))}`] : []),
      `URL:${url}`,
      "END:VEVENT",
      "END:VCALENDAR",
    ]
      .map(fold)
      .join("\r\n") + "\r\n"
  );
}

export function googleCalendarUrl(e, url) {
  return `https://calendar.google.com/calendar/render?${new URLSearchParams({
    action: "TEMPLATE",
    text: e.name,
    dates: span(e).join("/"),
    location: where(e),
    details: url,
  })}`;
}
