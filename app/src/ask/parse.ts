// The rules parser: plain words in, an AskIntent out. No network, no model, under 10 ms. It reads
// numbers with units ("under 3 miles", "an hour and a half", "30 minutes away"), times ("after
// work", "at 5pm", "Saturday"), and a lexicon of hike words (easy, shaded, waterfall, dog friendly).
// What it cannot place is left in `unparsed`, which is how Ask decides whether Gemini Nano may look.
// Every word the parser reads becomes a number or a flag the existing search understands.
import type { Attraction, Difficulty, Shape } from "../explore/search-data";
import { emptyIntent, type AskIntent, type AskStart, type Soft, type StartWord } from "./intent";

const M_MI = 1609.344;
const M_FT = 0.3048;
/** A "quick" or "short" hike is 1.5 hours or less (the plan's rule). */
export const QUICK_HOURS = 1.5;
/** "Close" with no number means a 30 minute drive. The sheet says so in its chips. */
export const CLOSE_DRIVE_MIN = 30;

const NUM = "(\\d+(?:\\.\\d+)?)";
const TU = "(hours?|hrs?|hr|minutes?|mins?|min)";
const DU = "(miles?|mi|kilometers?|kilometres?|kms?|km|k)";
const CU = "(feet|foot|ft|meters?|metres?)";
const MAX_Q = "(?:under|less than|up to|no more than|at most|not more than|max|maximum|below|shorter than|within|<)";
const MIN_Q = "(?:over|at least|more than|longer than|min|minimum|above|greater than|>)";
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const WORD_NUMBERS: Record<string, string> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12", fifteen: "15", twenty: "20", thirty: "30", forty: "40", sixty: "60",
};

const STOP = new Set(
  ("a an the i me my mine to of for with and or but some something anything any suggest recommend find show give want wanna would like looking look need can could you please hike hikes hiking trail trails walk walks one ones that this is it its on in at near around nearby good great nice fun best little bit really very pretty kind sort be where what which i'd i'm im ive let's lets go going take do does just maybe also too so then there here than as up out off from by about pick picks option options place places spot spots route routes idea ideas ok okay hey hi hello thanks thank cool new").split(" "),
);

const toMetres = (n: number, unit: string) => (/^(mi|mile)/.test(unit) ? n * M_MI : n * 1000);
const toHours = (n: number, unit: string) => (/^(h)/.test(unit) ? n : n / 60);
const isTime = (u: string) => /^(h|min)/.test(u);

const phrase = (...words: string[]) => new RegExp(`\\b(?:${words.join("|")})\\b`);

