import { Hono } from 'hono';
import { fail, ok, parseJson } from '../lib/api';
import { blockCandidate, DiscoveryConflict, finishTrial, readDiscoverySettings, saveDiscoverySettings, startTrial } from '../lib/discovery';
import { scanFollowedSubreddit, SidebarUnavailable } from '../lib/reddit-sidebar';
import { DiscoveryActionSchema, DiscoverySettingsSchema } from '../lib/validations';

export const discoveryApi = new Hono();

discoveryApi.put('/settings', async (c) => {
  const parsed = await parseJson(c, DiscoverySettingsSchema);
  if (!parsed.ok) return parsed.response;
  saveDiscoverySettings(parsed.data);
  return ok(c, readDiscoverySettings());
});

discoveryApi.post('/actions', async (c) => {
  const parsed = await parseJson(c, DiscoveryActionSchema);
  if (!parsed.ok) return parsed.response;
  const data = parsed.data;
  try {
    if ('feedId' in data) {
      const sub = finishTrial(data.feedId, data.action === 'follow' ? 'follow' : 'block');
      if (data.action === 'follow') await scanFollowedSubreddit(data.feedId);
      return ok(c, { sub, feedId: data.feedId });
    }
    if (data.action === 'try') return ok(c, { sub: data.sub, feedId: await startTrial(data.sub) });
    blockCandidate(data.sub);
    return ok(c, { sub: data.sub, feedId: null });
  } catch (err) {
    if (err instanceof DiscoveryConflict) return fail(c, err.message, 'CONSTRAINT', 409);
    if (err instanceof SidebarUnavailable) return fail(c, err.message, 'UPSTREAM_ERROR', 502);
    throw err;
  }
});
