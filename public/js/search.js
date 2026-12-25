// The search boxes: teams by number or name, cities, and events.
import { esc, place, plural, seasonLabel } from "./format.js";
import { state } from "./state.js";

// Up to 10 matches, best first: exact team number, number prefix, team
// name; then cities (from two letters), then events by name or code.
export function search(q) {
  const out = [];
  const isNum = /^\d+$/.test(q);
  for (const t of state.data.teams) {
    const num = String(t.number);
    const score = num === q ? 0 : isNum && num.startsWith(q) ? 1 : t.name?.toLowerCase().includes(q) ? 2 : -1;
    if (score >= 0) out.push({ score, type: "team", id: t.number, label: `${t.number} ${t.name ?? ""}`, kind: place(t) || "Team" });
  }
  if (!isNum && q.length >= 2) {
    for (const c of state.cities.values()) {
      const name = c.city.toLowerCase();
      const score = name === q ? 0.5 : name.startsWith(q) ? 1.5 : name.includes(q) ? 2.5 : -1;
      if (score < 0 || !c.teams.length) continue;
      out.push({ score, type: "city", id: c.key, label: place(c), kind: `City · ${plural(c.teams.length, "team")}` });
    }
  }
  for (const e of state.data.events) {
    const hit = e.name?.toLowerCase().includes(q) || e.code.toLowerCase() === q;
    if (hit) out.push({ score: 3, type: "event", id: e.code, label: e.name, kind: `Event · ${e.start ?? "TBA"}` });
  }
  return out.sort((a, b) => a.score - b.score || String(a.label).localeCompare(String(b.label))).slice(0, 10);
}

// Wires a search box to its results list. `onPick(type, id)` selects a
// result; `onSeason(season)` switches seasons when nothing matches here (a
// team number missing from this season often competed in another one).
export function setupSearch(input, list, { onPick, onSeason }) {
  let results = [];
  let active = -1;
  let query = "";

  const otherSeasons = () => state.seasons.filter((s) => s !== state.season);
  const run = () => {
    query = input.value.trim();
    results = query ? search(query.toLowerCase()) : [];
    active = results.length ? 0 : -1;
    draw();
  };
  const clear = () => {
    query = "";
    results = [];
    draw();
  };
  const draw = () => {
    list.hidden = !query;
    if (results.length) {
      list.innerHTML = results
        .map(
          (r, i) =>
            `<li role="option" aria-selected="${i === active}" data-i="${i}"><span>${esc(r.label)}</span><span class="kind">${esc(r.kind)}</span></li>`,
        )
        .join("");
      return;
    }
    const alt = otherSeasons()
      .map((s) => `<li role="option" class="alt" data-season="${s}" aria-selected="false">Search ${seasonLabel(s)} instead</li>`)
      .join("");
    list.innerHTML = `<li class="empty" role="option" aria-disabled="true" aria-selected="false"><strong>No team, city or event matches “${esc(
      query,
    )}”</strong> in ${seasonLabel(state.season)}. Check the number, or try a team name or city.</li>${alt}`;
  };
  const choose = (r) => {
    if (!r) return;
    input.value = "";
    clear();
    onPick(r.type, r.id);
  };
  const trySeason = async (season) => {
    await onSeason(season);
    run();
    input.focus();
  };

  input.addEventListener("input", run);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!results.length) return;
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
      draw();
    } else if (e.key === "Enter") {
      if (results.length) choose(results[active]);
      else if (query && otherSeasons().length) trySeason(otherSeasons()[0]);
    } else if (e.key === "Escape") {
      clear();
    }
  });
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest("[data-i], [data-season]");
    if (!li) return;
    e.preventDefault();
    if (li.dataset.season) trySeason(Number(li.dataset.season));
    else choose(results[Number(li.dataset.i)]);
  });
  input.addEventListener("focus", () => query && draw());
  input.addEventListener("blur", () => setTimeout(() => (list.hidden = true), 100));
}
