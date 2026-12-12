// Sunrise and sunset on the phone with NOAA's Solar Calculator algorithm (NOAA Global Monitoring
// Laboratory; Julian-century series after Meeus): the sun's declination and the equation of time,
// then the hour angle where the sun's centre sits 0.833 degrees below the horizon (refraction
// plus the sun's radius), refined at the event time. No service, works offline.
// app/test/sun-check.mjs compares it with SunCalc over every day of a year.

const R = Math.PI / 180;
const sin = (d: number) => Math.sin(d * R);
const cos = (d: number) => Math.cos(d * R);

/** Minutes after 00:00 UTC of the date for sunrise (dir -1) or sunset (dir 1); null when there is none. */
function event(midnightUtc: number, lat: number, lon: number, dir: -1 | 1): number | null {
  let minutes = 720 - 4 * lon; // first guess: solar noon (longitude positive east)
  for (let pass = 0; pass < 3; pass++) {
    const jd = midnightUtc / 86_400_000 + 2440587.5 + minutes / 1440;
    const T = (jd - 2451545) / 36525;
    const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
    const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
    const C = sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) + sin(2 * M) * (0.019993 - 0.000101 * T) + sin(3 * M) * 0.000289;
    const omega = 125.04 - 1934.136 * T;
    const lambda = L0 + C - 0.00569 - 0.00478 * sin(omega);
    const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
    const eps = eps0 + 0.00256 * cos(omega);
    const decl = Math.asin(sin(eps) * sin(lambda)) / R;
    const y = Math.tan((eps / 2) * R) ** 2;
    const eqTime =
      (4 / R) * (y * sin(2 * L0) - 2 * e * sin(M) + 4 * e * y * sin(M) * cos(2 * L0) - 0.5 * y * y * sin(4 * L0) - 1.25 * e * e * sin(2 * M));
    const cosHa = cos(90.833) / (cos(lat) * cos(decl)) - Math.tan(lat * R) * Math.tan(decl * R);
    if (cosHa > 1 || cosHa < -1) return null;
    minutes = 720 - 4 * lon - eqTime + dir * 4 * (Math.acos(cosHa) / R);
  }
  return minutes;
}

/** Sunrise and sunset for the calendar day of `day` (local), at a point. Null where the sun does not rise or set. */
export function sunTimes(day: Date, lat: number, lon: number): { sunrise: Date | null; sunset: Date | null } {
  const midnightUtc = Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());
  const rise = event(midnightUtc, lat, lon, -1);
  const set = event(midnightUtc, lat, lon, 1);
  return {
    sunrise: rise === null ? null : new Date(midnightUtc + rise * 60_000),
    sunset: set === null ? null : new Date(midnightUtc + set * 60_000),
  };
}
