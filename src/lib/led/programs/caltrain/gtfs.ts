import { inflateRawSync } from 'node:zlib';
import type { FetchLike } from '../../location';
import {
  classifyCaltrainTier,
  getCaltrainStation,
  getStationTrackFrac,
  type CaltrainDirection,
  type CaltrainTier,
} from './stations';

export const CALTRAIN_GTFS_URL = 'https://data.trilliumtransit.com/gtfs/caltrain-ca-us/caltrain-ca-us.zip';
export const CALTRAIN_GTFS_TTL_MS = 24 * 60 * 60 * 1000;
const PACIFIC_TZ = 'America/Los_Angeles';

export interface GtfsStopCall {
  stationId: string;
  /** Seconds since midnight Pacific time (may exceed 86400 for post-midnight trips). */
  secOfDay: number;
  trackFrac: number;
}

export interface GtfsTripSchedule {
  tripId: string;
  trainNum: string;
  serviceId: string;
  direction: CaltrainDirection;
  tier: CaltrainTier;
  calls: GtfsStopCall[];
}

export interface GtfsCalendarRule {
  serviceId: string;
  /** Sunday=0 .. Saturday=6 active flags */
  days: [boolean, boolean, boolean, boolean, boolean, boolean, boolean];
  startDate: string; // YYYYMMDD
  endDate: string; // YYYYMMDD
}

export interface GtfsCalendarException {
  serviceId: string;
  date: string; // YYYYMMDD
  exceptionType: 1 | 2;
}

export interface CaltrainGtfsData {
  fetchedAt: number;
  /** Maps child platform stop_id (e.g. "70111") -> parent station_id (e.g. "hillsdale"). */
  stopToStation: Map<string, string>;
  calendars: GtfsCalendarRule[];
  exceptions: GtfsCalendarException[];
  trips: GtfsTripSchedule[];
}

export interface ScheduledTrain {
  tripId: string;
  trainNum: string;
  direction: CaltrainDirection;
  tier: CaltrainTier;
  trackFrac: number;
}

export interface ScheduledDeparture {
  tripId: string;
  trainNum: string;
  direction: CaltrainDirection;
  tier: CaltrainTier;
  /** Departure/arrival timestamp at target station in epoch milliseconds. */
  departureMs: number;
  /** Origin terminal departure timestamp in epoch milliseconds (used to detect cancelled trips absent from 511). */
  originDepartureMs: number;
}

/**
 * Minimal zero-dependency ZIP reader supporting Stored (0) and Deflate (8) entries.
 * Parses the End-of-Central-Directory + Central Directory headers cleanly.
 */
export function unzipEntries(zipBuf: Uint8Array, wantedFiles?: ReadonlySet<string>): Map<string, Buffer> {
  const buf = Buffer.isBuffer(zipBuf) ? zipBuf : Buffer.from(zipBuf);
  const out = new Map<string, Buffer>();

  // Locate End of Central Directory (signature 0x06054b50) within the last 64KB
  const minPos = Math.max(0, buf.length - 65557);
  let eocdPos = -1;
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error('Invalid ZIP archive: EOCD signature not found');
  }

  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);

  let pos = cdOffset;
  for (let n = 0; n < totalEntries && pos + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (wantedFiles && !wantedFiles.has(name)) continue;
    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const compressed = buf.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      out.set(name, Buffer.from(compressed));
    } else if (method === 8) {
      out.set(name, inflateRawSync(compressed));
    }
  }

  return out;
}

/** Simple RFC-4180 CSV parser (handles quoted fields and UTF-8 BOM). */
export function parseCsv(text: string): Array<Record<string, string>> {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field);
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }

  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim());
  const out: Array<Record<string, string>> = [];
  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < header.length; c++) {
      obj[header[c]] = (cols[c] ?? '').trim();
    }
    out.push(obj);
  }
  return out;
}

