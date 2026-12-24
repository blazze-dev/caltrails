// How one screen opens another without importing it: main.ts registers the real openers once, and
// the map, search, park page and trail page call these. A call before registration does nothing.
import type { HikeSummary, Park } from "../explore/search-data";

type Openers = {
  /** The hike's full page. `back` runs when the hiker leaves it. */
  hike(h: HikeSummary, back?: () => void): void;
  /** The park's full page. */
  park(p: Park, back?: () => void): void;
  /** The Map tab, fitted to the park's outline with its hikes highlighted. */
  parkOnMap(p: Park): void;
};

const openers: Partial<Openers> = {};

export const setOpeners = (o: Partial<Openers>): void => void Object.assign(openers, o);
export const openHikePage: Openers["hike"] = (h, back) => openers.hike?.(h, back);
export const openParkPage: Openers["park"] = (p, back) => openers.park?.(p, back);
export const openParkOnMap: Openers["parkOnMap"] = (p) => openers.parkOnMap?.(p);
