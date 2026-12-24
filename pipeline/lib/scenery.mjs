// Which Commons file makes a good picture of a hike: scenery first; species close-ups, scans,
// maps, signs, buildings and documents out. Read from the title, categories and description.
const OK_LICENSE = /^(cc0|pd|public domain|cc by(-sa)? [\d.]+( [a-z]{2})?$|cc by(-sa)?$)/i;

const words = (list) => new RegExp(`(?<![a-z])(${list})(?![a-z])`, "i");
// Things made or filed, not places.
const NOT_SCENE = words(
  "maps?|karte|carte|topo|diagram|chart|logo|emblem|seal|signs?|signage|signboard|plaque|marker|kiosk|poster|brochure|leaflet|documents?|scan(s|ned)?|postcards?|drawings?|paintings?|illustrations?|engravings?|lithographs?|aerial|satellite|landsat|buildings?|houses?|home|museum|church|chapel|schools?|university|college|campus|station|interiors?|offices?|library|hall|hotel|motel|restaurant|cafe|winery|stores?|shops?|mall|cars?|automobiles?|trucks?|vehicles?|bus(es)?|locomotives?|trains?|rail(way|road)s?|aircraft|airplanes?|airport|portraits?|people|person|wedding|concert|festival|race|meeting|ceremony|protest|statues?|sculptures?|monument to|mural|art ?work|cemetery|graves?|toilets?|restrooms?|parking|freeway|highway|interstate|intersection|boulevard|apartments?|residential|construction|equipment|food|menu|flag|stamp|coin|banknote|churches|cemeter(y|ies)|memorials?|historic places|stadiums?|playgrounds?|skate ?parks?|skate|dog park|donkeys?|horses?|fly ?over|fighter|boeing|jets?|drones?|meteorites?|gates?|meters?|cameras?|google|bikes?|bicycles?|mtb|bench(es)?|chairs?|exercise|interpretive|nature center|visitor center|doors?|dumpsters?|mail ?box(es)?|specimen|iss|expedition|of earth|entrance",
);
// Living things up close: groups people photograph, family names, and iNaturalist records.
const SPECIES = words(
  "bombus|turtles?|tortoises?|sprouts?|pine ?cones?|fung(i|us|al)|mushrooms?|lichens?|moss(es)?|insects?|butterfl(y|ies)|moths?|beetles?|spiders?|bees?|wasps?|dragonfl(y|ies)|birds?|hawks?|owls?|jays?|woodpeckers?|quail|deer|elk|coyotes?|squirrels?|snakes?|lizards?|newts?|salamanders?|frogs?|toads?|slugs?|snails?|fish(es)?|mammals?|reptiles?|amphibians?|animals?|wildlife|flowers?|flowering|blossoms?|wildflowers?|leaf|leaves|bark|seeds?|fruits?|berry|berries|cones?|ferns?|grasses|herbs?|shrubs?|flora|fauna|species|genus|plants?|inaturalist|observations?|specimens?|herbarium|macro|close ?up|[a-z]+aceae|[a-z]+idae",
);
const SCENE = words(
  "views?|vista|panorama(s)?|panoramic|landscape|scenery|scenic|overlook|trails?|path|forests?|woods|woodland|redwoods?|sequoias?|grove|ridges?|canyon|gorge|creek|river|falls?|waterfalls?|cascade|lake|pond|reservoir|valley|peak|summit|mount|mountains?|hills?|meadow|grassland|beach|coast(al|line)?|ocean|bay|shore(line)?|cliffs?|bluffs?|rocks?|outcrop|formation|sunset|sunrise|fog|oaks?|chaparral|wilderness|preserve|park|marsh|wetland|lagoon|estuary|dunes?|island",
);
const STRONG = words("views?|vista|panorama(s)?|panoramic|landscape|scenery|scenic|overlook");

