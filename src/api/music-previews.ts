import { Hono } from 'hono';
import { fail, ok } from '../lib/api';
import { fetchAlbumPreviews, type ItunesPreviewOptions } from '../lib/itunes-previews';

export function createMusicPreviewsApi(options: ItunesPreviewOptions = {}): Hono {
  const router = new Hono();

  router.get('/', async (c) => {
    const album = (c.req.query('album') ?? '').trim();
    const artist = (c.req.query('artist') ?? '').trim();
    if (!album || album.length > 200) {
      return fail(c, 'Album is required', 'VALIDATION_ERROR', 400);
    }
    if (artist.length > 200) {
      return fail(c, 'Artist is too long', 'VALIDATION_ERROR', 400);
    }
    try {
      const result = await fetchAlbumPreviews({ artist, album }, options);
      return ok(c, result);
    } catch (err) {
      console.error('[music-previews] lookup failed:', err);
      return fail(c, 'Could not load previews', 'UPSTREAM_ERROR', 502);
    }
  });

  return router;
}

export const musicPreviewsApi = createMusicPreviewsApi();
