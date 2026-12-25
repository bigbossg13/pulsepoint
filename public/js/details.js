// HTML for the details card (team, event or city) and the map tooltips; the
// other cards are in explore.js. Elements carry data attributes (data-team,
// data-event, data-star…), which app.js turns into actions.
import { COLOR_MODES, RATINGS, statusLabel } from "./config.js";
import { byDate, dateRange, esc, extLink, fmt, place, plural, safeUrl, seasonLabel, topShare } from "./format.js";
import { shortName } from "./advancement.js";
import { googleCalendarUrl } from "./calendar.js";
import { eventSaved, metric, rating, savedFirst, state, teamSaved } from "./state.js";
import { colorFor } from "./theme.js";

// PulseDash, the suite's pit display, opens straight onto an event (and team).
const PIT_DISPLAY = "https://bigbossg13.github.io/pulsedash/view/";
const pitDisplayUrl = (season, code, team) =>
  `${PIT_DISPLAY}?${new URLSearchParams({ season, event: code, ...(team ? { team } : {}) })}`;

const CLOSE_BTN = `<button type="button" class="icon-btn close" aria-label="Close"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>`;

export const teamName = (t) => t.name ?? `Team ${t.number}`;
const eventName = (code) => state.eventsByCode.get(code)?.name ?? code;
export const note = (text) => `<p class="sub">${text}</p>`;
const advancedTag = (text = "Advanced") => `<span class="adv-tag">${esc(text)}</span>`;
export const badge = (marker, html, cls = "none") => `<div class="rank-badge${cls ? ` ${cls}` : ""}">${marker}<span>${html}</span></div>`;
const noDataDot = () => `<i class="dot" style="background:${colorFor(-1)}"></i>`;

// The page's address for an event, for calendar entries.
export const eventUrl = (e) => `${location.origin}${location.pathname}#${new URLSearchParams({ season: state.season, event: e.code })}`;

const regionLink = (code) =>
  state.regions.has(code) ? `<dt>Region</dt><dd><a href="#" data-region="${esc(code)}">${esc(state.regions.get(code).name)}</a></dd>` : "";

const STAR = `<svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.7 5.8 6.3.8-4.6 4.4 1.2 6.3L12 17.2l-5.6 3.1 1.2-6.3L3 9.6l6.3-.8z"/></svg>`;
function starButton(kind, saved) {
  const label = saved ? "Remove from your teams and events" : `Save this ${kind}: pins it in the sidebar and marks it on the map`;
  return `<button type="button" class="icon-btn star" data-star="${kind}" aria-pressed="${saved}" aria-label="${label}" title="${label}">${STAR}</button>`;
}

// `star` is an optional button beside the close button.
export function head(eyebrow, title, sub, star = "") {
  return `
    <div class="head">
      <div>
        <span class="eyebrow">${esc(eyebrow)}</span>
        <h2>${esc(title)}</h2>
        <span class="sub">${esc(sub)}</span>
      </div>
      ${star}${CLOSE_BTN}
    </div>`;
}

export function notFound(what) {
  return `<div class="head"><div><h2>${what} not found</h2><span class="sub">It isn't in the ${seasonLabel(state.season)} data.</span></div>${CLOSE_BTN}</div>`;
}

// ---------------------------------------------------------------------------
// Tooltips

export function teamTooltip(t) {
  const ratings = Object.values(RATINGS)
    .filter((r) => r.of(t)?.tot)
    .map((r) => ` · ${r.label} ${fmt(r.of(t).tot.v)} (#${r.of(t).tot.r})`)
    .join("");
  const carried = t.lastSeasonOnly ? ` · ${seasonLabel(state.season - 1)} team` : "";
  return `<strong>${t.number}</strong> ${esc(t.name ?? "")}<br><span class="tip-meta">${esc(place(t))}${ratings}${carried}</span>`;
}

export function eventTooltip(e) {
  return `<strong>${esc(e.name)}</strong><br><span class="tip-meta">${esc(e.category)} · ${esc(dateRange(e))}</span>`;
}

// ---------------------------------------------------------------------------
// List rows

