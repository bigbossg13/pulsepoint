// The 3D globe view. MapLibre GL is about 1 MB, so it's only downloaded the
// first time someone opens the globe; the flat Leaflet map stays the default.
//
// app.js owns all the data and selection state. This module just draws what
// it's handed: team dots, event diamonds, highlight rings and link arcs.

let libPromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.append(s);
  });
}

function loadLibrary() {
  libPromise ??= (async () => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "vendor/maplibre-gl.css";
    document.head.append(css);
    await loadScript("vendor/maplibre-gl.js");
    return window.maplibregl;
  })().catch((err) => {
    libPromise = null; // allow another try
    throw err;
  });
  return libPromise;
}

// WebGL is required; some locked-down browsers and old devices don't have it.
export function webglAvailable() {
  try {
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

const EMPTY = { type: "FeatureCollection", features: [] };

// Points along the great circle from a to b ([lat, lng] each), as [lng, lat],
// with longitudes kept continuous so arcs across the antimeridian don't wrap
// the long way round.
function greatCircle(a, b, steps = 48) {
  const rad = Math.PI / 180;
  const toVec = ([lat, lng]) => [
    Math.cos(lat * rad) * Math.cos(lng * rad),
    Math.cos(lat * rad) * Math.sin(lng * rad),
    Math.sin(lat * rad),
  ];
  const va = toVec(a);
  const vb = toVec(b);
  const dot = Math.min(1, Math.max(-1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-6) return [[a[1], a[0]], [b[1], b[0]]];
  const n = Math.max(2, Math.ceil((steps * omega) / Math.PI));
  const out = [];
  let prevLng = null;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const s1 = Math.sin((1 - t) * omega) / Math.sin(omega);
    const s2 = Math.sin(t * omega) / Math.sin(omega);
    const v = [0, 1, 2].map((k) => s1 * va[k] + s2 * vb[k]);
    const lat = Math.atan2(v[2], Math.hypot(v[0], v[1])) / rad;
    let lng = Math.atan2(v[1], v[0]) / rad;
    if (prevLng !== null) lng += 360 * Math.round((prevLng - lng) / 360);
    prevLng = lng;
    out.push([lng, lat]);
  }
  return out;
}

// A diamond event marker drawn to a canvas, matching .event-marker.
function diamondImage({ fill, edge, ring }, ratio) {
  const size = 30;
  const c = document.createElement("canvas");
  c.width = c.height = size * ratio;
  const g = c.getContext("2d");
  g.scale(ratio, ratio);
  const mid = size / 2;
  const path = (r) => {
    g.beginPath();
    g.moveTo(mid, mid - r);
    g.lineTo(mid + r, mid);
    g.lineTo(mid, mid + r);
    g.lineTo(mid - r, mid);
    g.closePath();
  };
  if (ring) {
    path(14);
    g.fillStyle = ring;
    g.fill();
  }
  path(10.5);
  g.fillStyle = edge;
  g.fill();
  path(8);
  g.fillStyle = fill;
  g.fill();
  return { width: c.width, height: c.height, data: g.getImageData(0, 0, c.width, c.height).data };
}

const STATUSES = ["upcoming", "ongoing", "completed"];

export async function createGlobe(container, { onSelect, tooltip, view, theme }) {
  const maplibregl = await loadLibrary();

  const map = new maplibregl.Map({
    container,
    center: view.center,
    zoom: view.zoom,
    minZoom: 0.6,
    maxZoom: 16,
    attributionControl: { compact: true },
    renderWorldCopies: false,
    style: {
      version: 8,
      projection: { type: "globe" },
      sources: {
        osm: {
          type: "raster",
          tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
          tileSize: 256,
          maxzoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        },
        teams: { type: "geojson", data: EMPTY },
        events: { type: "geojson", data: EMPTY },
        links: { type: "geojson", data: EMPTY },
      },
      sky: {
        "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1, 7, 0],
      },
      layers: [
        { id: "osm", type: "raster", source: "osm" },
        {
          id: "links-dashed",
          type: "line",
          source: "links",
          filter: ["!=", ["get", "dash"], ""],
          layout: { "line-cap": "round" },
          paint: {
            "line-color": ["get", "color"],
            "line-width": ["get", "width"],
            "line-opacity": ["get", "opacity"],
            "line-dasharray": [2, 3],
          },
        },
        {
          id: "links-solid",
          type: "line",
          source: "links",
          filter: ["==", ["get", "dash"], ""],
          layout: { "line-cap": "round" },
          paint: { "line-color": ["get", "color"], "line-width": ["get", "width"], "line-opacity": ["get", "opacity"] },
        },
        {
          id: "events",
          type: "symbol",
          source: "events",
          layout: {
            "icon-image": ["get", "icon"],
            "icon-size": ["interpolate", ["linear"], ["zoom"], 0, 0.3, 4, 0.48, 9, 0.75],
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
            "symbol-sort-key": ["get", "sort"],
          },
        },
        {
          id: "teams",
          type: "circle",
          source: "teams",
          // Highlighted teams draw on top of the rest.
          layout: { "circle-sort-key": ["get", "scale"] },
          paint: {
            "circle-color": ["get", "color"],
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 0, ["*", 3, ["get", "scale"]], 4, ["*", 4.5, ["get", "scale"]], 9, ["*", 7, ["get", "scale"]]],
            "circle-stroke-color": ["get", "stroke"],
            "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 0, ["get", "edge0"], 6, ["get", "edge"]],
            "circle-pitch-alignment": "map",
          },
        },
      ],
    },
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-left");

  let colors = theme;
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const addImages = () => {
    for (const s of STATUSES) {
      for (const [suffix, ring] of [["", null], ["-sel", colors.accent], ["-saved", colors.saved]]) {
        const id = `ev-${s}${suffix}`;
        const img = diamondImage({ ...colors.events[s], ring }, ratio);
        if (map.hasImage(id)) map.updateImage(id, img);
        else map.addImage(id, img, { pixelRatio: ratio });
      }
    }
  };
  const applyTheme = () => {
    // Same treatment as the flat map's .basemap filter: muted in light mode,
    // inverted to a dark basemap in dark mode.
    const paint = colors.dark
      ? { "raster-brightness-min": 0.85, "raster-brightness-max": 0.08, "raster-hue-rotate": 180, "raster-saturation": -0.7, "raster-contrast": -0.1 }
      : { "raster-brightness-min": 0, "raster-brightness-max": 1, "raster-hue-rotate": 0, "raster-saturation": -0.65, "raster-contrast": 0 };
    for (const [k, v] of Object.entries(paint)) map.setPaintProperty("osm", k, v);
    map.setSky({
      "sky-color": colors.dark ? "#0b0d12" : "#cfd8e3",
      "horizon-color": colors.dark ? "#2a3240" : "#ffffff",
      "fog-color": colors.dark ? "#16181c" : "#e7e3da",
      "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1, 7, 0],
    });
    addImages();
  };

  const ready = new Promise((resolve, reject) => {
    map.once("load", resolve);
    // A tile that fails to load is reported as an error too; that's not fatal.
    const onError = (e) => {
      if (e.sourceId || e.tile) return;
      map.off("error", onError);
      reject(e.error ?? new Error("The globe failed to load."));
    };
    map.on("error", onError);
    map.once("load", () => map.off("error", onError));
  });
  await ready;
  applyTheme();

  // Hover tooltips and clicks.
  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: "globe-tip" });
  let hovered = null;
  const featureAt = (point) => map.queryRenderedFeatures(point, { layers: ["teams", "events"] })[0];
  const leave = () => {
    if (hovered === null) return;
    hovered = null;
    map.getCanvas().style.cursor = "";
    popup.remove();
  };
  map.on("mousemove", (e) => {
    const f = featureAt(e.point);
    if (!f) return leave();
    const key = `${f.layer.id}:${f.properties.id}`;
    if (hovered === key) return;
    hovered = key;
    map.getCanvas().style.cursor = "pointer";
    popup
      .setLngLat(f.geometry.coordinates)
      .setHTML(tooltip(f.layer.id === "events" ? "event" : "team", f.properties.id))
      .addTo(map);
  });
  map.on("mouseout", leave);
  map.on("movestart", leave);
  // Teams draw over events (as on the flat map), so they win when both are
  // under the pointer.
  map.on("click", (e) => {
    const f = featureAt(e.point);
    if (!f) return;
    leave();
    onSelect(f.layer.id === "events" ? "event" : "team", f.properties.id);
  });

  let teams = [];
  let events = [];
  let hl = {};

  const drawTeams = () => {
    const ink = colors.dark ? "#15171c" : "#ffffff";
    map.getSource("teams").setData({
      type: "FeatureCollection",
      features: teams.map(({ id, loc, color, saved }) => {
        const isSel = id === hl.team;
        const inGroup = hl.group?.has(id) ?? false;
        const raised = inGroup || saved;
        return {
          type: "Feature",
          geometry: { type: "Point", coordinates: [loc[1], loc[0]] },
          properties: {
            id,
            color,
            stroke: isSel || inGroup ? colors.accent : saved ? colors.saved : ink,
            edge: isSel ? 4 : raised ? 3 : 1.5,
            edge0: isSel ? 3 : raised ? 2 : 0.6,
            scale: isSel ? 1.6 : raised ? 1.3 : 1,
          },
        };
      }),
    });
  };
  const drawEvents = () => {
    map.getSource("events").setData({
      type: "FeatureCollection",
      features: events.map(({ id, loc, status, saved }) => {
        const sel = id === hl.event;
        return {
          type: "Feature",
          geometry: { type: "Point", coordinates: [loc[1], loc[0]] },
          properties: { id, icon: `ev-${status}${sel ? "-sel" : saved ? "-saved" : ""}`, sort: sel ? 4 : saved ? 3 : status === "ongoing" ? 2 : status === "upcoming" ? 1 : 0 },
        };
      }),
    });
  };

  return {
    map,
    // Everything currently visible, with its color already worked out.
    setData(next) {
      teams = next.teams;
      events = next.events;
      drawTeams();
      drawEvents();
    },
    // { team, event, group: Set of team numbers, groupKey }
    setHighlight(next) {
      const teamChanged = next.team !== hl.team || next.groupKey !== hl.groupKey;
      const eventChanged = next.event !== hl.event;
      hl = next;
      if (teamChanged) drawTeams();
      if (eventChanged) drawEvents();
    },
    // [{ from: [lat, lng], to: [lat, lng], color, width, opacity, dash }],
    // where `dash` is "" for a solid line.
    setLinks(links) {
      map.getSource("links").setData({
        type: "FeatureCollection",
        features: links.map(({ from, to, ...props }) => ({
          type: "Feature",
          geometry: { type: "LineString", coordinates: greatCircle(from, to) },
          properties: props,
        })),
      });
    },
    setTheme(next) {
      colors = next;
      applyTheme();
      drawTeams();
    },
    // Frames [lat, lng] points, keeping clear of the details card. Points
    // spread across much of the world (a championship's teams) can't be
    // framed by a bounding box on a globe, so the first point, the selection
    // itself, is turned to face the viewer instead.
    fit(points, padding, maxZoom) {
      if (!points.length) return;
      const [lat0, lng0] = points[0];
      const far = points.some(([lat, lng]) => Math.abs(lat - lat0) > 50 || Math.abs(((lng - lng0 + 540) % 360) - 180) > 70);
      if (far) {
        map.flyTo({ center: [lng0, lat0], zoom: 1.8, padding, duration: 1600 });
        return;
      }
      const bounds = new maplibregl.LngLatBounds();
      for (const [lat, lng] of points) bounds.extend([lng, lat]);
      map.fitBounds(bounds, { padding, maxZoom, duration: 1600 });
    },
    getView() {
      const c = map.getCenter();
      return { center: [c.lng, c.lat], zoom: map.getZoom() };
    },
    setView({ center, zoom }) {
      map.jumpTo({ center, zoom });
    },
    resize() {
      map.resize();
    },
  };
}
