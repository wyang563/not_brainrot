import { afterEach, expect, it, vi } from 'vitest';
// @ts-expect-error The standalone Cloudflare Worker is plain JavaScript.
import { LedDoorbell } from '../worker/led-doorbell/index.js';

afterEach(() => { vi.useRealTimers(); });

it.each([undefined, 0])('caches idle state (%s) while preserving wakes, expiry and clears', async (initial) => {
  vi.useFakeTimers();
  let stored = initial;
  const storage = {
    get: vi.fn(async () => stored),
    put: vi.fn(async (_key: string, value: number) => { stored = value; }),
  };
  let doorbell = new LedDoorbell({ storage });
  const url = 'https://example.com/wake';
  const poll = async () => (await doorbell.fetch(new Request(url))).text();
  const set = (ttlMs: number) => doorbell.fetch(new Request(url, { method: 'POST', body: JSON.stringify({ ttlMs }) }));
  expect(await poll()).toBe('0');
  expect(await poll()).toBe('0');
  expect(storage.get).toHaveBeenCalledTimes(1);
  await set(1000);
  doorbell = new LedDoorbell({ storage });
  expect(await poll()).toBe('1');
  vi.advanceTimersByTime(1000);
  expect(await poll()).toBe('0');
  await set(1000);
  await set(0);
  expect(await poll()).toBe('0');
  expect(storage.get).toHaveBeenCalledTimes(2);
  storage.put.mockRejectedValueOnce(new Error('offline'));
  await expect(set(1000)).rejects.toThrow('offline');
  expect(await poll()).toBe('0');
});
