# PulsePoint: FTC World Map

An interactive map of every *FIRST* Tech Challenge team and event, similar to
[match13.com/map](https://www.match13.com/map). It combines two data sources:

| Source | Used for |
| --- | --- |
| [FTC Events API](https://ftc-events.firstinspires.org/services/API) (official) | Registered teams for the season, event venues and addresses, event types, dates and livestream links |
| [FTCScout API](https://ftcscout.org/api) | Season OPR stats and world ranks (total, auto, teleop, endgame), event progress (live/finished) and which teams attend which events |
| [ftcscout.mmathijs.nl API](https://ftcscout.mmathijs.nl/api) (FTCScout mirror) | Season EPA ratings and world ranks, and advancement: how many teams each event sends on, to which event, and which teams advanced |

The EPA mirror runs on a small server and asks clients to send one request at
a time (about one per second), fetch whole sets rather than single items, and
identify themselves. The build fetches 50 events per request, with each
event's teams and their EPA, so a season takes about 40 requests. Pass
`--no-epa` to skip it.

Neither API publishes coordinates, so teams are geocoded at the city level
and events at their venue address, using OpenStreetMap
[Nominatim](https://nominatim.org/). Results are cached in `data/geocache.json`.
When an official listing has a typo that sends a pin to the wrong place (say,
an event in Raleigh, NC listed with state "ND"), add a fix to
`data/corrections.json`, keyed by season and event code or team number; it is
applied before geocoding.

## Features

- Team markers colored by season EPA or OPR world-rank percentile, or by team experience. Clusters take the average color of their teams.
- Event markers (diamonds) for upcoming, live (pulsing) and completed events, with filters by event type.
- One "Filters" panel, folded by default and showing how many are on: place, dates, event types, what to show, and extra color modes.
- The legend picks the color (EPA or experience) and which event statuses to show.
- Country and state/province filters that zoom the map to the selection.
- Search by team number, team name, city, region, event name or event code.
- Events near me: live and upcoming events by distance from your location (used only in the browser, never stored or put in links) or a city.
- Date filter: this weekend, the next 30 days, or custom dates.
- Star teams and events to pin them in the sidebar and outline them on the map. Saved in the browser.
- Region pages: average rating, advancement, top teams and events. Region names are in `public/js/regions.js`.
- Compare two to four teams side by side.
- Live now: every event under way today in its own time zone, with livestreams.
- Season over season: a team's world rank, as a share of the field, against last season's (added to the data by the build).
- Upcoming events can be added to a calendar, as an .ics file or through Google Calendar.
- Links reopen the same view: filters, colors, dates and whatever card is open.
- Team panel: world rank, EPA and the change since last season, with the EPA and OPR breakdown under "More stats", the team's events (marked where it advanced, and to where), and links to FTCScout / FTC Events. Dashed lines connect the team to its events on the map.
- Event panel: venue, dates, livestream, advancement (slots, where teams advance to, who advanced), the attending teams with advancing teams first, and the field's average rating. Lines connect the event to its teams (solid for teams that advanced) and to the event it feeds.
- Championship panel: the events that send teams to it.
- A 3D globe view (the button at the bottom right): the same dots, filters and selection on a spinnable globe, with links drawn as great-circle arcs. It uses MapLibre GL, which is only downloaded when the globe is first opened, and needs WebGL.
- A season selector and shareable URLs (`#season=2025&team=12345`, `#event=USCAFFS`, `#country=USA&state=CA`, `&view=globe`).
- Teams that haven't played yet stay on the map until the last regional championships are over (the date last season's final pre-Worlds championship, usually the UK's, ended, a year on; April 22, 2027 for 2026–27. Without last season's data, this season's own schedule is used); after that only teams that have played remain. Regions whose season starts later (South Africa plays from January) also keep last season's not-yet-registered teams, marked as such, until half of the region's events are done.
- Light and dark themes, and a mobile layout.

## Running locally

```sh
npm install                       # also copies Leaflet and MapLibre into public/vendor
export FTC_EVENTS_USERNAME=...    # free key: https://ftc-events.firstinspires.org/services/API/register
export FTC_EVENTS_TOKEN=...
npm run build-data                # current season → public/data/<season>.json
npm run build-data -- --season 2025
npm start                         # http://localhost:8080
```

Without FTC Events credentials, the build still works from FTCScout alone. The
team list is then limited to teams that appear on an event roster.

The first build geocodes a few thousand places at 1 request/second, which
takes a while. Pass `--geocode-limit 500` to cap the number of new lookups per
run; teams that aren't geocoded yet are listed as "unmapped" and filled in on
later runs.

Other options (environment variables): `GEOCODE_LIMIT`, `NOMINATIM_URL`,
`GEOCODER_USER_AGENT`, `FTCSCOUT_URL`, `FTC_EVENTS_URL`.

## Deploying (GitHub Pages)

`.github/workflows/deploy.yml` rebuilds the data for the current and previous
seasons every 6 hours (or when you click **Run workflow**) and publishes
`public/` to GitHub Pages. Pushes that only change the site reuse the data
already live, so they deploy in a couple of minutes; pushes that change
`lib/`, `scripts/` or the package files rebuild the data. To set it up:

1. Under **Settings → Pages**, set the source to **GitHub Actions**.
2. Under **Settings → Secrets and variables → Actions**, add `FTC_EVENTS_USERNAME` and `FTC_EVENTS_TOKEN`.
3. Run the workflow from the **Actions** tab.

The geocode cache is kept between runs with the Actions cache, so only new
locations are looked up.

## Project layout

```
lib/ftcscout.js      FTCScout GraphQL client
lib/ftcevents.js     FTC Events API client (basic auth)
lib/epa.js           EPA + advancement client (ftcscout.mmathijs.nl)
lib/merge.js         merges both sources into one dataset
lib/geocode.js       cached Nominatim geocoder
lib/corrections.js   applies data/corrections.json (listing typos)
scripts/build-data.js  builds public/data/<season>.json
scripts/stamp-assets.js  versions asset URLs on deploy, so caches never mix releases
public/              the static site (Leaflet + markercluster)
public/app.js        map, filters, selection and URL state
public/js/           views and helpers app.js uses (details card, search, 3D globe…)
server.js            local static server
```

Tests: `npm test`.