const MARK = `<span class="saved-mark" title="Saved">★</span> `;

// `extra` adds a line about the event's role for a team (e.g. "Advanced");
// `num` shows at the end of the row.
export function eventRow(e, extra = "", num = "") {
  const meta = `${esc(dateRange(e))} · ${esc(statusLabel(e.status))}`;
  return `<li data-event="${esc(e.code)}"><i class="diamond ${e.status}"></i><span class="main"><span>${eventSaved(e) ? MARK : ""}${esc(e.name)}</span><span class="meta ${e.status}">${meta}</span>${extra}</span>${num ? `<span class="num">${num}</span>` : ""}</li>`;
}

export function teamRow(t, extra = "") {
  const m = metric();
  const r = rating(t, m)?.tot;
  const meta = `${t.number}${r ? ` · ${RATINGS[m].label} rank #${r.r.toLocaleString()}` : ""}`;
  return `<li data-team="${t.number}"><i class="dot" style="background:${colorFor(COLOR_MODES[m].bucket(t, state.ctx))}"></i><span class="main"><span>${teamSaved(t) ? MARK : ""}${esc(teamName(t))}</span><span class="meta">${meta}</span>${extra}</span><span class="num">${r ? fmt(r.v) : ""}</span></li>`;
}

export const list = (rows, scroll = false) => `<ul class="list${scroll ? " scroll" : ""}">${rows.join("")}</ul>`;

// The sidebar's top-five list.
export function topTeamsList(teams, m) {
  return list(
    teams.map(
      (t) =>
        `<li data-team="${t.number}"><span class="main"><span>${esc(teamName(t))}</span><span class="meta">${t.number} · ${esc(place(t))}</span></span><span class="num">${fmt(rating(t, m).tot.v)}</span></li>`,
    ),
  );
}

// The mean of the current rating over the teams that have it.
export function average(teams) {
  const m = metric();
  const vals = teams.map((t) => rating(t, m)?.tot?.v).filter((v) => typeof v === "number");
  return vals.length ? { v: vals.reduce((a, b) => a + b, 0) / vals.length, n: vals.length, label: RATINGS[m].label } : null;
}

// ---------------------------------------------------------------------------
// Team

function rankBadge(t, m = metric()) {
  if (t.lastSeasonOnly) return lastSeasonBadge(t);
  const r = rating(t, m)?.tot?.r;
  if (!r) return badge(noDataDot(), "No matches played yet this season");
  const bucket = COLOR_MODES[m].bucket(t, state.ctx);
  const label = bucket >= 1 ? `<strong>${esc(COLOR_MODES[m].buckets[bucket])} worldwide</strong> · ` : "";
  return badge(
    `<i class="dot" style="background:${colorFor(bucket)}"></i>`,
    `${label}rank #${r.toLocaleString()} of ${state.ctx.ranked[m].toLocaleString()} by ${RATINGS[m].label}`,
    "",
  );
}

const lastSeasonLink = (t) => {
  const prev = state.season - 1;
  return state.seasons.includes(prev)
    ? ` <a href="#season=${prev}&team=${t.number}" data-season="${prev}" data-team="${t.number}">See its ${seasonLabel(prev)} season</a>`
    : "";
};

// How a team's standing compares with last season. Each season is a new game
// with its own scoring, so this compares world rank, not points.
function lastSeasonTrend(t) {
  const m = t.last?.[metric()] ? metric() : Object.keys(RATINGS).find((k) => t.last?.[k]);
  if (!m) return "";
  const { v, r, of } = t.last[m];
  const { label } = RATINGS[m];
  const was = topShare(r, of);
  const nowRank = rating(t, m)?.tot?.r;
  const now = nowRank && topShare(nowRank, state.ctx.ranked[m]);
  const change = !now
    ? `Finished ${seasonLabel(state.season - 1)} in the top ${was}`
    : now === was
      ? `Level with last season, in the top ${now}`
      : nowRank / state.ctx.ranked[m] < r / of
        ? `<i class="up">▲</i> Up from the top ${was} to the top ${now}`
        : `<i class="down">▼</i> Down from the top ${was} to the top ${now}`;
  const link = t.lastSeasonOnly ? "" : lastSeasonLink(t); // its badge has the link
  return `<p class="trend"><strong>${change} by ${label}</strong><span>In ${seasonLabel(state.season - 1)}: ${label} ${fmt(v)}, rank #${r.toLocaleString()} of ${of.toLocaleString()}.${link}</span></p>`;
}

