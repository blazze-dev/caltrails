// What the summary and the hike page put on the share card, and the button that asks for it.
import { matchedOf, titleOf, type Hike, type HikeFacts } from "./data";
import { YOU_ICONS } from "./icons";
import type { ShareCard } from "./share-image";

export const CARD_BUTTON = `<button type="button" class="you-icon-button you-tonal you-card-share" aria-label="Share">${YOU_ICONS.shareLink}</button>`;

export function cardOf(hike: Hike, lines: ShareCard["lines"], f: HikeFacts): ShareCard {
  return {
    title: titleOf(hike),
    place: matchedOf(hike.hikeId)?.park ?? f.parks?.hits[0]?.name ?? null,
    lines,
    km: f.distanceM / 1000,
    climbM: f.climbM,
    timeS: f.movingS,
    dateMs: f.startedAt,
  };
}
