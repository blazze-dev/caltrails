// The app's search over hike names, park names and places, offline. Pure: no DOM and no runtime
// imports, so Node runs this same file (type stripping) for the parity data score (job 2.6):
//
//   import { readSearch } from "<app>/src/explore/search-data.ts";
//   import { SearchIndex } from "<app>/src/explore/search-index.ts";
//   const { hikes, parks } = readSearch(JSON.parse(text));        // norcal-search.json
//   const index = new SearchIndex(hikes, places, parks);           // places may be []
//   const r = index.search("Mt. Whitney Trail", { near: [lon, lat] });
//   // r.hikes: indexes into `hikes`, best first; r.tiers alongside; r.places; r.parks
//
// Matching, the same for every hike (general rules, nothing for one name):
//  - Every query word matches the start of a word of the name ("tenn" finds Tennessee).
//  - Abbreviations fold both ways: Mt and Mt. are Mount, Mtn Mountain, Pt Point, St Saint,
//    Ft Fort, Lk Lake. Singular and plural are one word: Fall and Falls, Lake and Lakes.
//  - Generic words (trail, trails, loop, hike, path, to, the, from, via, and, of, at, top) never
//    stop a match when every other word matches; a query of only generic words needs them all.
//  - A bracketed part is searched as its own query too, and so is the name without it.
//  - With few name or park matches, words one or two letters off count as well (typos).
// Ranking: name matches, then park matches, then typo matches. Within those, the best match tier a
// hike reaches on any of the query's variants (whole name, name start, every word, every word but
// generic ones): exact beats partial. Then curated before index within the same tier, then the
// whole query before the name without its bracketed part before the part alone, then the nearer
// start (when `near` is given), then the shorter name. Long trails come after every hike.
import type { HikeSummary, Park, Place } from "./search-data";

/** Letters that NFD does not take apart, written the way a hiker would type them (B7). */
const FOLD: Record<string, string> = { "đ": "d", "ð": "d", "ł": "l", "ø": "o", "æ": "ae", "œ": "oe", "ß": "ss", "þ": "th", "ı": "i", "ħ": "h" };

export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[đðłøæœßþıħ]/g, (c) => FOLD[c]);
/** Words in any script: Greek, Cyrillic and the rest stay; only marks and punctuation go. */
export const words = (s: string) => norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

const ABBREVIATIONS: Record<string, string> = { mt: "mount", mtn: "mountain", pt: "point", st: "saint", ft: "fort", lk: "lake" };
export const GENERIC = new Set(["trail", "trails", "loop", "hike", "path", "to", "the", "from", "via", "and", "of", "at", "top"]);

/** One plural form to its singular: falls, lakes, trees, peaks, cities, beaches. */
function singular(w: string): string {
  if (w.length < 4 || /\d/.test(w)) return w;
  if (w.endsWith("ies") && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(ch|sh|ss|x|z)es$/.test(w)) return w.slice(0, -2);
  if (/(ss|us|is)$/.test(w)) return w;
  return w.endsWith("s") ? w.slice(0, -1) : w;
}

/** The form a word is indexed and searched by: abbreviation spelled out, then singular. */
export const canon = (w: string) => singular(ABBREVIATIONS[w] ?? w);

class Vocabulary {
  private sorted: string[] = [];
  private postings = new Map<string, number[]>();

  add(word: string, id: number) {
    let list = this.postings.get(word);
    if (!list) this.postings.set(word, (list = []));
    if (list[list.length - 1] !== id) list.push(id);
  }

  seal() {
    this.sorted = [...this.postings.keys()].sort();
  }

  /** Ids of every entry with a word starting with `prefix`. */
  prefix(prefix: string, into: Set<number>) {
    let lo = 0;
    let hi = this.sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.sorted[mid] < prefix) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < this.sorted.length && this.sorted[i].startsWith(prefix); i++) for (const id of this.postings.get(this.sorted[i])!) into.add(id);
  }

  /** Ids of entries with a word whose start is within `max` edits of `token`. */
  near(token: string, max: number, into: Set<number>) {
    for (const word of this.sorted) {
      if (Math.abs(word.length - token.length) > max && word.length < token.length) continue;
      if (withinEdits(token, word.slice(0, token.length + max), max)) for (const id of this.postings.get(word)!) into.add(id);
    }
  }
}

