import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { FetchLike, LedLocation } from '../../location';
import {
  computeScheduledState,
  getCaltrainGtfs,
  type CaltrainGtfsData,
} from './gtfs';
import {
  classifyCaltrainTier,
  findClosestCaltrainStation,
  projectGeoToTrackFrac,
  type CaltrainDirection,
  type CaltrainStation,
  type CaltrainTier,
} from './stations';

const FIVE11_VEHICLE_MONITORING_URL = 'https://api.511.org/transit/VehicleMonitoring';

export interface LiveTrainMarker {
  id: string;
  direction: CaltrainDirection;
  tier: CaltrainTier;
  /** Position along the SF (0.0) -> SJ (1.0) rail corridor. */
  trackFrac: number;
  live: boolean;
}

export interface CaltrainNextPair {
  /** Epoch ms of next Northbound (to SF) departure, or null if none upcoming. */
  nbMs: number | null;
  /** Epoch ms of next Southbound (to SJ) departure, or null if none upcoming. */
  sbMs: number | null;
}

export interface CaltrainSnapshot {
  fetchedAt: number;
  source: '511-live' | 'gtfs-schedule';
  station: CaltrainStation;
  distanceMiles: number;
  trains: LiveTrainMarker[];
  nextLocal: CaltrainNextPair;
  nextExpress: CaltrainNextPair;
}

/**
 * Resolve 511 SF Bay Open Data API key from env (`FIVE11_API_KEY`), with a local-dev fallback
 * to `~/.config/waybar/five11_api_key` (never read during Vitest).
 */
export function resolveFive11ApiKey(): string | null {
  const fromEnv = process.env.FIVE11_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  if (process.env.NODE_ENV === 'test') return null;
  try {
    const keyPath = path.join(homedir(), '.config', 'waybar', 'five11_api_key');
    const fromFile = readFileSync(keyPath, 'utf8').trim();
    return fromFile || null;
  } catch {
    return null;
  }
}

interface Five11Call {
  StopPointRef?: string;
  ExpectedArrivalTime?: string;
  ExpectedDepartureTime?: string;
  AimedArrivalTime?: string;
  AimedDepartureTime?: string;
}

interface Five11Journey {
  LineRef?: string;
  PublishedLineName?: string;
  DirectionRef?: string;
  FramedVehicleJourneyRef?: { DatedVehicleJourneyRef?: string };
  VehicleRef?: string;
  VehicleLocation?: { Latitude?: string | number; Longitude?: string | number };
  MonitoredCall?: Five11Call;
  OnwardCalls?: { OnwardCall?: Five11Call | Five11Call[] };
}

interface Five11VehicleActivity {
  MonitoredVehicleJourney?: Five11Journey;
}

interface Five11Response {
  Siri?: {
    ServiceDelivery?: {
      VehicleMonitoringDelivery?: {
        VehicleActivity?: Five11VehicleActivity | Five11VehicleActivity[];
      };
    };
  };
}

export interface ParsedFive11Feed {
  trains: LiveTrainMarker[];
  /** Live upcoming stop arrival timestamps keyed by `${stationId}|${tier}|${direction}` -> sorted epoch ms list. */
  stationEtas: Map<string, number[]>;
}

