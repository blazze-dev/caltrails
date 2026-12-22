// The map credit starts folded. MapLibre's compact control opens itself when the credit first
// arrives and folds only on a drag, so a still map would keep a large white box over it.
import type { Map as MapLibre } from "maplibre-gl";

export function foldCredit(map: MapLibre) {
  const fold = () => {
    const box = map.getContainer().querySelector(".maplibregl-ctrl-attrib.maplibregl-compact-show");
    if (!box) return;
    box.classList.remove("maplibregl-compact-show");
    box.removeAttribute("open");
    map.off("styledata", fold);
    map.off("sourcedata", fold);
  };
  map.on("styledata", fold);
  map.on("sourcedata", fold);
}