/** True when `a` is within `max` edits of `b` or of a prefix of `b` (Damerau, adjacent swaps). */
function withinEdits(a: string, b: string, max: number): boolean {
  const n = a.length;
  const m = b.length;
  let prev2: number[] = [];
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return false;
    prev2 = prev;
    prev = cur;
  }
  // The whole of `a` against the prefixes of `b` within `max` of its length.
  return Math.min(...prev.slice(Math.max(0, n - max), Math.min(m, n + max) + 1)) <= max;
}

/** Metres between two [lon, lat] points on the WGS84 mean sphere. */
function metres(a: readonly [number, number], b: readonly [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Match tiers, best first. 0 to 3 are name matches, 4 park, 5 typo. */
export const TIER = { whole: 0, start: 1, words: 2, wordsButGeneric: 3, park: 4, typo: 5 } as const;

export interface SearchResult {
  /** Indexes into the hikes array, best first. */
  hikes: number[];
  /** Match tier of each hike in `hikes` (see TIER). */
  tiers: number[];
  places: Place[];
  parks: Park[];
  typo: boolean;
}

export interface SearchOptions {
  /** Nearer starts rank first among equal matches. */
  near?: readonly [number, number] | null;
}

type Token = { c: string; generic: boolean };

/** The queries one search runs: the text as typed, and with a bracketed part, the name without it and the part alone. */
export function queryVariants(query: string): string[] {
  const inside = [...query.matchAll(/\(([^)]*)\)/g)].map((m) => m[1].trim()).filter(Boolean);
  if (!inside.length) return [query];
  const bare = query.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  return [query.replace(/[()]/g, " "), bare, ...inside].filter((q, i, all) => q && all.indexOf(q) === i);
}

const PLACE_RANK: Record<string, number> = { city: 0, town: 1, village: 2, suburb: 3, hamlet: 4, locality: 5 };

export class SearchIndex {
  private hikes: HikeSummary[];
  private places: Place[];
  private parkList: Park[];
  private names = new Vocabulary();
  private parks = new Vocabulary();
  private placeWords = new Vocabulary();
  private parkNames = new Vocabulary();
  private nameWords: string[][];
  private nameCanon: string[];

  constructor(hikes: HikeSummary[], places: Place[] = [], parkList: Park[] = []) {
    this.hikes = hikes;
    this.places = places;
    this.parkList = parkList;
    this.nameWords = hikes.map((h) => words(h.name).map(canon));
    this.nameCanon = this.nameWords.map((w) => w.join(" "));
    this.nameWords.forEach((ws, i) => {
      for (const w of ws) this.names.add(w, i);
    });
    hikes.forEach((h, i) => {
      if (h.park) for (const w of words(h.park)) this.parks.add(canon(w), i);
    });
    places.forEach((p, i) => {
      for (const w of words(p.name)) this.placeWords.add(canon(w), i);
    });
    parkList.forEach((p, i) => {
      for (const w of words(p.name)) this.parkNames.add(canon(w), i);
    });
    for (const v of [this.names, this.parks, this.placeWords, this.parkNames]) v.seal();
  }

  /** Ids where every one of `tokens` starts a word (or is close to one, with `fuzzy`). */
  private every(vocab: Vocabulary, tokens: Token[], fuzzy: boolean): Set<number> {
    let out = new Set<number>();
    tokens.forEach((t, k) => {
      const hits = new Set<number>();
      vocab.prefix(t.c, hits);
      if (fuzzy && t.c.length >= 4) vocab.near(t.c, t.c.length >= 7 ? 2 : 1, hits);
      out = k === 0 ? hits : new Set([...out].filter((id) => hits.has(id)));
    });
    return out;
  }

  private matchVariant(query: string, variant: number, best: Map<number, { tier: number; variant: number }>): { typo: boolean } {
    const tokens: Token[] = words(query).map((w) => ({ c: canon(w), generic: GENERIC.has(w) }));
    if (!tokens.length) return { typo: false };
    const specific = tokens.filter((t) => !t.generic);
    const required = specific.length ? specific : tokens;
    const queryCanon = tokens.map((t) => t.c).join(" ");
    // A hike keeps its best match: the lower group, then the lower tier, then the earlier query.
    const rank = (m: { tier: number; variant: number }) => [m.tier <= TIER.wordsButGeneric ? 0 : m.tier === TIER.park ? 1 : 2, m.tier, m.variant];
    const keep = (i: number, tier: number) => {
      const was = best.get(i);
      const next = { tier, variant };
      if (!was) return void best.set(i, next);
      const [a, b] = [rank(next), rank(was)];
      if (a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])))) best.set(i, next);
    };
    const byName = this.every(this.names, required, false);
    for (const i of byName) {
      const name = this.nameCanon[i];
      const everyWord = tokens.every((t) => this.nameWords[i].some((w) => w.startsWith(t.c)));
      keep(
        i,
        name === queryCanon ? TIER.whole : name.startsWith(queryCanon) ? TIER.start : everyWord ? TIER.words : TIER.wordsButGeneric,
      );
    }
    const byPark = this.every(this.parks, required, false);
    for (const i of byPark) keep(i, TIER.park);
    let typo = false;
    if (byName.size + byPark.size < 5) {
      for (const [vocab, exact] of [
        [this.names, byName],
        [this.parks, byPark],
      ] as const) {
        for (const i of this.every(vocab, required, true)) {
          if (exact.has(i)) continue;
          keep(i, TIER.typo);
          typo = true;
        }
      }
    }
    return { typo };
  }

  search(query: string, opts: SearchOptions = {}): SearchResult {
    // The whole query first, then the name without its bracketed part, then the part alone.
    const variants = queryVariants(query);
    const best = new Map<number, { tier: number; variant: number }>();
    let typo = false;
    variants.forEach((v, k) => {
      typo = this.matchVariant(v, k, best).typo || typo;
    });
    if (!best.size && !words(query).length) return { hikes: [], tiers: [], places: [], parks: [], typo: false };

    const near = opts.near ?? null;
    const away = (i: number) => (near ? metres(near, this.hikes[i].start) : 0);
    const group = (tier: number) => (tier <= TIER.wordsButGeneric ? 0 : tier === TIER.park ? 1 : 2);
    const scored = [...best].map(([i, m]) => ({
      i,
      t: m.tier,
      v: m.variant,
      long: this.hikes[i].longTrail ? 1 : 0,
      g: group(m.tier),
      c: this.hikes[i].curated ? 0 : 1,
      d: away(i),
      l: this.nameCanon[i].length,
    }));
    scored.sort((a, b) => a.long - b.long || a.g - b.g || a.t - b.t || a.c - b.c || a.v - b.v || a.d - b.d || a.l - b.l || a.i - b.i);

    // Places and parks: exact word prefixes only; one or two letters off only when neither has an
    // exact match. Places that share a name are listed once (the most populous); places rank by
    // population, then by kind; parks by how many hikes.
    const tokens: Token[] = words(variants[variants.length > 1 ? 1 : 0]).map((w) => ({ c: canon(w), generic: GENERIC.has(w) }));
    let placeHits = this.every(this.placeWords, tokens, false);
    let parkHits = this.every(this.parkNames, tokens, false);
    if (!placeHits.size && !parkHits.size && tokens.map((t) => t.c).join("").length >= 4) {
      placeHits = this.every(this.placeWords, tokens, true);
      parkHits = this.every(this.parkNames, tokens, true);
    }
    const seen = new Set<string>();
    const places = [...placeHits]
      .map((i) => this.places[i])
      .sort((a, b) => (b.population ?? 0) - (a.population ?? 0) || (PLACE_RANK[a.kind] ?? 9) - (PLACE_RANK[b.kind] ?? 9) || a.name.length - b.name.length)
      .filter((p) => !seen.has(p.name) && seen.add(p.name))
      .slice(0, 3);
    const parks = [...parkHits]
      .map((i) => this.parkList[i])
      .sort((a, b) => b.hikes - a.hikes)
      .slice(0, 2);
    return { hikes: scored.map((s) => s.i), tiers: scored.map((s) => s.t), places, parks, typo };
  }
}
