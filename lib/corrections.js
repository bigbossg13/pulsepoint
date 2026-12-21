// Hand-kept fixes for typos in the official listings (data/corrections.json),
// e.g. an event in Raleigh, NC listed with state "ND" lands in Raleigh, North
// Dakota. Fields starting with "_" are notes and are never copied.
export function applyCorrections(items, table, season, idOf) {
  const fixes = table?.[season];
  if (!fixes) return [];
  const applied = [];
  for (const item of items) {
    const fix = fixes[idOf(item)];
    if (!fix) continue;
    for (const [field, value] of Object.entries(fix)) if (!field.startsWith("_")) item[field] = value;
    applied.push(idOf(item));
  }
  return applied;
}
