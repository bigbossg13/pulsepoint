// FIRST's regions: what their codes mean, and each one's teams and events.

const NAMES = {
  CMPIC: "Other countries",
  ECB: "Eastern Caribbean",
  GB: "United Kingdom",
  HKG: "Hong Kong",
  IND: "Indonesia",
  NL: "Benelux",
  ONADOD: "Military and Diplomatic",
  TW: "Chinese Taipei",
  USARL: "Adventist Robotics League",
  USCALA: "Los Angeles",
  USCALS: "Los Angeles Unified School District",
  USCANO: "Northern California",
  USCASD: "San Diego",
  USCHS: "Chesapeake (DC, Maryland, Virginia)",
  USFCT: "Four Corners Tribal",
  USGA: "Georgia, USA",
  USMOKS: "Missouri & Kansas",
  USNYEX: "New York (Excelsior)",
  USNYLI: "New York (Long Island)",
  USNYNY: "New York City",
  USTX: "Texas",
  USTXCE: "Texas (Central)",
  USTXHO: "Texas (Houston)",
  USTXNO: "Texas (North)",
  USTXSO: "Texas (South)",
  USTXWP: "Texas (West & Panhandle)",
};

const US_STATES =
  "AL Alabama,AK Alaska,AR Arkansas,AZ Arizona,CO Colorado,CT Connecticut,DE Delaware,FL Florida,HI Hawaii,IA Iowa,ID Idaho,IL Illinois,IN Indiana,KY Kentucky,LA Louisiana,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MT Montana,NC North Carolina,ND North Dakota,NE Nebraska,NH New Hampshire,NJ New Jersey,NM New Mexico,NV Nevada,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,PR Puerto Rico,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,UT Utah,VT Vermont,WA Washington,WI Wisconsin,WV West Virginia,WY Wyoming";
for (const s of US_STATES.split(",")) NAMES[`US${s.slice(0, 2)}`] = s.slice(3);
const CANADA = "AB Alberta,BC British Columbia,NL Newfoundland and Labrador,ON Ontario,QC Québec";
for (const s of CANADA.split(",")) NAMES[`CA${s.slice(0, 2)}`] = s.slice(3);

const countries = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

// Most other codes are a country's.
export function regionName(code) {
  if (NAMES[code]) return NAMES[code];
  return (/^[A-Z]{2}$/.test(code) && countries.of(code)) || `Region ${code}`;
}

// code -> { code, name, teams, events }, for every region with teams.
export function indexRegions({ teams, events }) {
  const regions = new Map();
  for (const t of teams) {
    if (!t.region) continue;
    if (!regions.has(t.region)) regions.set(t.region, { code: t.region, name: regionName(t.region), teams: [], events: [] });
    regions.get(t.region).teams.push(t);
  }
  for (const e of events) regions.get(e.region)?.events.push(e);
  return regions;
}

// How a region's teams move up: its championships' spots beyond the region,
// and how many teams have advanced so far from its other events.
export function regionAdvancement(events) {
  const championships = events.filter((e) => e.category === "Championship" && !e.division);
  const others = events.filter((e) => !championships.includes(e));
  const sum = (list, of) => list.reduce((n, e) => n + of(e), 0);
  return {
    championships,
    spots: sum(others, (e) => e.slots ?? 0),
    eventsWithSpots: others.filter((e) => e.slots).length,
    advanced: new Set(others.flatMap((e) => e.advanced ?? [])).size,
  };
}
