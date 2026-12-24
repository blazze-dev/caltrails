// Where the car is, as far as the recording can tell. Pure, Node-checked (test/check-live.mjs).

/**
 * Whether the recording began away from the trailhead, which matters on the way back: it ends
 * where the recording began. `followed` is the route being followed when it is not the way back
 * (null otherwise), and `saved` what an earlier call asked to keep, so a reloaded page still
 * knows. With neither, the trailhead is not assumed: true.
 */
export function startedAway(car: readonly [number, number] | null, followed: { carKnown: boolean } | null, saved: string | null): { away: boolean; save: string | null } {
  // Without a fix no time to the car is shown at all.
  if (!car) return { away: false, save: null };
  const key = `${car[0].toFixed(5)},${car[1].toFixed(5)}`;
  if (followed) return { away: !followed.carKnown, save: JSON.stringify({ key, away: !followed.carKnown }) };
  try {
    const kept = JSON.parse(saved ?? "null") as { key?: string; away?: boolean } | null;
    if (kept?.key === key && typeof kept.away === "boolean") return { away: kept.away, save: null };
  } catch {
    /* unreadable: as if nothing was kept */
  }
  return { away: true, save: null };
}

/** No time to the car before the first fix. */
export function linesWithFix<T>(car: readonly [number, number] | null, lines: () => T[]): T[] {
  return car ? lines() : [];
}
