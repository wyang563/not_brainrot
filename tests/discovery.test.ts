import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getDb } from '../src/db';
import { drawCandidates, finishTrial, listCandidates, listTrials, reconcileTrials, saveDiscoverySettings, startTrial } from '../src/lib/discovery';
import { createFeed, createTrial, json, resetDb, seedItems } from './helpers';

const DAY = 86_400_000;
const sidebar = async () => '<aside><p id="sub_name">r/Film</p><label>Members</label><div title="4500">4k</div></aside>';

beforeEach(() => {
  resetDb();
  vi.stubEnv('REDLIB_URL', 'http://redlib');
  vi.stubEnv('DISCOVER_SHARE', '0.5');
  createFeed({ sourceKind: 'REDDIT', url: 'https://www.reddit.com/r/analog/', topic: 'NEWS' });
  getDb().prepare(`INSERT INTO RelatedSubreddit VALUES ('analog','film','Film',4500,'Related',0)`).run();
});
afterEach(() => vi.unstubAllEnvs());

it('counts one vote per active community, distinct saves, title weights and exclusions', async () => {
  createFeed({ sourceKind: 'REDDIT', url: 'https://www.reddit.com/r/analog/new/', topic: 'NEWS' });
  createFeed({ sourceKind: 'REDDIT', url: 'https://www.reddit.com/r/photos/', topic: 'MUSIC' });
  createFeed({ sourceKind: 'REDDIT', url: 'https://www.reddit.com/r/art/', isActive: false });
  getDb().exec(`INSERT INTO RelatedSubreddit VALUES ('photos','film','Film',4500,'Clubs',0),
    ('analog','art','Art',4000,'Related',0), ('art','film','Film',4500,'Related',0),
    ('analog','lensswap','LensSwap',4000,'Related',0), ('analog','small','Small',19,'Related',0)`);
  for (let i = 0; i < 2; i++) {
    await json('POST', '/api/saved-links', { url: 'https://reddit.com/r/Analog/comments/abc12/title', title: 'photo', topic: 'NEWS' });
  }
  const pool = listCandidates(Date.now());
  expect(pool).toHaveLength(1);
  expect(pool[0]).toMatchObject({ sub: 'film', topic: 'MUSIC', via: ['analog', 'photos'] });
  expect(pool[0].score).toBeCloseTo(1.5 + Math.log(2));
  expect(drawCandidates([...pool, { ...pool[0], sub: 'other', score: 1 }], 1, () => 0.5)).toEqual(pool);
  expect(drawCandidates(pool, 3)).toEqual(pool);
});

it('checks eligibility again after asynchronous validation and never imports trial edges', async () => {
  const results = await Promise.allSettled([startTrial('film', sidebar), startTrial('film', sidebar)]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(listTrials(Date.now())).toMatchObject([{ sub: 'film', via: ['analog'], daysLeft: 14 }]);
  expect(listCandidates(Date.now())).toEqual([]);
  expect(getDb().prepare('SELECT * FROM RelatedSubreddit').all()).toHaveLength(1);
  finishTrial(listTrials(Date.now())[0].feedId, 'release');
  await expect(startTrial('film', async () => {
    saveDiscoverySettings({ enabled: false, share: 50, breadth: 1 });
    return sidebar();
  })).rejects.toThrow('Enable discovery');
  expect(listTrials(Date.now())).toEqual([]);
});

it('does not admit unrecognized or gated pages and cools down confirmed exclusions', async () => {
  await expect(startTrial('film', async () => 'not a sidebar')).rejects.toThrow('Missing');
  await expect(startTrial('film', async () => '<div id="nsfw_landing">')).rejects.toThrow('not eligible');
  expect(listTrials(Date.now())).toEqual([]);
  expect(listCandidates(Date.now())).toEqual([]);
  expect(listCandidates(Date.now() + 90 * DAY)).toHaveLength(1);
});

it('passes at 14 days without saves and retains engaged trials when shrinking', async () => {
  const id = await startTrial('film', sidebar);
  seedItems(id, 2);
  const start = listTrials(Date.now())[0].startedAt;
  reconcileTrials(start + 14 * DAY - 1);
  expect(listTrials(Date.now())).toHaveLength(1);
  reconcileTrials(start + 14 * DAY);
  expect(getDb().prepare('SELECT * FROM FeedItem').all()).toHaveLength(0);
  createTrial('camera');
  createTrial('lenses');
  await json('POST', '/api/saved-links', { url: 'https://reddit.com/r/lenses/comments/abcd2/', title: 'lens', topic: 'NEWS' });
  saveDiscoverySettings({ enabled: true, share: 50, breadth: 1 });
  reconcileTrials(Date.now() + 15 * DAY);
  expect(listTrials(Date.now())).toMatchObject([{ sub: 'lenses', saves: 1 }]);
});