function asArray<T>(val: T | T[] | undefined): T[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function parseIsoMs(iso?: string): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Parse 511.org SIRI VehicleMonitoring JSON (handles UTF-8 BOM + single-item vs array quirks).
 */
export function parseFive11VehicleMonitoring(
  rawText: string,
  stopToStation: ReadonlyMap<string, string>,
  nowMs: number,
): ParsedFive11Feed {
  const clean = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const payload = JSON.parse(clean) as Five11Response;
  const activities = asArray(payload.Siri?.ServiceDelivery?.VehicleMonitoringDelivery?.VehicleActivity);

  const trains: LiveTrainMarker[] = [];
  const stationEtas = new Map<string, number[]>();

  for (const act of activities) {
    const j = act.MonitoredVehicleJourney;
    if (!j) continue;

    const lat = Number(j.VehicleLocation?.Latitude);
    const lon = Number(j.VehicleLocation?.Longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat === 0 || lon === 0) continue;

    const dirRaw = String(j.DirectionRef ?? '').toUpperCase();
    const direction: CaltrainDirection = dirRaw.startsWith('S') || dirRaw === '1' ? 'S' : 'N';
    const trainNum = j.FramedVehicleJourneyRef?.DatedVehicleJourneyRef || j.VehicleRef || '';
    const lineName = j.PublishedLineName || j.LineRef || '';
    const tier = classifyCaltrainTier(lineName, trainNum);
    const trackFrac = projectGeoToTrackFrac(lat, lon);

    trains.push({
      id: trainNum || `${direction}-${trains.length}`,
      direction,
      tier,
      trackFrac,
      live: true,
    });

    // Collect live predicted arrival times across MonitoredCall + OnwardCalls
    const allCalls: Five11Call[] = [];
    if (j.MonitoredCall) allCalls.push(j.MonitoredCall);
    for (const c of asArray(j.OnwardCalls?.OnwardCall)) allCalls.push(c);

    for (const call of allCalls) {
      const stopRef = call.StopPointRef ? String(call.StopPointRef) : '';
      const stationId = stopToStation.get(stopRef);
      if (!stationId) continue;
      const etaMs =
        parseIsoMs(call.ExpectedDepartureTime) ??
        parseIsoMs(call.ExpectedArrivalTime) ??
        parseIsoMs(call.AimedDepartureTime) ??
        parseIsoMs(call.AimedArrivalTime);
      if (etaMs === null || etaMs < nowMs - 30_000) continue;

      const key = `${stationId}|${tier}|${direction}`;
      let list = stationEtas.get(key);
      if (!list) {
        list = [];
        stationEtas.set(key, list);
      }
      list.push(etaMs);
    }
  }

  for (const list of stationEtas.values()) {
    list.sort((a, b) => a - b);
  }
  return { trains, stationEtas };
}

function pickEarliest(liveList: number[] | undefined, scheduledMs: number | null, nowMs: number): number | null {
  const live = liveList?.find((ms) => ms >= nowMs - 30_000) ?? null;
  if (live !== null && scheduledMs !== null) {
    return Math.min(live, scheduledMs);
  }
  return live ?? scheduledMs;
}

/**
 * Fetch a complete Caltrain snapshot for `location`:
 * 1. Auto-detects the closest station by exact GPS Haversine distance.
 * 2. Loads cached official Caltrain static GTFS schedule (free, no key).
 * 3. If `FIVE11_API_KEY` is configured, fetches live 511.org GPS train positions + live OnwardCalls ETAs
 *    and merges them with the static schedule (so origin-terminal upcoming trains are always included).
 */
export async function fetchCaltrainSnapshot(
  location: LedLocation,
  options: {
    now?: Date;
    fetchFn?: FetchLike;
    signal?: AbortSignal;
    apiKey?: string | null;
    gtfsData?: CaltrainGtfsData;
  } = {},
): Promise<CaltrainSnapshot> {
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const fetchImpl = options.fetchFn ?? fetch;

  const { station, distanceMiles } = findClosestCaltrainStation(location.lat, location.lon);
  const gtfs =
    options.gtfsData ??
    (await getCaltrainGtfs({
      fetchFn: fetchImpl,
      signal: options.signal,
    }));

  const sched = computeScheduledState(gtfs, now, station.id);

  // Determine scheduled earliest departures for LOC & EXP in both directions
  const findSched = (tier: CaltrainTier, dir: CaltrainDirection): number | null => {
    const match = sched.departures.find((d) => d.tier === tier && d.direction === dir);
    return match ? match.departureMs : null;
  };

  const schedLocN = findSched('local', 'N');
  const schedLocS = findSched('local', 'S');
  const schedExpN = findSched('express', 'N');
  const schedExpS = findSched('express', 'S');

  const apiKey = options.apiKey !== undefined ? options.apiKey : resolveFive11ApiKey();
  if (apiKey) {
    try {
      const url = `${FIVE11_VEHICLE_MONITORING_URL}?api_key=${encodeURIComponent(apiKey)}&agency=CT&format=json`;
      const res = await fetchImpl(url, {
        signal: options.signal,
        headers: { 'User-Agent': 'not-brainrot-led/1.0' },
      });
      if (res.ok) {
        const text = await res.text();
        const live = parseFive11VehicleMonitoring(text, gtfs.stopToStation, nowMs);
        return {
          fetchedAt: nowMs,
          source: '511-live',
          station,
          distanceMiles,
          trains: live.trains,
          nextLocal: {
            nbMs: pickEarliest(live.stationEtas.get(`${station.id}|local|N`), schedLocN, nowMs),
            sbMs: pickEarliest(live.stationEtas.get(`${station.id}|local|S`), schedLocS, nowMs),
          },
          nextExpress: {
            nbMs: pickEarliest(live.stationEtas.get(`${station.id}|express|N`), schedExpN, nowMs),
            sbMs: pickEarliest(live.stationEtas.get(`${station.id}|express|S`), schedExpS, nowMs),
          },
        };
      }
      // Do not include API key in warning logs
      console.warn(`[led:caltrain] 511 VehicleMonitoring HTTP ${res.status}; falling back to GTFS schedule`);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      const msg = err instanceof Error ? err.message : '511 fetch failed';
      console.warn(`[led:caltrain] 511 error (${msg}); falling back to GTFS schedule`);
    }
  }

  return {
    fetchedAt: nowMs,
    source: 'gtfs-schedule',
    station,
    distanceMiles,
    trains: sched.trains.map((t) => ({
      id: t.trainNum,
      direction: t.direction,
      tier: t.tier,
      trackFrac: t.trackFrac,
      live: false,
    })),
    nextLocal: { nbMs: schedLocN, sbMs: schedLocS },
    nextExpress: { nbMs: schedExpN, sbMs: schedExpS },
  };
}
