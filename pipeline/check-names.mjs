// Checks how the pipeline folds hike and place names, in Latin and other scripts.
//   node pipeline/check-names.mjs
import { normalizeName } from "./lib/hikes.mjs";
import { normalize } from "./lib/places.mjs";

let failed = 0;
let passed = 0;
const check = (label, got, want) => {
  if (got === want) passed++;
  else {
    failed++;
    console.log(`FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
};

// Both keep letters and digits in any script; accents, vowel marks and punctuation go.
for (const [name, want] of [
  ["Cañada  del Oso (West)", "canada del oso west"],
  ["Trail #12", "trail 12"],
  ["富士山", "富士山"],
  ["高尾山・6号路", "高尾山 6号路"],
  ["جبل طويق", "جبل طويق"],
  ["جَبَل طُوَيْق", "جبل طويق"],
  ["Гора Эльбрус", "гора эльбрус"],
  ["Тропа №5", "тропа no5"],
  ["—", ""],
]) {
  check(`hike "${name}"`, normalizeName(name), want);
  check(`place "${name}"`, normalize(name), want);
}

// A Japanese voicing mark is not a word break, composed or not.
check("hike, voiced kana", normalizeName("ながの"), normalizeName("ながの".normalize("NFD")));
check("hike, voiced kana stays one word", normalizeName("ながの").includes(" "), false);

// Two different names never fold to the same text.
check("hike, different names", normalizeName("富士山") === normalizeName("高尾山"), false);

// Places still spell out abbreviations and drop "the".
check("place, abbreviations", normalize("The Mt. Tamalpais Trl & Ck"), "mount tamalpais trail and creek");

console.log(`names: ${passed} of ${passed + failed} checks pass`);
process.exit(failed ? 1 : 0);