const DIFFICULTY_LEX: Array<[RegExp, Difficulty[]]> = [
  [phrase("not (?:too |very |that )?(?:hard|difficult|strenuous|challenging|tough|intense)", "nothing (?:too )?(?:hard|strenuous|difficult|intense)", "not a (?:hard|tough) one"), ["easy", "moderate"]],
  [phrase("easy to moderate", "easy or moderate", "easy moderate"), ["easy", "moderate"]],
  [phrase("moderate to hard", "moderate or hard", "moderate to difficult"), ["moderate", "hard"]],
  [phrase("easy", "easy-going", "easygoing", "gentle", "beginner", "beginners", "beginner-friendly", "relaxed", "relaxing", "chill", "casual", "mellow", "stroll", "leisurely", "low effort", "low-effort", "simple", "effortless", "laid back", "laid-back", "lazy"), ["easy"]],
  [phrase("moderate", "medium", "intermediate", "middling"), ["moderate"]],
  [phrase("hard", "harder", "difficult", "challenging", "challenge", "strenuous", "tough", "intense", "butt[- ]?kicker", "workout", "push myself", "grueling", "gruelling", "burn", "sweat"), ["hard"]],
];
const SHAPE_LEX: Array<[RegExp, Shape]> = [
  [phrase("out[- ]and[- ]back", "there and back"), "out-and-back"],
  [phrase("loop", "loops", "circuit", "circular", "round trip", "round-trip"), "loop"],
  [phrase("lollipop"), "lollipop"],
  [phrase("point[- ]to[- ]point", "one[- ]way", "shuttle", "thru[- ]?hike", "through[- ]?hike"), "point-to-point"],
];
const ATTRACTION_LEX: Array<[RegExp, Attraction]> = [
  [phrase("waterfalls?", "falls", "cascades?"), "waterfall"],
  [phrase("viewpoints?", "overlooks?", "vistas?", "lookouts?", "lookout points?"), "viewpoint"],
  [phrase("peaks?", "summits?", "mountain tops?", "mountaintops?", "hilltops?", "top of a (?:mountain|hill)"), "peak"],
  [phrase("lakes?", "ponds?", "reservoirs?"), "lake"],
  [phrase("rivers?", "creeks?", "streams?", "brooks?"), "river"],
  [phrase("beach(?:es)?", "coast(?:al|line)?", "shore(?:line)?", "ocean", "seaside", "by the sea", "sea cliffs?"), "beach"],
  [phrase("caves?", "caverns?", "grottos?"), "cave"],
  [phrase("hot[- ]?springs?"), "hot_spring"],
];
const SOFT_LEX: Array<[RegExp, Soft]> = [
  [phrase("shade", "shaded", "shady", "shadier", "tree cover", "tree canopy", "canopy", "under (?:the )?trees", "among the trees", "forest(?:ed)?", "woods", "woodsy", "wooded", "redwoods?", "tree[- ]lined", "out of the sun", "not exposed", "covered"), "shade"],
  [phrase("views?", "scenic", "scenery", "panoramic", "panorama", "gorgeous", "pretty views?", "sweeping"), "views"],
  [phrase("water", "waterside", "near water", "by the water", "swim", "swimming", "swimmable", "wade", "wading"), "water"],
  [phrase("quiet", "peaceful", "secluded", "uncrowded", "empty", "solitude", "solitary", "tranquil", "serene", "hidden", "off the beaten path", "less crowded", "not (?:too )?(?:crowded|busy|touristy)", "few people", "avoid(?:ing)? (?:the )?crowds", "away from (?:the )?crowds", "no crowds"), "quiet"],
  [phrase("new to me", "i haven'?t (?:been|done|hiked)", "haven'?t (?:been|done|hiked)", "never (?:been|done|hiked)", "something new", "not done before", "new trail", "new one", "unexplored", "off my list", "not yet done"), "new"],
];
const REQUIRED_SHADE = phrase("(?:mostly|fully|completely|entirely|heavily|totally|very|lots of|plenty of|mostly in the|all) (?:shade|shaded|shady)", "shaded (?:the )?(?:whole|entire) way", "in the shade the whole way", "full shade", "all in the shade");

type Take = RegExpMatchArray;

