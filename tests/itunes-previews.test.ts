import { beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { createMusicPreviewsApi } from '../src/api/music-previews';
import { fetchAlbumPreviews } from '../src/lib/itunes-previews';
import type { FetchLike } from '../src/lib/local-feeds/listenbrainz-recs';
import { resetDb } from './helpers';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  resetDb();
});

describe('fetchAlbumPreviews', () => {
  it('picks the best matching album (ignoring knockoffs), returns ordered https tracks, and caches results', async () => {
    const calls: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      calls.push(url);
      if (url.includes('/search?') && url.includes('entity=album')) {
        return jsonResponse({
          results: [
            {
              wrapperType: 'collection',
              collectionId: 111,
              artistName: 'Karaoke Stars',
              collectionName: 'Psycho Tropical Berlin (Karaoke Tribute to La Femme)',
            },
            {
              wrapperType: 'collection',
              collectionId: 222,
              artistName: 'La Femme',
              collectionName: 'Psycho Tropical Berlin (Bonus Track Version)',
            },
            {
              wrapperType: 'collection',
              collectionId: 333,
              artistName: 'La Femme',
              collectionName: 'Psycho Tropical Berlin',
            },
          ],
        });
      }
      if (url.includes('/lookup?id=333')) {
        return jsonResponse({
          results: [
            { wrapperType: 'collection', collectionId: 333, artistName: 'La Femme', collectionName: 'Psycho Tropical Berlin' },
            {
              wrapperType: 'track',
              kind: 'song',
              discNumber: 1,
              trackNumber: 2,
              trackName: 'Amour dans le motu',
              trackTimeMillis: 279827,
              previewUrl: 'https://audio-ssl.itunes.apple.com/track2.m4a',
            },
            {
              wrapperType: 'track',
              kind: 'song',
              discNumber: 1,
              trackNumber: 1,
              trackName: 'Antitaxi',
              trackTimeMillis: 248933,
              previewUrl: 'https://audio-ssl.itunes.apple.com/track1.m4a',
            },
            {
              wrapperType: 'track',
              kind: 'song',
              discNumber: 1,
              trackNumber: 3,
              trackName: 'Unsafe Preview',
              previewUrl: 'javascript:alert(1)',
            },
          ],
        });
      }
      return jsonResponse({ results: [] });
    };

    const first = await fetchAlbumPreviews(
      { artist: 'La Femme', album: 'Psycho Tropical Berlin' },
      { fetchFn, nowMs: 1_700_000_000_000 },
    );

    expect(first).toEqual({
      albumName: 'Psycho Tropical Berlin',
      artistName: 'La Femme',
      tracks: [
        {
          trackNumber: 1,
          title: 'Antitaxi',
          previewUrl: 'https://audio-ssl.itunes.apple.com/track1.m4a',
          durationMs: 248933,
        },
        {
          trackNumber: 2,
          title: 'Amour dans le motu',
          previewUrl: 'https://audio-ssl.itunes.apple.com/track2.m4a',
          durationMs: 279827,
        },
      ],
    });
    expect(calls).toHaveLength(2);

    // Second lookup reads from SQLite cache without hitting iTunes again.
    const second = await fetchAlbumPreviews(
      { artist: 'La Femme', album: 'Psycho Tropical Berlin' },
      { fetchFn, nowMs: 1_700_000_005_000 },
    );
    expect(second).toEqual(first);
    expect(calls).toHaveLength(2);
  });

  it('falls back to song search when album search finds no match', async () => {
    const fetchFn: FetchLike = async (url) => {
      if (url.includes('entity=album')) return jsonResponse({ results: [] });
      if (url.includes('entity=song')) {
        return jsonResponse({
          results: [
            {
              wrapperType: 'track',
              kind: 'song',
              artistName: 'Other Band',
              trackName: 'Wrong Artist Song',
              previewUrl: 'https://audio-ssl.itunes.apple.com/wrong.m4a',
            },
            {
              wrapperType: 'track',
              kind: 'song',
              artistName: 'Geese',
              collectionName: '3D Country',
              trackNumber: 1,
              trackName: '2122',
              trackTimeMillis: 232000,
              previewUrl: 'https://audio-ssl.itunes.apple.com/2122.m4a',
            },
          ],
        });
      }
      return jsonResponse({ results: [] });
    };

    const result = await fetchAlbumPreviews({ artist: 'Geese', album: '3D Country' }, { fetchFn });
    expect(result.tracks).toEqual([
      {
        trackNumber: 1,
        title: '2122',
        previewUrl: 'https://audio-ssl.itunes.apple.com/2122.m4a',
        durationMs: 232000,
      },
    ]);
  });
});

describe('GET /api/music/previews', () => {
  it('validates required album param and returns preview tracks', async () => {
    const fetchFn: FetchLike = async (url) => {
      if (url.includes('entity=album')) {
        return jsonResponse({
          results: [{ wrapperType: 'collection', collectionId: 500, artistName: 'Radiohead', collectionName: 'OK Computer' }],
        });
      }
      return jsonResponse({
        results: [
          {
            wrapperType: 'track',
            kind: 'song',
            trackNumber: 1,
            trackName: 'Airbag',
            trackTimeMillis: 284000,
            previewUrl: 'https://audio-ssl.itunes.apple.com/airbag.m4a',
          },
        ],
      });
    };

    const app = new Hono();
    app.route('/api/music/previews', createMusicPreviewsApi({ fetchFn }));

    const bad = await app.request('/api/music/previews');
    expect(bad.status).toBe(400);

    const res = await app.request('/api/music/previews?artist=Radiohead&album=OK%20Computer');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { tracks: Array<{ title: string }> } };
    expect(body.data.tracks.map((t) => t.title)).toEqual(['Airbag']);
  });
});
