import { Hono } from 'hono';
import { getDb, cuid } from '../db';
import { fail, ok, parseJson } from '../lib/api';
import { CreateSavedLinkSchema, isValidTopicFilter, LookupLinkTitleSchema, UpdateSavedLinkSchema } from '../lib/validations';
import { topicExists } from '../lib/topics';
import { getSavedLink, listSavedLinks } from '../lib/queries';
import { cleanLinkTitle, lookupLinkTitle, parseTitleUrl } from '../lib/link-title';
import { extractYouTubeId } from '../lib/embed';
import { recordItemActionByUrl } from '../lib/telemetry';
import {
  attachSavedMusicIfApplicable,
  getSavedMusicBySavedLinkId,
  syncSavedMusicAfterSavedLinkPatch,
  syncSavedMusicFeedItems,
} from '../lib/saved-music';

export const savedLinksApi = new Hono();

savedLinksApi.get('/', (c) => {
  const topic = c.req.query('topic');
  if (!isValidTopicFilter(topic)) return fail(c, 'Invalid topic', 'VALIDATION_ERROR', 400);
  return ok(c, listSavedLinks(topic));
});

savedLinksApi.post('/title', async (c) => {
  const parsed = await parseJson(c, LookupLinkTitleSchema);
  if (!parsed.ok) return parsed.response;
  const url = parseTitleUrl(parsed.data.url);
  if (!url) return fail(c, 'Enter a public HTTP or HTTPS URL', 'VALIDATION_ERROR', 400);
  const db = getDb();
  const feedTitle = db.prepare('SELECT "title" FROM "FeedItem" WHERE "link" = ? ORDER BY "fetchedAt" DESC LIMIT 1')
    .pluck().get(parsed.data.url);
  const videoId = extractYouTubeId(url.href);
  const archiveTitle = videoId && db.prepare('SELECT "title" FROM "YouTubeVideo" WHERE "videoId" = ?').pluck().get(videoId);
  const cachedTitle = cleanLinkTitle(feedTitle) ?? cleanLinkTitle(archiveTitle);
  return ok(c, { title: cachedTitle ?? await lookupLinkTitle(url.href) });
});

savedLinksApi.post('/', async (c) => {
  const parsed = await parseJson(c, CreateSavedLinkSchema);
  if (!parsed.ok) return parsed.response;
  const { url, title, topic, notes, saveAsMusic } = parsed.data;
  if (!topicExists(topic)) return fail(c, 'Unknown topic', 'VALIDATION_ERROR', 400);
  const id = cuid();
  const now = Date.now();
  const db = getDb();
  const saved = db.transaction(() => {
    db.prepare(
      'INSERT INTO "SavedLink" ("id", "url", "title", "topic", "notes", "savedAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(id, url, title, topic, notes ?? null, now, now);
    // A URL or topic alone does not communicate music-saving intent.
    if (saveAsMusic && !attachSavedMusicIfApplicable(id, { url, title, topic, notes: notes ?? null, savedAt: now })) {
      db.prepare('DELETE FROM "SavedLink" WHERE "id" = ?').run(id);
      return false;
    }
    return true;
  })();
  if (!saved) return fail(c, 'Could not identify music for this link', 'VALIDATION_ERROR', 400);
  recordItemActionByUrl(url, 'save', { topic, now });
  return ok(c, getSavedLink(id), 201);
});

savedLinksApi.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const parsed = await parseJson(c, UpdateSavedLinkSchema);
  if (!parsed.ok) return parsed.response;
  if (!getSavedLink(id)) return fail(c, 'Saved link not found', 'NOT_FOUND', 404);
  const { title, topic, notes } = parsed.data;
  if (topic && !topicExists(topic)) return fail(c, 'Unknown topic', 'VALIDATION_ERROR', 400);

  const sets: string[] = [];
  const args: unknown[] = [];
  for (const [col, val] of [['title', title], ['topic', topic], ['notes', notes]] as const) {
    if (val !== undefined) {
      sets.push(`"${col}" = ?`);
      args.push(val);
    }
  }
  getDb()
    .prepare(`UPDATE "SavedLink" SET ${[...sets, '"updatedAt" = ?'].join(', ')} WHERE "id" = ?`)
    .run(...args, Date.now(), id);
  syncSavedMusicAfterSavedLinkPatch(id, notes);
  return ok(c, getSavedLink(id));
});

savedLinksApi.delete('/:id', (c) => {
  const id = c.req.param('id');
  const hadMusic = Boolean(getSavedMusicBySavedLinkId(id));
  const { changes } = getDb().prepare('DELETE FROM "SavedLink" WHERE "id" = ?').run(id);
  if (changes === 0) return fail(c, 'Saved link not found', 'NOT_FOUND', 404);
  if (hadMusic) syncSavedMusicFeedItems();
  return ok(c, { id });
});
