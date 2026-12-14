const REFRESH_URL = 'https://not-brainrot.fly.dev/api/feed-items/refresh';
const WINDOW_START_MIN = 15;
const WINDOW_LENGTH_MIN = 15; // :15 through :29 inclusive (0–15 min jitter window)
const MAX_SECOND_JITTER_MS = 60_000;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pickTargetMinute(hourKey) {
  // Murmur3 32-bit finalizer for well-distributed pseudo-random minutes per hour.
  let h = (hourKey ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return WINDOW_START_MIN + (h % WINDOW_LENGTH_MIN);
}

async function triggerRefresh(maxJitterMs, env) {
  const jitterMs = maxJitterMs > 0 ? Math.floor(Math.random() * maxJitterMs) : 0;
  if (jitterMs > 0) {
    console.log(`[cron] Sub-minute jitter delay: ${Math.round(jitterMs / 1000)}s`);
    await sleep(jitterMs);
  }

  const headers = { 'content-type': 'application/json' };
  const secret = env?.CRON_SECRET?.trim();
  if (secret) headers.authorization = `Bearer ${secret}`;

  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(REFRESH_URL, {
        method: 'POST',
        headers,
        body: '{}',
        signal: AbortSignal.timeout(240_000),
      });
      const text = await res.text();
      if (res.ok) {
        console.log(`[cron] Refresh OK (attempt ${attempt}): ${text}`);
        return;
      }
      lastError = new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }

    console.warn(`[cron] Attempt ${attempt}/${MAX_ATTEMPTS} failed: ${lastError.message}`);
    if (attempt < MAX_ATTEMPTS) await sleep(RETRY_DELAY_MS);
  }

  throw lastError;
}

export default {
  async scheduled(controller, env, _ctx) {
    if (controller.cron === 'manual-test') {
      await triggerRefresh(0, env);
      return;
    }

    const scheduledAt = new Date(controller.scheduledTime);
    const hourKey = Math.floor(controller.scheduledTime / 3_600_000);
    const targetMinute = pickTargetMinute(hourKey);
    const currentMinute = scheduledAt.getUTCMinutes();

    if (currentMinute !== targetMinute) return;

    console.log(
      `[cron] Hour ${scheduledAt.toISOString().slice(0, 13)}:00Z selected minute :${String(targetMinute).padStart(2, '0')}`,
    );
    await triggerRefresh(MAX_SECOND_JITTER_MS, env);
  },
};
