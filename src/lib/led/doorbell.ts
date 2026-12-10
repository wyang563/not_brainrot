import { getLedAuthToken } from './auth';

export interface DoorbellClient {
  enabled(): boolean;
  ring(ttlMs?: number): Promise<void>;
  clear(): Promise<void>;
}

export function getDoorbellUrl(): string {
  return (process.env.LED_DOORBELL_URL ?? '').trim();
}

async function postDoorbell(ttlMs: number): Promise<void> {
  const url = getDoorbellUrl();
  if (!url) return;
  const token = getLedAuthToken();
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ttlMs }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      console.warn(`[led] doorbell POST (${ttlMs}ms) failed: HTTP ${res.status}`);
    }
  } catch (err) {
    console.warn(`[led] doorbell POST (${ttlMs}ms) error:`, err instanceof Error ? err.message : err);
  }
}

export const defaultDoorbellClient: DoorbellClient = {
  enabled: () => getDoorbellUrl().length > 0,
  ring: (ttlMs = 45_000) => postDoorbell(ttlMs),
  clear: () => postDoorbell(0),
};