function parseGtfsTimeSec(hms: string): number | null {
  const parts = hms.split(':');
  if (parts.length !== 3) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = Number(parts[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return null;
  return h * 3600 + m * 60 + s;
}

export function parseCaltrainGtfsZip(zipBuf: Uint8Array, fetchedAt = Date.now()): CaltrainGtfsData {
  const wanted = new Set([
    'stops.txt',
    'routes.txt',
    'calendar.txt',
    'calendar_dates.txt',
    'trips.txt',
    'stop_times.txt',
  ]);
  const files = unzipEntries(zipBuf, wanted);

  const stopToStation = new Map<string, string>();
  const stopsText = files.get('stops.txt')?.toString('utf8') ?? '';
  for (const row of parseCsv(stopsText)) {
    const id = row.stop_id;
    if (!id) continue;
    if (row.parent_station && getCaltrainStation(row.parent_station)) {
      stopToStation.set(id, row.parent_station);
      if (row.stop_code) stopToStation.set(row.stop_code, row.parent_station);
    } else if (getCaltrainStation(id)) {
      stopToStation.set(id, id);
    }
  }

  const routeNames = new Map<string, string>();
  const routesText = files.get('routes.txt')?.toString('utf8') ?? '';
  for (const row of parseCsv(routesText)) {
    if (row.route_id) {
      routeNames.set(row.route_id, `${row.route_short_name ?? ''} ${row.route_long_name ?? ''}`.trim());
    }
  }

  const calendars: GtfsCalendarRule[] = [];
  const calText = files.get('calendar.txt')?.toString('utf8') ?? '';
  for (const row of parseCsv(calText)) {
    if (!row.service_id) continue;
    calendars.push({
      serviceId: row.service_id,
      days: [
        row.sunday === '1',
        row.monday === '1',
        row.tuesday === '1',
        row.wednesday === '1',
        row.thursday === '1',
        row.friday === '1',
        row.saturday === '1',
      ],
      startDate: row.start_date || '20000101',
      endDate: row.end_date || '20991231',
    });
  }

  const exceptions: GtfsCalendarException[] = [];
  const exText = files.get('calendar_dates.txt')?.toString('utf8') ?? '';
  for (const row of parseCsv(exText)) {
    const et = Number(row.exception_type);
    if (row.service_id && row.date && (et === 1 || et === 2)) {
      exceptions.push({ serviceId: row.service_id, date: row.date, exceptionType: et });
    }
  }

  const tripMeta = new Map<
    string,
    { tripId: string; trainNum: string; serviceId: string; direction: CaltrainDirection; tier: CaltrainTier }
  >();
  const tripsText = files.get('trips.txt')?.toString('utf8') ?? '';
  for (const row of parseCsv(tripsText)) {
    if (!row.trip_id || !row.service_id) continue;
    const trainNum = row.trip_short_name || row.trip_id;
    const headsign = (row.trip_headsign ?? '').toLowerCase();
    const direction: CaltrainDirection =
      row.direction_id === '1' || headsign.includes('gilroy') || headsign.includes('tamien') ? 'S' : 'N';
    const routeName = routeNames.get(row.route_id) ?? '';
    tripMeta.set(row.trip_id, {
      tripId: row.trip_id,
      trainNum,
      serviceId: row.service_id,
      direction,
      tier: classifyCaltrainTier(routeName, trainNum),
    });
  }

  const callsByTrip = new Map<string, Array<{ seq: number; call: GtfsStopCall }>>();
  const stText = files.get('stop_times.txt')?.toString('utf8') ?? '';
  for (const row of parseCsv(stText)) {
    if (!row.trip_id || !tripMeta.has(row.trip_id)) continue;
    const stationId = stopToStation.get(row.stop_id);
    if (!stationId) continue;
    const secOfDay = parseGtfsTimeSec(row.departure_time || row.arrival_time || '');
    if (secOfDay === null) continue;
    const seq = Number(row.stop_sequence) || 0;
    let list = callsByTrip.get(row.trip_id);
    if (!list) {
      list = [];
      callsByTrip.set(row.trip_id, list);
    }
    list.push({
      seq,
      call: {
        stationId,
        secOfDay,
        trackFrac: getStationTrackFrac(stationId),
      },
    });
  }

  const trips: GtfsTripSchedule[] = [];
  for (const [tripId, meta] of tripMeta) {
    const raw = callsByTrip.get(tripId);
    if (!raw || raw.length < 2) continue;
    raw.sort((a, b) => a.seq - b.seq);
    trips.push({
      ...meta,
      calls: raw.map((r) => r.call),
    });
  }

  return { fetchedAt, stopToStation, calendars, exceptions, trips };
}

interface PacificClock {
  ymd: string;
  dayOfWeek: number; // 0=Sun..6=Sat
  secOfDay: number;
  midnightEpochMs: number;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getPacificClock(now: Date): PacificClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: PACIFIC_TZ,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  let y = '2026';
  let m = '01';
  let d = '01';
  let wd = 1;
  let hh = 0;
  let mm = 0;
  let ss = 0;
  for (const p of parts) {
    if (p.type === 'year') y = p.value;
    else if (p.type === 'month') m = p.value;
    else if (p.type === 'day') d = p.value;
    else if (p.type === 'weekday') wd = WEEKDAY_INDEX[p.value.slice(0, 3)] ?? 1;
    else if (p.type === 'hour') hh = Number(p.value) % 24;
    else if (p.type === 'minute') mm = Number(p.value) % 60;
    else if (p.type === 'second') ss = Number(p.value) % 60;
  }

  const secOfDay = hh * 3600 + mm * 60 + ss;
  const midnightEpochMs = now.getTime() - secOfDay * 1000;
  return { ymd: `${y}${m}${d}`, dayOfWeek: wd, secOfDay, midnightEpochMs };
}

export function getActiveServiceIds(gtfs: CaltrainGtfsData, ymd: string, dayOfWeek: number): Set<string> {
  const active = new Set<string>();
  for (const cal of gtfs.calendars) {
    if (cal.days[dayOfWeek] && ymd >= cal.startDate && ymd <= cal.endDate) {
      active.add(cal.serviceId);
    }
  }
  for (const ex of gtfs.exceptions) {
    if (ex.date !== ymd) continue;
    if (ex.exceptionType === 1) active.add(ex.serviceId);
    else if (ex.exceptionType === 2) active.delete(ex.serviceId);
  }
  // An empty holiday schedule is intentional. Only reuse weekdays past the last published date.
  if (!active.size && gtfs.calendars.every((cal) => cal.endDate < ymd) && gtfs.exceptions.every((ex) => ex.date < ymd)) {
    for (const cal of gtfs.calendars) {
      if (cal.days[dayOfWeek]) active.add(cal.serviceId);
    }
  }
  return active;
}

/**
 * Compute currently active trains (interpolated along the SF-SJ track) and upcoming departures
 * at `stationId` from the official Caltrain static GTFS schedule.
 * Handles post-midnight GTFS trips (`24:xx:xx` / `25:xx:xx`) on the previous service day between 00:00 and 04:00 Pacific.
 */
export function computeScheduledState(
  gtfs: CaltrainGtfsData,
  now: Date,
  stationId: string,
): { trains: ScheduledTrain[]; departures: ScheduledDeparture[] } {
  const clk = getPacificClock(now);
  const serviceWindows: Array<{ ymd: string; dayOfWeek: number; secOfDay: number; midnightEpochMs: number }> = [
    clk,
  ];

  // Between midnight and 4:00 AM Pacific, also inspect yesterday's service day for 24:xx / 25:xx trips!
  if (clk.secOfDay < 4 * 3600) {
    const yesterdayDate = new Date(now.getTime() - 24 * 3600 * 1000);
    const yClk = getPacificClock(yesterdayDate);
    serviceWindows.push({
      ymd: yClk.ymd,
      dayOfWeek: yClk.dayOfWeek,
      secOfDay: clk.secOfDay + 86_400,
      midnightEpochMs: clk.midnightEpochMs - 86_400 * 1000,
    });
  }

  const trains: ScheduledTrain[] = [];
  const departures: ScheduledDeparture[] = [];
  const seenTrains = new Set<string>();
  const seenDeps = new Set<string>();

  for (const win of serviceWindows) {
    const activeServices = getActiveServiceIds(gtfs, win.ymd, win.dayOfWeek);

    for (const trip of gtfs.trips) {
      if (!activeServices.has(trip.serviceId)) continue;
      const calls = trip.calls;
      const firstSec = calls[0].secOfDay;
      const lastSec = calls[calls.length - 1].secOfDay;
      const trainKey = `${win.ymd}|${trip.tripId}`;

      // 1. Is this train currently running along the corridor?
      if (!seenTrains.has(trainKey) && win.secOfDay >= firstSec - 30 && win.secOfDay <= lastSec + 30) {
        seenTrains.add(trainKey);
        let frac = calls[0].trackFrac;
        if (win.secOfDay >= lastSec) {
          frac = calls[calls.length - 1].trackFrac;
        } else {
          for (let i = 0; i < calls.length - 1; i++) {
            const a = calls[i];
            const b = calls[i + 1];
            if (win.secOfDay >= a.secOfDay && win.secOfDay <= b.secOfDay) {
              const span = Math.max(1, b.secOfDay - a.secOfDay);
              const u = (win.secOfDay - a.secOfDay) / span;
              frac = a.trackFrac + u * (b.trackFrac - a.trackFrac);
              break;
            }
          }
        }
        trains.push({
          tripId: trip.tripId,
          trainNum: trip.trainNum,
          direction: trip.direction,
          tier: trip.tier,
          trackFrac: Math.max(0.01, Math.min(0.99, frac)),
        });
      }

      // 2. Does this trip stop at the user's closest station in the future (and not as its final terminal)?
      for (let i = 0; i < calls.length - 1; i++) {
        const c = calls[i];
        if (c.stationId !== stationId) continue;
        if (c.secOfDay >= win.secOfDay - 30) {
          const depMs = win.midnightEpochMs + c.secOfDay * 1000;
          const depKey = `${trip.tripId}|${depMs}`;
          if (!seenDeps.has(depKey)) {
            seenDeps.add(depKey);
            departures.push({
              tripId: trip.tripId,
              trainNum: trip.trainNum,
              direction: trip.direction,
              tier: trip.tier,
              departureMs: depMs,
              originDepartureMs: win.midnightEpochMs + firstSec * 1000,
            });
          }
        }
        break;
      }
    }
  }

  departures.sort((a, b) => a.departureMs - b.departureMs);
  return { trains, departures };
}

let cachedGtfs: CaltrainGtfsData | null = null;
let inflightGtfs: Promise<CaltrainGtfsData> | null = null;

export function clearCaltrainGtfsCache(): void {
  cachedGtfs = null;
  inflightGtfs = null;
}

export async function getCaltrainGtfs(options: {
  force?: boolean;
  fetchFn?: FetchLike;
  signal?: AbortSignal;
} = {}): Promise<CaltrainGtfsData> {
  if (!options.force && cachedGtfs && Date.now() - cachedGtfs.fetchedAt < CALTRAIN_GTFS_TTL_MS) {
    return cachedGtfs;
  }
  if (!options.force && inflightGtfs) {
    return inflightGtfs;
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const load = (async () => {
    const res = await fetchImpl(CALTRAIN_GTFS_URL, {
      signal: options.signal,
      headers: { 'User-Agent': 'not-brainrot-led/1.0' },
    });
    if (!res.ok) {
      throw new Error(`Caltrain GTFS download failed (${res.status})`);
    }
    const arrayBuf = await res.arrayBuffer();
    const parsed = parseCaltrainGtfsZip(new Uint8Array(arrayBuf), Date.now());
    cachedGtfs = parsed;
    return parsed;
  })();

  inflightGtfs = load;
  try {
    return await load;
  } finally {
    if (inflightGtfs === load) inflightGtfs = null;
  }
}
