import { Hono } from 'hono';
import { z } from 'zod';
import { getDb, cuid, toDate } from '../db';
import { fail, ok, parseJson } from '../lib/api';
import { finishTrial, listTrials } from '../lib/discovery';
import { extractRedditPost } from '../lib/embed';
import { recordItemActionByUrl } from '../lib/telemetry';

export const hiddenLinksApi = new Hono();

const CreateHiddenLinkSchema = z.object({ url: z.string().url() });

hiddenLinksApi.post('/', async (c) => {
  const parsed = await parseJson(c, CreateHiddenLinkSchema);
  if (!parsed.ok) return parsed.response;
  const db = getDb();
  const now = Date.now();
  let newlyHidden = false;
  const retiredFeedId = db.transaction(() => {
    const { changes } = db.prepare('INSERT INTO HiddenLink (id, url, hiddenAt) VALUES (?, ?, ?) ON CONFLICT (url) DO NOTHING')
      .run(cuid(), parsed.data.url, now);
    newlyHidden = changes > 0;
    const sub = changes && extractRedditPost(parsed.data.url)?.subreddit.toLowerCase();
    if (!sub) return;
    const trial = listTrials(now).find((t) => t.sub === sub);
    if (trial && trial.hides >= 3) {
      finishTrial(trial.feedId, 'pass');
      return trial.feedId;
    }
  })();
  if (newlyHidden) recordItemActionByUrl(parsed.data.url, 'hide', { now });
  const row = db.prepare('SELECT * FROM "HiddenLink" WHERE "url" = ?').get(parsed.data.url) as {
    id: string;
    url: string;
    hiddenAt: number;
  };
  return ok(c, { id: row.id, url: row.url, hiddenAt: toDate(row.hiddenAt).toISOString(), retiredFeedId }, 201);
});

hiddenLinksApi.delete('/', (c) => {
  const url = c.req.query('url');
  if (!url) return fail(c, 'Missing url', 'VALIDATION_ERROR', 400);
  getDb().prepare('DELETE FROM "HiddenLink" WHERE "url" = ?').run(url);
  return ok(c, { url });
});
