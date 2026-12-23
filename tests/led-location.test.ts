import { afterEach, expect, it, vi } from 'vitest';
import { maybeBackgroundSyncLocation } from '../client/led-location';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('measures cumulative movement from the last accepted location, even across skipped and failed updates', async () => {
  vi.useFakeTimers();
  const origin = { lat: 37, lon: -122, at: Date.now() };
  let marker = JSON.stringify(origin);
  let latitude = origin.lat;
  vi.stubGlobal('localStorage', {
    getItem: () => marker,
    setItem: (_key: string, value: string) => { marker = value; },
  });
  vi.stubGlobal('navigator', {
    geolocation: { getCurrentPosition: (ok: PositionCallback) => ok({ coords: { latitude, longitude: origin.lon } } as GeolocationPosition) },
  });
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: { skipped: true, location: origin } }))
    .mockResolvedValueOnce(new Response(null, { status: 500 }))
    .mockResolvedValueOnce(Response.json({ data: { location: { lat: 37.012, lon: -122 } } }));
  vi.stubGlobal('fetch', send);
  vi.advanceTimersByTime(16 * 60_000);
  latitude = 37.006;
  await maybeBackgroundSyncLocation();
  expect(send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(16 * 60_000);
  latitude = 37.012;
  await maybeBackgroundSyncLocation();
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(marker)).toEqual(origin);
  await maybeBackgroundSyncLocation();
  expect(JSON.parse(marker)).toEqual(origin);
  await maybeBackgroundSyncLocation();
  expect(JSON.parse(marker)).toEqual({ lat: latitude, lon: -122, at: Date.now() });
});
