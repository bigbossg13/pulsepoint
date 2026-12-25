// Colors come from the CSS custom properties in pulse-tokens.css, so the map
// follows the light and dark themes.

export const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export const darkQuery = matchMedia("(prefers-color-scheme: dark)");
export function isDark() {
  const theme = document.documentElement.dataset.theme;
  return theme === "dark" || (theme !== "light" && darkQuery.matches);
}

// Phones get a bottom sheet instead of side panels.
export const isPhone = () => matchMedia("(max-width: 720px)").matches;

// Theme colors, read once per theme: getComputedStyle is too slow to call for
// each of ~10,000 markers on every render. `version` changes with the theme,
// so cached marker styles know to update.
let palette = null;
export let paletteVersion = 0;
export const colors = () =>
  (palette ??= {
    none: css("--t-none"),
    accent: css("--accent"),
    ink: css("--ink"),
    saved: css("--saved"),
    buckets: [0, 1, 2, 3, 4, 5].map((i) => css(`--t${i}`)),
  });
export function resetPalette() {
  palette = null;
  paletteVersion++;
}

// A color bucket (see COLOR_MODES) as a color; -1 is "no data".
export const colorFor = (bucket) => (bucket < 0 ? colors().none : colors().buckets[bucket]);

// Per-browser preferences. Storage can be off (private windows, blocked
// site data), in which case nothing is remembered.
export const prefs = {
  get(key) {
    try {
      return localStorage.getItem(`pulsepoint:${key}`);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`pulsepoint:${key}`, value);
    } catch {
      /* storage may be off */
    }
  },
};
