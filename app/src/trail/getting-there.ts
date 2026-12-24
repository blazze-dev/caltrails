// What the hike page says about reaching the start: the parking, the walk from it, or plainly
// that none is mapped. Pure, so Node checks the wording (trail/test/check-getting-there.mjs).
import type { HikeSummary, LonLat } from "../explore/search-data";

export const UNNAMED_LOT = "Parking area";

export interface GettingThere {
  /** Set when no parking is mapped at the start. */
  missing: string | null;
  name: string | null;
  detail: string;
  /** Where Directions and the copied coordinates point. */
  target: LonLat;
  directions: string;
}

export function gettingThere(
  h: Pick<HikeSummary, "start" | "parking" | "nearestLot">,
  distance: (metres: number) => string,
  between: (a: LonLat, b: LonLat) => number,
): GettingThere {
  const p = h.parking;
  if (p) {
    const d = distance(p.distM ?? between(h.start, p.point));
    return {
      missing: null,
      name: p.name ?? UNNAMED_LOT,
      // "trail" parking is a walk away, never "at" the start.
      detail: p.via === "trail" ? `${d} walk to the start` : `${d} from the start`,
      target: p.point,
      directions: "Directions to parking",
    };
  }
  const missing = "No parking mapped at this start";
  const lot = h.nearestLot;
  if (lot)
    return {
      missing,
      name: lot.name ?? UNNAMED_LOT,
      detail: `Nearest lot is ${distance(lot.distM)} in a straight line`,
      target: lot.point,
      directions: "Directions to that lot",
    };
  return { missing, name: null, detail: "Directions point at where the hike starts", target: h.start, directions: "Directions to the start" };
}

export const coordinates = (p: LonLat) => `${p[1].toFixed(5)}, ${p[0].toFixed(5)}`;
export const directionsUrl = (p: LonLat) => `https://www.google.com/maps/dir/?api=1&destination=${p[1]},${p[0]}`;