// A team carried over from last season's list: its region hasn't started
// this season yet, so it isn't on a roster (or registered) for it yet.
function lastSeasonBadge(t) {
  const prev = state.season - 1;
  return badge(
    noDataDot(),
    `<strong>Competed in ${seasonLabel(prev)}</strong> · not on a ${seasonLabel(state.season)} roster yet. Shown until events in its region get going.${lastSeasonLink(t)}`,
  );
}

const statBox = (label, st, cls = "") =>
  `<div class="stat ${cls}"><span class="l">${label}</span><span class="v">${fmt(st?.v)}</span><span class="r">${st?.r ? `#${st.r.toLocaleString()}` : "–"}</span></div>`;

// One row of Total / Auto / Teleop / Endgame per rating the team has; the
// primary rating first.
function statGrids(t) {
  const m = metric();
  return [m, ...Object.keys(RATINGS).filter((k) => k !== m)]
    .filter((k) => rating(t, k)?.tot)
    .map((k, i) => {
      const s = rating(t, k);
      // Components a rating doesn't break out (EPA has no endgame in some
      // seasons) are left out; with three boxes the total spans the row.
      const parts = [["Auto", s.auto], ["Teleop", s.dc], ["Endgame", s.eg]].filter(([, st]) => st);
      const total = statBox(`Total ${RATINGS[k].label}`, s.tot, parts.length === 2 ? "wide" : "");
      return `<div class="stat-grid${i ? " compact" : ""}">${total}${parts.map(([l, st]) => statBox(l, st)).join("")}</div>`;
    })
    .join("");
}

