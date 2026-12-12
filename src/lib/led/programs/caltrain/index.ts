import {
  getLedLocation,
  locationKey,
  subscribeLedLocation,
  type LedLocation,
} from '../../location';
import type { LedProgramDefinition, LedProgramInstance } from '../../program';
import {
  clearFive11FeedCache,
  fetchCaltrainSnapshot,
  FIVE11_MIN_POLL_MS,
  type CaltrainSnapshot,
} from './client';
import { CALTRAIN_FPS, renderCaltrainFrame } from './renderer';

/**
 * Poll 511.org VehicleMonitoring every 75 seconds (~48 req/hr, safely under 511's 60 req/hr quota)
 * while the Caltrain mini-program is actively streaming.
 */
export const CALTRAIN_POLL_INTERVAL_MS = FIVE11_MIN_POLL_MS;

export {
  clearFive11FeedCache,
  fetchCaltrainSnapshot,
  FIVE11_MIN_POLL_MS,
  mergeNextDepartureMs,
  parseFive11VehicleMonitoring,
  resolveFive11ApiKey,
} from './client';
export { clearCaltrainGtfsCache, computeScheduledState, parseCaltrainGtfsZip } from './gtfs';
export {
  CALTRAIN_CYCLE_TICKS,
  CALTRAIN_FPS,
  CALTRAIN_MAP_PANE_SEC,
  CALTRAIN_MAP_PANE_TICKS,
  CALTRAIN_PALETTE,
  CALTRAIN_STATIONS_PANE_SEC,
  CALTRAIN_STATIONS_PANE_TICKS,
  formatCountdownLabel,
  renderCaltrainFrame,
  renderCaltrainMapPane,
  renderCaltrainStationsPane,
} from './renderer';
export {
  CALTRAIN_STATIONS,
  classifyCaltrainTier,
  findClosestCaltrainStation,
  projectGeoToTrackFrac,
} from './stations';

let lastSnapshot: { key: string; snapshot: CaltrainSnapshot } | null = null;

export function clearCaltrainRuntimeCache(): void {
  lastSnapshot = null;
  clearFive11FeedCache();
}

export const caltrainProgram: LedProgramDefinition = {
  id: 'caltrain',
  name: 'Caltrain',
  kind: 'animation',
  description: 'Alternates between the SF Bay Area live map (20s, with LOC/EXP footer) and a scrolling all-stations track (10s).',
  create(width: number, height: number): LedProgramInstance {
    let location: LedLocation = getLedLocation();
    let snapshot: CaltrainSnapshot | null =
      lastSnapshot && lastSnapshot.key === locationKey(location) ? lastSnapshot.snapshot : null;
    let disposed = false;
    let abortCtrl: AbortController | null = null;
    let pollTimer: NodeJS.Timeout | null = null;
    const pixelScratch = new Uint8Array(width * height);

    const doFetch = async () => {
      if (disposed) return;
      abortCtrl?.abort();
      abortCtrl = new AbortController();
      const loc = location;
      try {
        const next = await fetchCaltrainSnapshot(loc, { signal: abortCtrl.signal });
        if (disposed) return;
        snapshot = next;
        lastSnapshot = { key: locationKey(loc), snapshot: next };
        console.log(
          `[led:caltrain] ${next.station.fullName} (${next.distanceMiles.toFixed(2)}mi) · ${next.trains.length} trains (${next.source})`,
        );
      } catch (err) {
        if (disposed || (err instanceof Error && err.name === 'AbortError')) return;
        const msg = err instanceof Error ? err.message : 'Caltrain fetch failed';
        console.warn(`[led:caltrain] Fetch error: ${msg}`);
      }
    };

    const schedulePoll = () => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(() => {
        void doFetch();
      }, CALTRAIN_POLL_INTERVAL_MS);
      pollTimer.unref?.();
    };

    const unsubscribe = subscribeLedLocation((nextLoc) => {
      if (disposed) return;
      const changed = locationKey(nextLoc) !== locationKey(location);
      location = nextLoc;
      if (changed) {
        snapshot = lastSnapshot && lastSnapshot.key === locationKey(nextLoc) ? lastSnapshot.snapshot : null;
        schedulePoll();
        void doFetch();
      }
    });

    void doFetch();
    schedulePoll();

    return {
      fps: CALTRAIN_FPS,
      render(tick: number) {
        return renderCaltrainFrame(width, height, snapshot, location, tick, Date.now(), pixelScratch);
      },
      dispose() {
        disposed = true;
        unsubscribe();
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        abortCtrl?.abort();
        abortCtrl = null;
      },
    };
  },
};