const strip = (s) => (s ?? "").replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
// "Panoramio" is the site a file came from, not a panorama.
const plain = (title) => strip(title.replace(/^File:/, "").replace(/\.(jpe?g)$/i, "").replace(/[_,()\-.0-9]+/g, " ").replace(/(?<![a-z])panoramio(?![a-z])/gi, " "));
// A two-word Latin name as a category ("Acer macrophyllum") marks a picture of one species.
const BINOMIAL = /^[A-Z][a-z]{2,} [a-z]{5,}$/;

/** A quick test on the title alone, before asking Commons about the file. */
export function titleAllows(title) {
  if (!/\.jpe?g$/i.test(title)) return false;
  const t = plain(title);
  if (NOT_SCENE.test(t)) return false;
  if (SPECIES.test(t) && !STRONG.test(t)) return false;
  // "Genus species" with nothing that names a place.
  return !(/^[A-Z][a-z]{3,} [a-z]{4,}( [a-z]+)?$/.test(t) && !SCENE.test(t));
}

/** Scene words in a title, to pick which files near a hike to ask about first. */
export const titleScore = (title) => (STRONG.test(plain(title)) ? 2 : SCENE.test(plain(title)) ? 1 : 0);

/** A kept record from one Commons page with imageinfo, or null when it must not be shown. */
export function judge(page) {
  const ii = page.imageinfo?.[0];
  if (!ii || ii.mime !== "image/jpeg" || ii.width < 1000) return null;
  const ratio = ii.width / ii.height;
  if (ratio < 0.65 || ratio > 3.2) return null;
  const m = ii.extmetadata ?? {};
  const license = strip(m.LicenseShortName?.value);
  if (!OK_LICENSE.test(license)) return null;
  const taken = strip(m.DateTimeOriginal?.value).match(/\b(1[89]\d\d|20\d\d)\b/)?.[1];
  if (taken && Number(taken) < 1998) return null;
  const title = plain(page.title);
  const categories = strip(m.Categories?.value).replace(/\|/g, " | ");
  // Licence and upload bookkeeping categories say nothing about the picture.
  const subject = categories.split(" | ").filter((c) => !/^(CC|Self|GFDL|License|Files|Images? (from|by)|Photos? (from|by)|Taken|Uploaded|Pages|Flickr|Media|Template|Attribution)|flickreview|Commons/i.test(c)).join(" | ");
  const description = strip(m.ImageDescription?.value).slice(0, 400);
  const all = `${title} | ${subject}`;
  if (!STRONG.test(title) && subject.split(" | ").some((c) => BINOMIAL.test(c) && !SCENE.test(c))) return null;
  if (NOT_SCENE.test(all) || (SPECIES.test(all) && !STRONG.test(title)) || /inaturalist/i.test(`${categories} ${description} ${strip(m.Credit?.value)}`)) return null;
  if (NOT_SCENE.test(description.slice(0, 120)) && !STRONG.test(title)) return null;
  // The credit line names the photographer, else whoever is credited; a licence that requires
  // naming them rules out a file with neither.
  const credit = strip(m.Credit?.value);
  const author = strip(m.Artist?.value) || (/^own work$/i.test(credit) ? "" : credit);
  if (!author && !/^(cc0|pd|public domain)/i.test(license)) return null;
  let score = 0;
  if (STRONG.test(all)) score += 4;
  if (SCENE.test(title)) score += 3;
  if (SCENE.test(subject)) score += 2;
  if (SCENE.test(description)) score += 1;
  // Nothing says it shows a place: no picture is better than a doubtful one.
  if (!score) return null;
  if (/Quality images|Featured pictures|Valued images/i.test(categories)) score += 4;
  score += ratio >= 1.2 ? 2 : ratio < 1 ? -2 : 0;
  return {
    file: page.title.replace(/^File:/, ""),
    thumb: ii.thumburl,
    page: ii.descriptionurl,
    author: author.slice(0, 60) || "Unknown author",
    license,
    licenseUrl: m.LicenseUrl?.value ?? null,
    w: ii.width,
    h: ii.height,
    score,
  };
}
