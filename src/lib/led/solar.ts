/**
 * NOAA astronomical sunrise/sunset calculator for any (lat, lon, date, timeZone).
 * Pure math, zero external API calls, accurate to within ~1 minute globally.
 */

export interface SunTimes {
  sunrise: Date | null;
  sunset: Date | null;
  /** Compact 12-hour label without AM/PM, e.g. "7:12" */
  sunriseLabel: string;
  /** Compact 12-hour label without AM/PM, e.g. "4:51" */
  sunsetLabel: string;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const ZENITH_RAD = 90.833 * DEG2RAD; // Official sunrise/sunset including atmospheric refraction

function getLocalCalendarDate(date: Date, timeZone: string): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(date);
  let year = date.getUTCFullYear();
  let month = date.getUTCMonth() + 1;
  let day = date.getUTCDate();
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
  }
  return { year, month, day };
}

function julianDayForUtcDate(year: number, month: number, day: number): number {
  let y = year;
  let m = month;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + B - 1524.5;
}

function formatCompact12h(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);
  let hour = '';
  let minute = '';
  for (const p of parts) {
    if (p.type === 'hour') hour = p.value;
    else if (p.type === 'minute') minute = p.value;
  }
  return hour && minute ? `${hour}:${minute}` : '--:--';
}

/**
 * Compute sunrise & sunset UTC instants and compact local labels for a calendar day in `timeZone`.
 */
export function computeSunTimes(lat: number, lon: number, now: Date, timeZone: string): SunTimes {
  const { year, month, day } = getLocalCalendarDate(now, timeZone);

  // Estimate noon UTC on that local calendar date so the solar equation is evaluated near local solar noon.
  const jdMidnightUtc = julianDayForUtcDate(year, month, day);
  const jdSolarNoonApprox = jdMidnightUtc + 0.5 - lon / 360;
  const T = (jdSolarNoonApprox - 2451545.0) / 36525.0;

  // Geometric Mean Longitude & Mean Anomaly of the Sun (degrees)
  const L0 = (280.46646 + T * (36000.76983 + 0.0003032 * T)) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);

  const Mrad = M * DEG2RAD;
  const C =
    Math.sin(Mrad) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * Mrad) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * Mrad) * 0.000289;

  const trueLong = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG2RAD);

  const meanObliq = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const obliqCorr = meanObliq + 0.00256 * Math.cos(omega * DEG2RAD);

  const sinDecl = Math.sin(obliqCorr * DEG2RAD) * Math.sin(lambda * DEG2RAD);
  const declRad = Math.asin(Math.max(-1, Math.min(1, sinDecl)));

  const y = Math.tan((obliqCorr * DEG2RAD) / 2) ** 2;
  const L0rad = L0 * DEG2RAD;
  const eqTimeMin =
    4 *
    RAD2DEG *
    (y * Math.sin(2 * L0rad) -
      2 * e * Math.sin(Mrad) +
      4 * e * y * Math.sin(Mrad) * Math.cos(2 * L0rad) -
      0.5 * y * y * Math.sin(4 * L0rad) -
      1.25 * e * e * Math.sin(2 * Mrad));

  const latRad = lat * DEG2RAD;
  const cosHA = Math.cos(ZENITH_RAD) / (Math.cos(latRad) * Math.cos(declRad)) - Math.tan(latRad) * Math.tan(declRad);

  if (cosHA > 1 || cosHA < -1 || !Number.isFinite(cosHA)) {
    // Polar day or polar night
    return { sunrise: null, sunset: null, sunriseLabel: '--:--', sunsetLabel: '--:--' };
  }

  const haDeg = Math.acos(cosHA) * RAD2DEG;
  const solarNoonUtcMin = 720 - 4 * lon - eqTimeMin;
  const sunriseUtcMin = solarNoonUtcMin - 4 * haDeg;
  const sunsetUtcMin = solarNoonUtcMin + 4 * haDeg;

  const baseUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0);
  const sunrise = new Date(baseUtcMs + Math.round(sunriseUtcMin * 60_000));
  const sunset = new Date(baseUtcMs + Math.round(sunsetUtcMin * 60_000));

  return {
    sunrise,
    sunset,
    sunriseLabel: formatCompact12h(sunrise, timeZone),
    sunsetLabel: formatCompact12h(sunset, timeZone),
  };
}
