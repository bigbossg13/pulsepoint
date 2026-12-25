// FTC seasons are named by their starting year and kick off in September.
export function currentSeason(now = new Date()) {
  return now.getUTCMonth() >= 8 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
}
