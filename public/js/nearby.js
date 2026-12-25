// Distances, for "Events near me".

const RAD = Math.PI / 180;

// Kilometers between two [lat, lng] points along the great circle.
export function distanceKm([lat1, lng1], [lat2, lng2]) {
  const h =
    Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 +
    Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lng2 - lng1) * RAD) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const KM_PER_MILE = 1.609344;
export const usesMiles = (locale) => /-(US|GB|LR|MM)\b/i.test(locale ?? "");
export const toKm = (n, miles) => (miles ? n * KM_PER_MILE : n);
export const formatDistance = (km, miles) =>
  `${Math.round(miles ? km / KM_PER_MILE : km).toLocaleString()} ${miles ? "mi" : "km"}`;

// The items with a location within `maxKm` of a point, nearest first:
// [{ item, km }].
export function nearest(items, point, maxKm = Infinity) {
  return items
    .filter((item) => item.loc)
    .map((item) => ({ item, km: distanceKm(point, item.loc) }))
    .filter(({ km }) => km <= maxKm)
    .sort((a, b) => a.km - b.km);
}
