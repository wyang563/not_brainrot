import { Hono } from 'hono';
import { fail, ok, parseJson } from '../lib/api';
import { resolveMusicInput, type FetchLike } from '../lib/music-resolver';
import {
  createSavedMusic,
  deleteSavedMusic,
  getSavedMusic,
  listSavedMusic,
  resolveMusicTopic,
  updateSavedMusic,
} from '../lib/saved-music';
import { topicExists } from '../lib/topics';
import {
  CreateSavedMusicSchema,
  LookupSavedMusicSchema,
  SavedMusicSourceSchema,
  UpdateSavedMusicSchema,
} from '../lib/validations';

export function createSavedMusicApi(options: { fetchFn?: FetchLike } = {}) {
  const api = new Hono();

  api.get('/', (c) => {
    const sourceParam = c.req.query('source');
    const q = c.req.query('q');
    if (sourceParam && !SavedMusicSourceSchema.safeParse(sourceParam).success) {
      return fail(c, 'Invalid music source', 'VALIDATION_ERROR', 400);
    }
    return ok(c, listSavedMusic({ source: sourceParam || undefined, q: q || undefined }));
  });

  api.post('/lookup', async (c) => {
    const parsed = await parseJson(c, LookupSavedMusicSchema);
    if (!parsed.ok) return parsed.response;
    const result = await resolveMusicInput(parsed.data, { fetchFn: options.fetchFn });
    return ok(c, result);
  });

  api.post('/', async (c) => {
    const parsed = await parseJson(c, CreateSavedMusicSchema);
    if (!parsed.ok) return parsed.response;
    const data = parsed.data;

    const topic = resolveMusicTopic(data.topic);
    if (!topic) return fail(c, 'Unknown topic', 'VALIDATION_ERROR', 400);

    let title = data.title?.trim() ?? '';
    let artist = data.artist?.trim() ?? '';
    let album = data.album ?? null;
    let kind = data.kind;
    let source = data.source;
    let sourceUrl = data.sourceUrl ?? null;
    let spotifyUrl = data.spotifyUrl ?? null;
    let youtubeMusicUrl = data.youtubeMusicUrl ?? null;
    let musicbrainzUrl = data.musicbrainzUrl ?? null;
    let releaseGroupMbid = data.releaseGroupMbid ?? null;
    let artistMbid = data.artistMbid ?? null;
    let coverUrl = data.coverUrl ?? null;
    let releaseDate = data.releaseDate ?? null;
    let tags = data.tags ?? [];

    const needsLookup = Boolean(data.input && (!title || !artist)) || Boolean(data.enrich && !coverUrl);
    if (needsLookup) {
      const resolved = await resolveMusicInput(
        {
          input: data.input,
          title: title || undefined,
          artist: artist || undefined,
          kind: kind === 'album' ? 'album' : 'track',
        },
        { fetchFn: options.fetchFn },
      );
      const p = resolved.primary;
      if (!title) title = p.title;
      if (!artist) artist = p.artist;
      if (!album) album = p.album;
      if (!kind) kind = p.kind;
      if (!source) source = p.source;
      if (!sourceUrl) sourceUrl = p.sourceUrl;
      if (!spotifyUrl) spotifyUrl = p.spotifyUrl;
      if (!youtubeMusicUrl) youtubeMusicUrl = p.youtubeMusicUrl;
      if (!musicbrainzUrl) musicbrainzUrl = p.musicbrainzUrl;
      if (!releaseGroupMbid) releaseGroupMbid = p.releaseGroupMbid;
      if (!artistMbid) artistMbid = p.artistMbid;
      if (!coverUrl) coverUrl = p.coverUrl;
      if (!releaseDate) releaseDate = p.releaseDate;
      if (tags.length === 0) tags = p.tags;
    }

    if (!title) return fail(c, 'Could not determine song or album title — please enter it', 'VALIDATION_ERROR', 400);
    if (!artist) artist = 'Unknown Artist';

    const created = createSavedMusic({
      title,
      artist,
      album,
      kind: kind ?? 'track',
      source: source ?? 'manual',
      sourceUrl,
      spotifyUrl,
      youtubeMusicUrl,
      musicbrainzUrl,
      releaseGroupMbid,
      artistMbid,
      coverUrl,
      releaseDate,
      tags,
      notes: data.notes ?? null,
      topic,
    });

    return ok(c, created, 201);
  });

  api.patch('/:id', async (c) => {
    const id = c.req.param('id');
    const parsed = await parseJson(c, UpdateSavedMusicSchema);
    if (!parsed.ok) return parsed.response;
    if (!getSavedMusic(id)) return fail(c, 'Saved music not found', 'NOT_FOUND', 404);
    if (parsed.data.topic && !topicExists(parsed.data.topic)) {
      return fail(c, 'Unknown topic', 'VALIDATION_ERROR', 400);
    }
    const updated = updateSavedMusic(id, parsed.data);
    return ok(c, updated);
  });

  api.delete('/:id', (c) => {
    const id = c.req.param('id');
    const deleted = deleteSavedMusic(id);
    if (!deleted) return fail(c, 'Saved music not found', 'NOT_FOUND', 404);
    return ok(c, deleted);
  });

  return api;
}

export const savedMusicApi = createSavedMusicApi();
