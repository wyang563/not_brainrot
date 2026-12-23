import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getDb } from '../src/db';
import { listTrials, readDiscoverySettings } from '../src/lib/discovery';
import { createFeed, createTrial, feedRow, json, request, resetDb } from './helpers';

const act = (body: object) => json('POST', '/api/discovery/actions', body);
const save = (body: object) => json('PUT', '/api/discovery/settings', body);

beforeEach(() => {
  resetDb();
  vi.stubEnv('DISCOVER_SHARE', '0.5');
  vi.stubEnv('REDLIB_URL', 'http://local');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('seeds only unsaved settings from the environment and never fetches on save', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubEnv('DISCOVER_SHARE', 'bad');
  expect(readDiscoverySettings().share).toBe(50);
  vi.stubEnv('DISCOVER_SHARE', '0');
  expect(readDiscoverySettings().enabled).toBe(false);
  expect((await save({ enabled: true, share: 20, breadth: 21 })).status).toBe(400);
  const settings = { enabled: true, share: 25, breadth: 4 };
  expect((await save(settings)).status).toBe(200);
  vi.stubEnv('DISCOVER_SHARE', '1');
  expect(readDiscoverySettings()).toEqual(settings);
  await save({ ...settings, share: 0 });
  expect(readDiscoverySettings().enabled).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it('validates on Try now, scans only on Follow, and guards ordinary feed APIs', async () => {
  createFeed({ sourceKind: 'REDDIT', url: 'https://www.reddit.com/r/analog/' });
  getDb().exec(`INSERT INTO RelatedSubreddit VALUES ('analog','film','Film',5000,'Related',0)`);
  const fetch = vi.fn(async () => new Response(`<aside><p id="sub_name">r/film</p><label>Members</label><div title="5000">5k</div>
    <details class="widget"><summary class="widget_title">Related</summary><ul class="widget_communities">
    <li><a href="/r/camera">camera</a><span class="widget_members" title="4000 members">4k</span></li></ul></details></aside>`));
  vi.stubGlobal('fetch', fetch);
  const { feedId } = (await (await act({ action: 'try', sub: 'film' })).json()).data;
  expect(feedId).toBeTruthy();
  expect((await (await request('/api/feeds')).json()).data).toHaveLength(1);
  expect((await json('PATCH', `/api/feeds/${feedId}`, { name: 'bad' })).status).toBe(404);
  expect((await json('DELETE', `/api/feeds/${feedId}`)).status).toBe(404);
  expect((await json('POST', '/api/feeds', { url: 'https://reddit.com/r/film/new', name: 'Film', topics: ['NEWS'] })).status).toBe(409);
  expect(getDb().prepare('SELECT * FROM RelatedSubreddit').all()).toHaveLength(1);
  expect((await act({ action: 'follow', feedId })).status).toBe(200);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(getDb().prepare('SELECT * FROM RelatedSubreddit').all()).toHaveLength(2);
  expect((await act({ action: 'dismiss', feedId })).status).toBe(409);
  expect(feedRow(feedId)).not.toBeNull();
  expect((await act({ action: 'block', sub: 'camera' })).status).toBe(200);
  expect((await act({ action: 'try', sub: 'camera' })).status).toBe(409);
});

it('retires on the third distinct hide and preserves hidden links', async () => {
  const feedId = createTrial('film');
  for (const i of [1, 1, 2, 3]) {
    const res = await json('POST', '/api/hidden-links', { url: `https://reddit.com/r/Film/comments/abcd${i}/` });
    expect((await res.json()).data.retiredFeedId).toBe(i === 3 ? feedId : undefined);
  }
  expect(listTrials(Date.now())).toEqual([]);
  expect(getDb().prepare('SELECT * FROM HiddenLink').all()).toHaveLength(3);
  expect(getDb().prepare('SELECT status FROM SubredditCandidate').get()).toEqual({ status: 'PASSED' });
  expect((await act({ action: 'dismiss', feedId: createTrial('camera') })).status).toBe(200);
  expect(getDb().prepare(`SELECT status FROM SubredditCandidate WHERE sub='camera'`).get()).toEqual({ status: 'BLOCKED' });
});
