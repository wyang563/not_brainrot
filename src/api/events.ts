import { Hono } from 'hono';
import { ok, parseJson } from '../lib/api';
import {
  clearTelemetryHistory,
  getTelemetryStats,
  ingestTelemetryEvents,
  saveTelemetrySettings,
} from '../lib/telemetry';
import { TelemetryBatchSchema, TelemetrySettingsSchema } from '../lib/validations';

export const eventsApi = new Hono();

eventsApi.post('/', async (c) => {
  const parsed = await parseJson(c, TelemetryBatchSchema);
  if (!parsed.ok) return parsed.response;
  const result = ingestTelemetryEvents(parsed.data.events);
  return ok(c, result);
});

eventsApi.get('/stats', (c) => {
  return ok(c, getTelemetryStats());
});

eventsApi.delete('/', (c) => {
  return ok(c, clearTelemetryHistory());
});

eventsApi.put('/settings', async (c) => {
  const parsed = await parseJson(c, TelemetrySettingsSchema);
  if (!parsed.ok) return parsed.response;
  return ok(c, saveTelemetrySettings(parsed.data));
});