export function teamDetails(t) {
  if (!t) return notFound("Team");
  const { season, adv } = state;
  const events = (t.events ?? []).map((c) => state.eventsByCode.get(c)).filter(Boolean).sort(byDate);
  // The event a pit display is useful for: one that's live, else the next one.
  const pitEvent = events.find((e) => e.status === "ongoing") ?? events.find((e) => e.status === "upcoming");
  const sub = [place(t) || "Location unknown", t.rookieYear && `Rookie year ${t.rookieYear}`].filter(Boolean).join(" · ");
  const extra = [
    t.school && `<dt>Organization</dt><dd>${esc(t.school)}</dd>`,
    t.robotName && `<dt>Robot</dt><dd>${esc(t.robotName)}</dd>`,
    regionLink(t.region),
  ].filter(Boolean);

  // Where the team advanced to from each event it advanced from.
  const advanced = (e) => e.advanced?.includes(t.number);
  const target = (e) => {
    const went = adv.wentTo(e, t.number);
    if (went.length) return went.map(shortName).join(", ");
    return e.advancesToLabel ?? (e.advancesTo ? eventName(e.advancesTo) : null);
  };
  const advNote = (e) => {
    if (!advanced(e)) return "";
    const unregistered = e.advancesToLabel && !adv.wentTo(e, t.number).length ? " · not registered at one yet" : "";
    return advancedTag(target(e) ? `Advanced to ${target(e)}${unregistered}` : "Advanced");
  };
  const advancedFrom = events.filter(advanced);
  const advBadge = advancedFrom.length
    ? badge(
        "",
        `<strong>Advanced ${advancedFrom.length === 1 ? "once" : `${advancedFrom.length} times`}</strong> · to ${esc(
          [...new Set(advancedFrom.map((e) => target(e) ?? "the next level"))].join(", "),
        )}`,
        "adv",
      )
    : "";

  return `
    ${head(`Team ${t.number}`, teamName(t), sub, starButton("team", teamSaved(t)))}
    ${rankBadge(t)}
    ${statGrids(t)}
    ${lastSeasonTrend(t)}
    ${advBadge}
    ${extra.length ? `<dl class="kv">${extra.join("")}</dl>` : ""}
    <h3>This season's events</h3>
    ${events.length ? list(events.map((e) => eventRow(e, advNote(e)))) : note("No events found yet.")}
    <div class="actions">
      <button type="button" class="btn wide outline" data-compare="${t.number}">Compare with other teams</button>
      ${pitEvent ? extLink("brand", pitDisplayUrl(season, pitEvent.code, t.number), `Pit display for ${pitEvent.name}`) : ""}
      ${extLink("primary", `https://ftcscout.org/teams/${t.number}?season=${season}`, "Open in FTCScout")}
      ${extLink("outline", `https://ftcscout.mmathijs.nl/teams/${t.number}?season=${season}`, "EPA")}
      ${extLink("outline", `https://ftc-events.firstinspires.org/${season}/team/${t.number}`, "FTC Events")}
      ${safeUrl(t.website) ? extLink("link", safeUrl(t.website), "Team website") : ""}
    </div>`;
}

// ---------------------------------------------------------------------------
// City

export function cityDetails(c) {
  if (!c) return notFound("City");
  const teams = [...c.teams].sort(savedFirst);
  const events = [...c.events].sort(byDate);
  const avg = average(teams);
  return `
    ${head(`City · ${seasonLabel(state.season)}`, c.city, [c.state, c.country].filter(Boolean).join(", "))}
    ${badge("", `<strong>${plural(teams.length, "team")} · ${plural(events.length, "event")}</strong>${avg ? ` · average ${avg.label} ${fmt(avg.v)}` : ""}`)}
    <button type="button" class="btn wide outline" data-near="${esc(c.key)}">Upcoming events near here</button>
    <h3>Teams (${teams.length})</h3>
    ${teams.length ? list(teams.map((t) => teamRow(t)), true) : note("No teams here this season.")}
    ${events.length ? `<h3>Events (${events.length})</h3>${list(events.map((e) => eventRow(e)))}` : ""}`;
}

// ---------------------------------------------------------------------------
// Event

// Where teams go from this event, and which events send teams here.
function advancementSection(e) {
  const { adv } = state;
  const parts = [];
  if (e.advancesTo || e.slots) {
    const next = state.eventsByCode.get(e.advancesTo);
    const where = next
      ? `<a href="#" data-event="${esc(next.code)}">${esc(e.advancesToLabel ?? next.name)}</a>`
      : esc(e.advancesToLabel ?? e.advancesTo ?? "the next level");
    const slots = e.slots ? plural(e.slots, "slot") : "Teams";
    const done = e.advanced?.length ? ` · ${e.advanced.length} advanced` : e.status === "completed" ? "" : " · not decided yet";
    parts.push(badge("", `<strong>${slots}</strong> advance to ${where}${done}`, "adv"));
    // For "FIRST Championship & Premier Events": where its teams registered.
    if (e.advancesToLabel && e.advanced?.length) {
      const counts = new Map();
      let none = 0;
      for (const n of e.advanced) {
        const went = adv.wentTo(e, n);
        if (!went.length) none++;
        for (const w of went) counts.set(w, (counts.get(w) ?? 0) + 1);
      }
      const rows = [...counts]
        .sort((a, b) => b[1] - a[1])
        .map(([w, k]) => `<li data-event="${esc(w.code)}"><i class="diamond ${w.status}"></i><span class="main"><span>${esc(shortName(w))}</span><span class="meta">${esc(dateRange(w))}</span></span><span class="num">${k}</span></li>`);
      parts.push(`<h3>Where its advancing teams registered</h3>
        ${rows.length ? list(rows) : ""}
        ${none ? note(`${none} not registered at the FIRST Championship or a Premier event${rows.length ? "" : " yet"}.`) : ""}`);
    }
  }
  // Teams here that advanced from another event, grouped by that event.
  const arrived = adv.arrivalsAt(e);
  if (arrived.size) {
    const bySource = new Map();
    for (const from of arrived.values()) bySource.set(from, (bySource.get(from) ?? 0) + 1);
    const sources = [...bySource].sort((a, b) => b[1] - a[1] || byDate(a[0], b[0]));
    parts.push(`<h3>Qualified here from (${plural(sources.length, "event")})</h3>
      ${list(sources.map(([f, k]) => eventRow(f, advancedTag(plural(k, "team")))), true)}
      ${note(`${arrived.size.toLocaleString()} of ${(e.teams ?? []).length.toLocaleString()} teams here advanced from another event.`)}`);
    return parts.join("");
  }
  const feeders = [...adv.feeders(e)].sort(byDate);
  if (feeders.length) {
    const arrivals = new Set(feeders.flatMap((f) => f.advanced ?? []));
    const tag = (f) => (f.advanced?.length ? advancedTag(`${f.advanced.length} advanced`) : f.slots ? advancedTag(`${f.slots} slots`) : "");
    parts.push(`<h3>Teams advance here from (${plural(feeders.length, "event")})</h3>
      ${list(feeders.map((f) => eventRow(f, tag(f))), true)}
      ${arrivals.size ? note(`${arrivals.size.toLocaleString()} teams have advanced here so far.`) : ""}`);
  }
  return parts.join("");
}

export function eventDetails(e) {
  if (!e) return notFound("Event");
  const { season } = state;
  const order = new Map((e.advanced ?? []).map((n, i) => [n, i]));
  // Starred teams first, then those that advanced, in order; then by rating.
  const teams = (e.teams ?? [])
    .map((n) => state.teamsByNumber.get(n) ?? { number: n })
    .sort((a, b) => teamSaved(b) - teamSaved(a) || (order.get(a.number) ?? 1e9) - (order.get(b.number) ?? 1e9) || savedFirst(a, b));
  const avg = average(teams);
  const arrived = state.adv.arrivalsAt(e);
  const location = [e.address, place(e)].filter(Boolean).join(", ") || (e.remote ? "Remote" : "TBA");
  const teamTag = (t) => {
    if (order.has(t.number)) return advancedTag();
    const from = arrived.get(t.number);
    return from ? advancedTag(`From ${from.name}`) : "";
  };
  const code = encodeURIComponent(e.code);
  return `
    ${head(`${e.category} · ${e.code}`, e.name, dateRange(e), starButton("event", eventSaved(e)))}
    ${badge(
      `<i class="diamond ${e.status}"></i>`,
      `<strong>${esc(statusLabel(e.status))}</strong>${avg ? ` · field average ${avg.label} ${fmt(avg.v)} (${avg.n} teams rated)` : ""}`,
    )}
    ${advancementSection(e)}
    <dl class="kv">
      ${e.venue ? `<dt>Venue</dt><dd>${esc(e.venue)}</dd>` : ""}
      <dt>Location</dt><dd>${esc(location)}</dd>
      ${e.type && e.type !== e.category ? `<dt>Type</dt><dd>${esc(e.type)}</dd>` : ""}
      ${regionLink(e.region)}
      ${e.league ? `<dt>League</dt><dd>${esc(e.league)}</dd>` : ""}
    </dl>
    <h3>Teams (${teams.length})</h3>
    ${teams.length ? list(teams.map((t) => teamRow(t, teamTag(t))), true) : note("Team list not published yet.")}
    <div class="actions">
      ${e.status !== "completed" ? extLink("brand", pitDisplayUrl(season, e.code), "Open the pit display") : ""}
      ${
        e.status === "upcoming" && e.start
          ? `<button type="button" class="btn outline" data-calendar="${esc(e.code)}">Add to calendar</button>${extLink("outline", googleCalendarUrl(e, eventUrl(e)), "Google Calendar")}`
          : ""
      }
      ${extLink("primary", `https://ftcscout.org/events/${season}/${code}`, "Open in FTCScout")}
      ${extLink("outline", `https://ftc-events.firstinspires.org/${season}/${code}`, "FTC Events")}
      ${safeUrl(e.liveStream) ? extLink("link", safeUrl(e.liveStream), "Watch the livestream") : ""}
      ${safeUrl(e.website) ? extLink("link", safeUrl(e.website), "Event website") : ""}
    </div>`;
}