/** Parses a request. `today` is injectable so tests stay deterministic. */
export function parseAsk(text: string, today: Date = new Date()): AskIntent {
  const out = emptyIntent();
  let t = ` ${text.toLowerCase().replace(/[’‘]/g, "'").replace(/&/g, " and ").replace(/[“”"]/g, " ")} `;
  t = t.replace(/[,;!?()]/g, " ").replace(/\.(?!\d)/g, " ").replace(/(\d)\s*[-–—]\s*(\d)/g, "$1 to $2");

  // Number words and "an hour", "half an hour", "a couple of hours" become digits.
  t = t
    .replace(/\b(?:an? )?hour and (?:a )?half\b/g, " 1.5 hours ")
    .replace(/\bhalf an? hour\b|\bhalf[- ]hour\b/g, " 30 minutes ")
    .replace(/\b(?:a )?couple (?:of )?hours\b/g, " 2 hours ")
    .replace(/\b(?:an?|one) hour\b/g, " 1 hour ")
    .replace(/\bhalf (?:a )?(mile|kilometer|kilometre|km)\b/g, " 0.5 $1")
    .replace(/\b(?:a|one) (mile|kilometer|kilometre|km)\b/g, " 1 $1")
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|sixty)\b(?= ?(?:to |and |-)?\d*\s*(?:hours?|hrs?|minutes?|mins?|miles?|km|kilomet|feet|foot|ft|am|pm|o'?clock))/g, (_m, w: string) => ` ${WORD_NUMBERS[w]} `)
    .replace(/\bnoon\b|\bmidday\b|\blunch(?:time)?\b/g, " 12:00 pm ")
    .replace(/\bpoint to point\b/g, "point-to-point")
    .replace(/\s+/g, " ");

  const take = (re: RegExp): Take | null => {
    const m = t.match(re);
    if (!m) return null;
    t = t.replace(re, " ");
    return m;
  };
  const takeAll = (re: RegExp): Take[] => {
    const all: Take[] = [];
    for (let m = take(re); m; m = take(re)) all.push(m);
    return all;
  };
  const tighten = (a: number | null, b: number) => (a === null ? b : Math.min(a, b));
  const loosen = (a: number | null, b: number) => (a === null ? b : Math.max(a, b));

  // ---- when the hike starts ----------------------------------------------------------------
  if (take(/\b(?:back|home|finished|done|off the trail|out) (?:before|by|ahead of) (?:sunset|dark|nightfall|dusk)\b|\bbefore (?:sunset|dark|nightfall|dusk)\b|\bwhile (?:it'?s |it is )?(?:still )?(?:light|daylight)\b|\bin (?:the )?daylight\b|\bby sunset\b/)) out.backBeforeSunset = true;

  let kind: StartWord | null = null;
  let hour: number | null = null;
  let minute: number | null = null;
  let day: number | null = null;

  if (take(/\bafter (?:work|school|the office|my shift|class|my meeting|my meetings)\b|\bwhen i (?:get|am|'m) (?:off|out)(?: of work)?\b|\bonce i(?:'m| am) (?:off|done)\b/)) kind = "after-work";
  else if (take(/\b(?:tonight|this evening|evening|after dinner|for sunset|catch the sunset|watch the sunset|sunset hike|golden hour|at dusk|at sunset)\b/)) kind = "evening";
  else if (take(/\b(?:this afternoon|afternoon|after lunch|after noon)\b/)) kind = "afternoon";
  else if (take(/\b(?:this morning|morning|sunrise hike|catch the sunrise|for sunrise|at sunrise|early)\b/)) kind = "morning";
  else if (take(/\b(?:right now|now|asap|immediately|as soon as possible)\b/)) kind = "now";

  const clock = (h: number, m: number, mer: string | undefined) => {
    let hh = h;
    if (mer) {
      const pm = mer.startsWith("p");
      hh = (h % 12) + (pm ? 12 : 0);
    } else if (h >= 1 && h <= 6) hh = h + 12;
    if (hh > 23 || m > 59) return;
    kind = "clock";
    hour = hh;
    minute = m;
  };

  // Distances, times and climb come before clock times so "5 miles" is never read as "5".
  // ---- climb ---------------------------------------------------------------------------------
  for (const m of takeAll(new RegExp(`(?:(${MAX_Q}|${MIN_Q}) )?${NUM} ?${CU} ?(?:of |in )?(?:elevation gain|elevation|climbing|climb|gain|ascent|uphill|up)\\b`))) {
    const metres = /^(f)/.test(m[3]) ? Number(m[2]) * M_FT : Number(m[2]);
    if (m[1] && new RegExp(`^${MIN_Q}$`).test(m[1])) out.minClimbM = loosen(out.minClimbM, metres);
    else out.maxClimbM = tighten(out.maxClimbM, metres);
  }
  for (const m of takeAll(new RegExp(`(?:elevation gain|elevation|climbing|climb|gain|ascent) (?:of |is |that is |under |below |over |above |less than |more than |at least |up to |max |at most |no more than )*${NUM} ?${CU}`))) {
    const metres = /^(f)/.test(m[2]) ? Number(m[1]) * M_FT : Number(m[1]);
    if (/(over|above|more than|at least)/.test(m[0])) out.minClimbM = loosen(out.minClimbM, metres);
    else out.maxClimbM = tighten(out.maxClimbM, metres);
  }
  if (take(/\b(?:flat|no (?:elevation|climbing|climb|hills?|uphill)|pancake|no incline)\b/)) out.maxClimbM = tighten(out.maxClimbM, 100);
  if (take(/\b(?:(?:little|minimal|low|light|not (?:too )?much|barely any|hardly any|not a lot of|not too (?:much|steep)|no (?:big|major)) (?:elevation|climbing|climb|uphill|hills?|incline|steep(?:ness)?)|not (?:too )?steep|gentle slopes?|mostly flat|fairly flat|pretty flat|rolling)\b/)) out.maxClimbM = tighten(out.maxClimbM, 200);
  if (take(/\b(?:lots? of|a lot of|big|serious|major|plenty of|significant) (?:elevation|climbing|climb|uphill|hills?|incline)\b|\bsteep\b|\bvery hilly\b/)) out.minClimbM = loosen(out.minClimbM, 500);

  // ---- drive and distance away ---------------------------------------------------------------
  const driveRe = new RegExp(`(?:(?:under|less than|up to|no more than|about|around|within|max|maximum) )?${NUM} ?${TU}(?: of)?(?: a)? (?:drive|driving|away|out|from (?:here|me|home|where i am|my (?:place|house|location))|of (?:here|me|home|driving))\\b`);
  for (const m of takeAll(driveRe)) out.maxDriveMin = tighten(out.maxDriveMin, toHours(Number(m[1]), m[2]) * 60);
  for (const m of takeAll(new RegExp(`\\bdrive (?:of |time of |time |under |within |less than |up to )*${NUM} ?${TU}`))) out.maxDriveMin = tighten(out.maxDriveMin, toHours(Number(m[1]), m[2]) * 60);
  for (const m of takeAll(new RegExp(`within ${NUM} ?${TU}`))) out.maxDriveMin = tighten(out.maxDriveMin, toHours(Number(m[1]), m[2]) * 60);
  const awayRe = new RegExp(`(?:(?:under|less than|up to|no more than|about|around|within) )?${NUM} ?${DU} (?:away|from (?:here|me|home|where i am)|of (?:here|me|home)|radius|out)\\b`);
  for (const m of takeAll(awayRe)) out.maxAwayM = tighten(out.maxAwayM, toMetres(Number(m[1]), m[2]));
  for (const m of takeAll(new RegExp(`within ${NUM} ?${DU}\\b`))) out.maxAwayM = tighten(out.maxAwayM, toMetres(Number(m[1]), m[2]));

  // ---- hike length and time ------------------------------------------------------------------
  const apply = (lo: number | null, hi: number | null, unit: string) => {
    if (isTime(unit)) {
      if (hi !== null) out.maxHours = tighten(out.maxHours, hi);
      if (lo !== null) out.minHours = loosen(out.minHours, lo);
    } else {
      if (hi !== null) out.maxDistanceM = tighten(out.maxDistanceM, hi);
      if (lo !== null) out.minDistanceM = loosen(out.minDistanceM, lo);
    }
  };
  const value = (n: number, unit: string) => (isTime(unit) ? toHours(n, unit) : toMetres(n, unit));
  // A range: "3 to 5 miles", "1 to 2 hours", "between 30 and 45 minutes".
  for (const m of takeAll(new RegExp(`(?:between )?${NUM} ?${TU}? (?:to|and) ${NUM} ?${TU}\\b`))) {
    const unit = m[4] ?? m[2];
    if (unit) apply(value(Number(m[1]), unit), value(Number(m[3]), unit), unit);
  }
  for (const m of takeAll(new RegExp(`(?:between )?${NUM} ?${DU}? (?:to|and) ${NUM} ?${DU}\\b`))) {
    const unit = m[4] ?? m[2];
    if (unit) apply(value(Number(m[1]), unit), value(Number(m[3]), unit), unit);
  }
  for (const m of takeAll(new RegExp(`(?:(${MAX_Q}|${MIN_Q}) ?)${NUM} ?(${TU.slice(1, -1)}|${DU.slice(1, -1)})\\b`))) {
    const v = value(Number(m[2]), m[3]);
    if (new RegExp(`^${MIN_Q}$`).test(m[1])) apply(v, null, m[3]);
    else apply(null, v, m[3]);
  }
  for (const m of takeAll(new RegExp(`${NUM} ?(${TU.slice(1, -1)}|${DU.slice(1, -1)}) (?:or (?:less|under|fewer|shorter)|max|maximum|tops|at most|or so max)\\b`))) apply(null, value(Number(m[1]), m[2]), m[2]);
  for (const m of takeAll(new RegExp(`${NUM} ?(${TU.slice(1, -1)}|${DU.slice(1, -1)}) (?:or (?:more|longer|over)|plus|minimum|at least)\\b`))) apply(value(Number(m[1]), m[2]), null, m[2]);
  // "about 3 miles", "a 2 hour hike": a target, read as 60% to 130% of it.
  for (const m of takeAll(new RegExp(`${NUM} ?(${TU.slice(1, -1)}|${DU.slice(1, -1)})(?: ?(?:long|hike|hikes|walk))?\\b`))) {
    const v = value(Number(m[1]), m[2]);
    apply(v * 0.6, v * 1.3, m[2]);
  }
  for (const m of takeAll(new RegExp(`${NUM} ?${CU}\\b`))) out.maxClimbM = tighten(out.maxClimbM, /^(f)/.test(m[2]) ? Number(m[1]) * M_FT : Number(m[1]));

  if (take(/\b(?:half[- ]day)\b/)) {
    out.minHours = loosen(out.minHours, 2);
    out.maxHours = tighten(out.maxHours, 4);
  }
  if (take(/\b(?:all[- ]day|full[- ]day|whole day|epic|big day|long day|long hike|something long|a long one)\b/)) out.minHours = loosen(out.minHours, 4);
  if (take(/\b(?:quick|short|brief|fast|speedy|little|small|tiny|bite[- ]sized|not (?:too )?long|nothing long|before dinner|lunch break)\b(?= ?(?:one|hike|walk|trail|loop|outing|trip|stroll|workout|option)|$|\s)/)) out.maxHours = tighten(out.maxHours, QUICK_HOURS);

  // ---- clock times and days ------------------------------------------------------------------
  for (const m of takeAll(/\b(?:at|around|starting at|start at|starting|about|from|leave at|leaving at|after|by)? ?(\d{1,2})(?::(\d{2}))? ?(am|pm|a\.m\.?|p\.m\.?)(?=\s)/)) clock(Number(m[1]), Number(m[2] ?? 0), m[3].replace(/\./g, ""));
  for (const m of takeAll(/\b(?:at|around|starting at|after|leave at) (\d{1,2}):(\d{2})\b/)) clock(Number(m[1]), Number(m[2]), undefined);
  for (const m of takeAll(/\b(?:at|around|after|starting at|leave at) (\d{1,2})\b(?!\.\d)/)) clock(Number(m[1]), 0, undefined);

  if (take(/\btomorrow\b/)) day = 1;
  if (take(/\b(?:this |the )?weekend\b/)) day = (6 - today.getDay() + 7) % 7 === 0 || today.getDay() === 0 ? 0 : (6 - today.getDay() + 7) % 7;
  const wd = take(/\b(?:on |this |next |coming )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s?\b/);
  if (wd) day = (WEEKDAYS.indexOf(wd[1]) - today.getDay() + 7) % 7;
  if (take(/\b(?:today)\b/)) day = day ?? 0;
  if (kind === null && day !== null && day > 0) kind = "morning";
  if (kind !== null || day !== null) {
    const start: AskStart = { kind: kind ?? "now", dayOffset: day !== null && day > 0 ? day : null, hour, minute };
    out.start = start;
  }

  // ---- a place name (before the lexicon, so "Muir Woods" is a place and not shade) ------------
  const PLACE_STOP = new Set([...STOP, "home", "work", "town", "there", "city", "area", "today", "tonight"]);
  const lexiconHit = (w: string) =>
    [...DIFFICULTY_LEX.map((x) => x[0]), ...SHAPE_LEX.map((x) => x[0]), ...ATTRACTION_LEX.map((x) => x[0]), ...SOFT_LEX.map((x) => x[0])].some((re) => re.test(w));
  const placeMatch = t.match(/\b(?:near|close to|around|outside of?|north of|south of|east of|west of|in|by|from|at|to|visit|visiting|up in|down in) ((?:[a-z'.-]+ ?){1,5})/);
  if (placeMatch) {
    const words = placeMatch[1].trim().split(/\s+/);
    const name: string[] = [];
    for (const w of words) {
      if (PLACE_STOP.has(w) || /^\d/.test(w) || (name.length === 0 && lexiconHit(w)) || (name.length > 0 && (DIFFICULTY_LEX.concat(SHAPE_LEX as never).some(([re]) => re.test(w))))) break;
      name.push(w);
    }
    if (name.length) {
      out.near = name.join(" ");
      t = t.replace(placeMatch[0].slice(0, placeMatch[0].indexOf(name[0]) + name.join(" ").length), " ");
    }
  }

  // ---- lexicon -------------------------------------------------------------------------------
  for (const [re, ds] of DIFFICULTY_LEX) if (take(re)) for (const d of ds) if (!out.difficulty.includes(d)) out.difficulty.push(d);
  for (const [re, s] of SHAPE_LEX) if (take(re) && !out.shape.includes(s)) out.shape.push(s);
  for (const [re, a] of ATTRACTION_LEX) if (take(re) && !out.attractions.includes(a)) out.attractions.push(a);
  if (take(REQUIRED_SHADE)) {
    out.shadeRequired = true;
    out.soft.push("shade");
  }
  for (const [re, s] of SOFT_LEX) if (take(re) && !out.soft.includes(s)) out.soft.push(s);
  if (take(/\b(?:dogs?|dog[- ]friendly|dog[- ]walking|pups?|puppy|puppies|canine|leash(?:ed)?|with my dog)\b/)) out.dogs = true;
  if (take(/\b(?:kids?|children|child|toddlers?|family|families|little ones?|my (?:son|daughter|kids)|child[- ]friendly|kid[- ]friendly)\b/)) out.kids = true;
  if (take(/\b(?:strollers?|prams?|buggy|buggies|baby carriage|jogging stroller)\b/)) out.stroller = true;
  if (take(/\b(?:wheelchairs?|accessible|accessibility|ada|mobility|paved)\b/)) out.wheelchair = true;
  if (take(/\b(?:no rain|not (?:going to )?rain(?:ing|y)?|without rain|dry|rain[- ]free|won'?t rain|avoid(?:ing)? (?:the )?rain|not wet)\b/)) out.noRain = true;
  if (take(/\b(?:not (?:too |very |that )?(?:hot|warm)|cool(?:er)?|mild|avoid(?:ing)? (?:the )?heat|beat the heat|escape the heat|cold|breezy|chilly)\b/)) out.notHot = true;
  if (take(/\b(?:close|closer|nearby|near me|close by|close to me|near here|near home|not far|local|around here|close to home|short drive|short drive away)\b/)) out.maxDriveMin = tighten(out.maxDriveMin, CLOSE_DRIVE_MIN);

  out.unparsed = t
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w) && !/^[\d.:]+$/.test(w) && w.length > 1);
  return out;
}

/** True when a request reads as a change to the last one ("shorter", "with a view", "dog friendly"). */
export const isFollowUp = (text: string) =>
  /^\s*(?:and |but |also |ok |okay |actually |can you |could you |how about |what about |make it |something |one |a |an |maybe |try )*(?:shorter|longer|closer|nearer|easier|harder|flatter|steeper|quicker|faster|more |less |with |without |no |not |that'?s |too |something else|another|different|dog|kid|shad|view|water)/i.test(text.replace(/[,.!]/g, " "));

/** "Something else", "another one", "next": show the next picks for the same request. */
export const asksForMore = (text: string) => /^\s*(?:something|anything|one|how about|show me|give me|try)?\s*(?:else|another|different|next|more options|others?|again)\b|\bsomething else\b|\banother (?:one|option)\b/i.test(text);

/**
 * Applies a follow-up to the last intent: relative words ("shorter") scale the old numbers, and
 * whatever the new words say overrides or adds to it. The old request stays otherwise.
 */
export function refineIntent(prev: AskIntent, text: string, today: Date = new Date()): AskIntent {
  const next = parseAsk(text, today);
  const out: AskIntent = { ...prev, soft: [...prev.soft], difficulty: [...prev.difficulty], shape: [...prev.shape], attractions: [...prev.attractions], unparsed: next.unparsed };
  const lower = text.toLowerCase();
  const scaled = (v: number | null, f: number) => (v === null ? null : v * f);
  if (/\b(shorter|quicker|faster|less time)\b/.test(lower)) {
    out.maxHours = (prev.maxHours ?? 2) * 0.7;
    out.maxDistanceM = scaled(prev.maxDistanceM, 0.7);
    out.minHours = null;
    out.minDistanceM = null;
  }
  if (/\b(longer|more time|bigger)\b/.test(lower)) {
    out.minHours = prev.minHours ?? (prev.maxHours ? prev.maxHours * 0.9 : 1.5);
    out.maxHours = null;
    out.maxDistanceM = null;
    out.minDistanceM = scaled(prev.minDistanceM ?? prev.maxDistanceM, 1);
  }
  if (/\b(closer|nearer|less far|less driving)\b/.test(lower)) {
    out.maxDriveMin = Math.max(5, Math.round((prev.maxDriveMin ?? CLOSE_DRIVE_MIN * 2) / 2));
    out.maxAwayM = scaled(prev.maxAwayM, 0.5);
  }
  if (/\b(easier|gentler|less steep|flatter|less climbing)\b/.test(lower)) {
    out.difficulty = ["easy"];
    out.maxClimbM = prev.maxClimbM === null ? 150 : prev.maxClimbM * 0.6;
  }
  if (/\b(harder|steeper|tougher|more challenging|more climbing)\b/.test(lower)) {
    out.difficulty = prev.difficulty.includes("hard") ? ["hard"] : ["moderate", "hard"];
    out.minClimbM = Math.max(prev.minClimbM ?? 0, 300);
    out.maxClimbM = null;
  }
  for (const d of next.difficulty) if (!out.difficulty.includes(d) && !/\b(easier|harder)\b/.test(lower)) out.difficulty.push(d);
  for (const s of next.shape) if (!out.shape.includes(s)) out.shape.push(s);
  for (const a of next.attractions) if (!out.attractions.includes(a)) out.attractions.push(a);
  for (const s of next.soft) if (!out.soft.includes(s)) out.soft.push(s);
  out.dogs ||= next.dogs;
  out.kids ||= next.kids;
  out.stroller ||= next.stroller;
  out.wheelchair ||= next.wheelchair;
  out.shadeRequired ||= next.shadeRequired;
  out.backBeforeSunset ||= next.backBeforeSunset;
  out.noRain ||= next.noRain;
  out.notHot ||= next.notHot;
  for (const k of ["minDistanceM", "maxDistanceM", "maxClimbM", "minClimbM", "maxHours", "minHours", "maxAwayM", "maxDriveMin"] as const) {
    if (next[k] !== null && !/\b(shorter|longer|closer|easier|harder)\b/.test(lower)) out[k] = next[k];
  }
  if (next.start) out.start = next.start;
  if (next.near) out.near = next.near;
  return out;
}
