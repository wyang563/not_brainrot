import { describe, it, expect, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { cuid, getDb, migrate } from '../src/db';
import { createSavedMusicApi } from '../src/api/saved-music';
import { LISTENBRAINZ_FEED_URL, SAVED_MUSIC_FEED_URL } from '../src/lib/constants';
import { refreshSingleFeed } from '../src/lib/feed-refresh';
import {
  cleanYouTubeTrackTitle,
  detectMusicUrl,
  parseMusicText,
  resolveMusicInput,
  splitArtistAndTitle,
  type FetchLike,
} from '../src/lib/music-resolver';
import { createSavedMusic } from '../src/lib/saved-music';
import type { MusicMedia } from '../src/lib/types';
import { count, createFeed, itemsOf, json, request, resetDb } from './helpers';

beforeEach(() => {
  resetDb();
});

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const htmlRes = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

describe('music-resolver parsing', () => {
  it('detects and normalizes Spotify, YouTube Music, YouTube, Shazam, and MusicBrainz URLs', () => {
    expect(detectMusicUrl('https://open.spotify.com/intl-en/track/4cOdK2wGLETKBW3PvgPWqT?si=abc')).toEqual({
      platform: 'spotify',
      url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
      kind: 'track',
    });
    expect(detectMusicUrl('spotify:album:1DFixLWuPkv3KT3TnV35m3')).toEqual({
      platform: 'spotify',
      url: 'https://open.spotify.com/album/1DFixLWuPkv3KT3TnV35m3',
      kind: 'album',
    });
    expect(detectMusicUrl('https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=xyz')).toEqual({
      platform: 'youtube_music',
      url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
      kind: 'track',
      videoId: 'dQw4w9WgXcQ',
    });
    expect(detectMusicUrl('https://youtu.be/dQw4w9WgXcQ?t=10')).toEqual({
      platform: 'youtube_music',
      url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
      kind: 'track',
      videoId: 'dQw4w9WgXcQ',
    });
    expect(detectMusicUrl('https://music.youtube.com/playlist?list=OLAK5uy_abc123')).toEqual({
      platform: 'youtube_music',
      url: 'https://music.youtube.com/playlist?list=OLAK5uy_abc123',
      kind: 'album',
    });
    expect(detectMusicUrl('https://www.shazam.com/track/5166086/creep?referrer=share')).toEqual({
      platform: 'shazam',
      url: 'https://www.shazam.com/track/5166086/creep',
      kind: 'track',
    });
  });

  it('parses Shazam share text, "Song by Artist", and "Artist - Song"', () => {
    const shazam = parseMusicText('Check out Creep by Radiohead on Shazam: https://www.shazam.com/track/5166086/creep');
    expect(shazam.fromShazamText).toBe(true);
    expect(shazam.title).toBe('Creep');
    expect(shazam.artist).toBe('Radiohead');
    expect(shazam.url?.platform).toBe('shazam');

    expect(parseMusicText('Weird Fishes by Radiohead')).toMatchObject({
      title: 'Weird Fishes',
      artist: 'Radiohead',
      url: null,
    });
    expect(parseMusicText('Boards of Canada - Roygbiv')).toMatchObject({
      artist: 'Boards of Canada',
      title: 'Roygbiv',
      url: null,
    });
  });

  it('cleans YouTube titles and splits Artist - Track cleanly', () => {
    expect(cleanYouTubeTrackTitle('Radiohead - Reckoner (Official Video) [HD]')).toBe('Radiohead - Reckoner');
    expect(splitArtistAndTitle('Reckoner', 'Radiohead - Topic')).toEqual({
      title: 'Reckoner',
      artist: 'Radiohead',
    });
    expect(splitArtistAndTitle('Radiohead - Reckoner (Official Audio)', 'XL Recordings')).toEqual({
      artist: 'Radiohead',
      title: 'Reckoner',
    });
  });
});

describe('music-resolver network lookup', () => {
  it('resolves a Spotify URL via Odesli + Spotify fallback with cross-platform YouTube Music link', async () => {
    const fetchFn: FetchLike = async (url) => {
      if (url.startsWith('https://api.song.link/')) {
        return jsonRes({
          entityUniqueId: 'SPOTIFY_SONG::abc',
          entitiesByUniqueId: {
            'SPOTIFY_SONG::abc': {
              title: 'Nude',
              artistName: 'Radiohead',
              thumbnailUrl: 'https://i.scdn.co/image/in-rainbows',
              type: 'song',
            },
          },
          linksByPlatform: {
            spotify: { url: 'https://open.spotify.com/track/35YyxFpE0ZOTyFx5b2z1vS' },
            youtubeMusic: { url: 'https://music.youtube.com/watch?v=BbWBRnDK_AE' },
          },
        });
      }
      if (url.startsWith('https://open.spotify.com/oembed')) {
        return jsonRes({ title: 'Nude', thumbnail_url: 'https://i.scdn.co/image/in-rainbows' });
      }
      if (url.startsWith('https://open.spotify.com/track/')) {
        return htmlRes(
          '<meta property="og:description" content="Radiohead · In Rainbows · Song · 2007" />',
        );
      }
      return new Response(null, { status: 404 });
    };

    const res = await resolveMusicInput(
      { input: 'https://open.spotify.com/track/35YyxFpE0ZOTyFx5b2z1vS?si=12345' },
      { fetchFn },
    );
    expect(res.matched).toBe(true);
    expect(res.primary).toMatchObject({
      title: 'Nude',
      artist: 'Radiohead',
      album: 'In Rainbows',
      releaseDate: '2007',
      source: 'spotify',
      spotifyUrl: 'https://open.spotify.com/track/35YyxFpE0ZOTyFx5b2z1vS',
      youtubeMusicUrl: 'https://music.youtube.com/watch?v=BbWBRnDK_AE',
      coverUrl: 'https://i.scdn.co/image/in-rainbows',
    });
  });

  it('resolves a YouTube Music URL with YouTube oEmbed + iTunes square cover art fallback when Odesli fails', async () => {
    const fetchFn: FetchLike = async (url) => {
      if (url.startsWith('https://api.song.link/')) return new Response(null, { status: 503 });
      if (url.startsWith('https://www.youtube.com/oembed')) {
        return jsonRes({
          title: 'Jigsaw Falling Into Place',
          author_name: 'Radiohead - Topic',
          thumbnail_url: 'https://i.ytimg.com/vi/GoLJJRIWCLU/hqdefault.jpg',
        });
      }
      if (url.startsWith('https://itunes.apple.com/search')) {
        return jsonRes({
          results: [
            {
              trackName: 'Jigsaw Falling Into Place',
              artistName: 'Radiohead',
              collectionName: 'In Rainbows',
              artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg',
              releaseDate: '2007-10-10T07:00:00Z',
              primaryGenreName: 'Alternative',
            },
          ],
        });
      }
      return new Response(null, { status: 404 });
    };

    const res = await resolveMusicInput(
      { input: 'https://music.youtube.com/watch?v=GoLJJRIWCLU&si=share' },
      { fetchFn },
    );
    expect(res.matched).toBe(true);
    expect(res.primary).toMatchObject({
      title: 'Jigsaw Falling Into Place',
      artist: 'Radiohead',
      album: 'In Rainbows',
      source: 'youtube_music',
      youtubeMusicUrl: 'https://music.youtube.com/watch?v=GoLJJRIWCLU',
      coverUrl: 'https://is1-ssl.mzstatic.com/image/thumb/300x300bb.jpg',
      tags: ['Alternative'],
    });
  });

  it('resolves Shazam song + artist via iTunes Search and Odesli cross-links', async () => {
    const fetchFn: FetchLike = async (url) => {
      if (url.startsWith('https://itunes.apple.com/search')) {
        return jsonRes({
          results: [
            {
              trackName: 'All My Friends',
              artistName: 'LCD Soundsystem',
              collectionName: 'Sound of Silver',
              artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/100x100bb.jpg',
              releaseDate: '2007-03-12T07:00:00Z',
              primaryGenreName: 'Electronic',
              trackViewUrl: 'https://music.apple.com/us/album/all-my-friends/12345?i=67890',
            },
            {
              trackName: 'All My Friends (Live)',
              artistName: 'LCD Soundsystem',
              collectionName: 'The Long Goodbye',
              artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/live/100x100bb.jpg',
            },
          ],
        });
      }
      if (url.startsWith('https://api.song.link/')) {
        return jsonRes({
          linksByPlatform: {
            spotify: { url: 'https://open.spotify.com/track/2Ud3deeqLAG988pfW0Kwcl' },
            youtubeMusic: { url: 'https://music.youtube.com/watch?v=jjT7a23A9CQ' },
          },
        });
      }
      return new Response(null, { status: 404 });
    };

    const res = await resolveMusicInput({ title: 'All My Friends', artist: 'LCD Soundsystem' }, { fetchFn });
    expect(res.matched).toBe(true);
    expect(res.primary).toMatchObject({
      title: 'All My Friends',
      artist: 'LCD Soundsystem',
      album: 'Sound of Silver',
      spotifyUrl: 'https://open.spotify.com/track/2Ud3deeqLAG988pfW0Kwcl',
      youtubeMusicUrl: 'https://music.youtube.com/watch?v=jjT7a23A9CQ',
      coverUrl: 'https://is1-ssl.mzstatic.com/image/thumb/300x300bb.jpg',
    });
    expect(res.alternatives).toHaveLength(1);
    expect(res.alternatives[0].title).toBe('All My Friends (Live)');
  });
});

describe('saved-music API, sync, and pages', () => {
  it.each([
    'https://www.youtube.com/watch?v=abcdefghijk',
    'https://youtube.com/watch?v=abcdefghijk',
    'https://m.youtube.com/watch?v=abcdefghijk',
    'https://youtu.be/abcdefghijk?t=10',
    'https://music.youtube.com/watch?v=abcdefghijk',
    'https://open.spotify.com/track/1234567890',
  ])('keeps a regular Save of %s as a plain link, even in the Music topic', async (url) => {
    const res = await json('POST', '/api/saved-links', { url, title: 'An ordinary saved link', topic: 'MUSIC' });
    expect(res.status).toBe(201);
    const saved = (await res.json()).data;
    expect(saved).toMatchObject({ url, title: 'An ordinary saved link' });
    expect(saved.music).toBeUndefined();
    expect(count('SavedLink')).toBe(1);
    expect(count('SavedMusic')).toBe(0);
    expect(count('Feed', 'url = ?', SAVED_MUSIC_FEED_URL)).toBe(0);
    const html = await request('/saved').then((r) => r.text());
    expect(html).toContain('An ordinary saved link');
    expect(html).not.toContain('data-saved-music-card="1"');
    expect(html).not.toContain('Unknown Artist');
  });

  it('still saves YouTube music through the explicit music endpoint', async () => {
    const url = 'https://music.youtube.com/watch?v=abcdefghijk';
    const res = await json('POST', '/api/saved-music', {
      title: 'Example track', artist: 'Example artist', source: 'youtube_music', sourceUrl: url,
      youtubeMusicUrl: url, topic: 'MUSIC', enrich: false,
    });
    expect(res.status).toBe(201);
    expect(count('SavedLink')).toBe(1);
    expect(count('SavedMusic')).toBe(1);
    const html = await request('/saved').then((r) => r.text());
    expect(html).toContain('data-saved-music-card="1"');
    expect(html).toContain('Example track');
  });

  it('does not opt ordinary YouTube feed cards in to saving music', async () => {
    const feed = createFeed({ sourceKind: 'YOUTUBE', topic: 'LITERATURE', url: 'https://www.youtube.com/channel/UC1234567890123456789012' });
    const url = 'https://www.youtube.com/watch?v=abcdefghijk';
    const now = Date.now();
    getDb().prepare(`INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "publishedAt", "fetchedAt") VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(cuid(), feed.id, 'video-essay', 'Video essay', url, now, now);
    const html = await request(`/?topic=LITERATURE&feedId=${feed.id}`).then((r) => r.text());
    expect(html).toContain('>Save</button>');
    expect(html).not.toContain('data-save-music="1"');
    const res = await json('POST', '/api/saved-links', { url, title: 'Video essay', topic: 'LITERATURE', saveAsMusic: false });
    expect(res.status).toBe(201);
    expect(count('SavedMusic')).toBe(0);
  });

  it('repairs identifiable legacy YouTube misclassifications without deleting saved links or explicit music', async () => {
    const db = getDb();
    const videoUrl = 'https://www.youtube.com/watch?v=abcdefghijk';
    const musicUrl = 'https://music.youtube.com/watch?v=abcdefghijk';
    const legacy = createSavedMusic({ title: 'Video essay', artist: 'Unknown Artist', source: 'youtube_music', sourceUrl: musicUrl, topic: 'LITERATURE' });
    // Recreate the old automatic attachment, whose linked URL was the original video URL.
    db.prepare('UPDATE "SavedLink" SET "url" = ?, "title" = ? WHERE "id" = ?').run(videoUrl, 'Video essay', legacy.savedLinkId);
    const explicit = createSavedMusic({ title: 'Track', artist: 'Artist', source: 'youtube_music', sourceUrl: videoUrl, topic: 'MUSIC' });
    const savedFeed = db.prepare('SELECT "id" FROM "Feed" WHERE "url" = ?').get(SAVED_MUSIC_FEED_URL) as { id: string };
    expect(itemsOf(savedFeed.id)).toHaveLength(2);

    migrate(db);
    migrate(db);

    expect(count('SavedLink')).toBe(2);
    expect(count('SavedMusic')).toBe(1);
    expect(count('SavedMusic', 'id = ?', explicit.id)).toBe(1);
    expect(itemsOf(savedFeed.id).map((item) => item.guid)).toEqual([`saved-music-${explicit.id}`]);
    const savedLinks = await request('/api/saved-links').then((r) => r.json());
    const repaired = savedLinks.data.find((link: { id: string }) => link.id === legacy.savedLinkId);
    expect(repaired).toMatchObject({ id: legacy.savedLinkId, url: videoUrl, title: 'Video essay' });
    expect(repaired.music).toBeUndefined();
  });

  it('preserves explicitly opted-in YouTube link saves across migrations', async () => {
    const videoUrl = 'https://www.youtube.com/watch?v=abcdefghijk';
    const res = await json('POST', '/api/saved-links', {
      url: videoUrl, title: 'Artist - Track', topic: 'MUSIC', saveAsMusic: true,
    });
    expect(res.status).toBe(201);
    expect((await res.json()).data.music).toMatchObject({ sourceUrl: videoUrl, youtubeMusicUrl: 'https://music.youtube.com/watch?v=abcdefghijk' });
    migrate(getDb());
    expect(count('SavedMusic')).toBe(1);
  });

  it('creates saved music, syncs SavedLink and local/saved_music feed, and keeps deletes fully synced both ways', async () => {
    const createRes = await json('POST', '/api/saved-music', {
      title: 'Everything In Its Right Place',
      artist: 'Radiohead',
      album: 'Kid A',
      kind: 'track',
      source: 'spotify',
      sourceUrl: 'https://open.spotify.com/track/2kRFrWaLWiKq48YYVdGcm8',
      spotifyUrl: 'https://open.spotify.com/track/2kRFrWaLWiKq48YYVdGcm8',
      youtubeMusicUrl: 'https://music.youtube.com/watch?v=NUnXxh5U25Y',
      coverUrl: 'https://i.scdn.co/image/kid-a',
      releaseDate: '2000',
      tags: ['electronic'],
      notes: 'Heard on vinyl',
      topic: 'MUSIC',
      enrich: false,
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()).data;
    expect(created.title).toBe('Everything In Its Right Place');
    expect(created.savedLinkId).toBeTruthy();
    expect(count('SavedLink')).toBe(1);
    expect(count('SavedMusic')).toBe(1);

    // local/saved_music feed was auto-created under MUSIC and populated.
    const savedFeed = getDb()
      .prepare('SELECT "id", "name", "url" FROM "Feed" WHERE "url" = ?')
      .get(SAVED_MUSIC_FEED_URL) as { id: string; name: string; url: string } | undefined;
    expect(savedFeed).toBeTruthy();
    expect(savedFeed!.name).toBe('Saved Music');
    expect(itemsOf(savedFeed!.id)).toHaveLength(1);

    // Appears as a special saved music card on /saved.
    const savedHtml = await (await request('/saved')).text();
    expect(savedHtml).toContain('data-saved-music-card="1"');
    expect(savedHtml).toContain('Everything In Its Right Place');
    expect(savedHtml).toContain('Radiohead');
    expect(savedHtml).toContain('Kid A');
    expect(savedHtml).toContain('Spotify');
    expect(savedHtml).toContain('YouTube Music');
    expect(savedHtml).toContain('Heard on vinyl');
    expect(savedHtml).not.toContain('archive.*');

    // Appears in unfiltered All (/), Music topic (/?topic=MUSIC), and Saved feed filter without duplicating.
    const allFeedHtml = await (await request('/')).text();
    expect(allFeedHtml).toContain('Everything In Its Right Place');
    expect(allFeedHtml).toContain('data-saved-music-card="1"');
    expect(allFeedHtml).toContain('data-source-feed="saved:MUSIC"');
    expect(allFeedHtml.match(/Everything In Its Right Place/g)).toHaveLength(1);

    const musicAllHtml = await (await request('/?topic=MUSIC')).text();
    expect(musicAllHtml).toContain('Everything In Its Right Place');
    expect(musicAllHtml.match(/Everything In Its Right Place/g)).toHaveLength(1);
    // Saved virtual feed IS listed in Music -> Feeds menu (without duplicating Saved Music).
    expect(musicAllHtml).toContain('data-testid="feed-pill-saved:MUSIC"');
    expect(musicAllHtml).not.toContain(`data-testid="feed-pill-${savedFeed!.id}"`);

    // Selecting either saved:MUSIC or legacy local/saved_music feed shows the compiled music card with Delete (not Save/Hide).
    for (const feedId of ['saved:MUSIC', savedFeed!.id]) {
      const savedMusicFeedHtml = await (await request(`/?topic=MUSIC&feedId=${feedId}`)).text();
      expect(savedMusicFeedHtml).toContain('data-saved-music-card="1"');
      expect(savedMusicFeedHtml).toContain('Everything In Its Right Place');
      expect(savedMusicFeedHtml).toContain('data-act="delete-saved-music"');
      expect(savedMusicFeedHtml).not.toContain('data-act="save"');
      expect(savedMusicFeedHtml).not.toContain('data-act="hide"');
    }

    // PATCH updates both SavedMusic, SavedLink, and FeedItem.
    const patchRes = await json('PATCH', `/api/saved-music/${created.id}`, {
      notes: 'Updated note',
    });
    expect(patchRes.status).toBe(200);
    expect(await (await request('/saved')).text()).toContain('Updated note');
    expect(await (await request(`/?topic=MUSIC&feedId=${savedFeed!.id}`)).text()).toContain('Updated note');

    // Deleting from /api/saved-music deletes BOTH SavedMusic and SavedLink AND removes from local/saved_music feed.
    const delRes = await request(`/api/saved-music/${created.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(count('SavedMusic')).toBe(0);
    expect(count('SavedLink')).toBe(0);
    expect(itemsOf(savedFeed!.id)).toHaveLength(0);

    // Now create another and delete via /api/saved-links/:id — also fully synced!
    const second = createSavedMusic({
      title: 'Idioteque',
      artist: 'Radiohead',
      source: 'shazam',
      topic: 'MUSIC',
    });
    expect(count('SavedMusic')).toBe(1);
    expect(itemsOf(savedFeed!.id)).toHaveLength(1);

    const delLinkRes = await request(`/api/saved-links/${second.savedLinkId}`, { method: 'DELETE' });
    expect(delLinkRes.status).toBe(200);
    expect(count('SavedLink')).toBe(0);
    expect(count('SavedMusic')).toBe(0);
    expect(itemsOf(savedFeed!.id)).toHaveLength(0);
  });

  it('saves ListenBrainz recommendations as music when the Save music action is explicit', async () => {
    const lbFeed = createFeed({
      name: 'ListenBrainz Recs',
      url: LISTENBRAINZ_FEED_URL,
      sourceKind: 'LOCAL',
      topic: 'MUSIC',
    });
    const media: MusicMedia = {
      kind: 'music',
      releaseGroupMbid: 'rg-1111',
      artistMbid: 'art-2222',
      releaseDate: '2024-05-01',
      coverUrl: 'https://coverartarchive.org/release-group/rg-1111/front-250',
      reason: 'Similar to Boards of Canada',
      source: 'similar',
      tags: ['ambient', 'idm'],
    };
    const albumUrl = 'https://musicbrainz.org/release-group/rg-1111';
    getDb()
      .prepare(
        `INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "summary", "author", "publishedAt", "sourceRank", "fetchedAt", "media")
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cuid(),
        lbFeed.id,
        'lb-rg-1111',
        'Music Has the Right to Children',
        albumUrl,
        'Similar to Boards of Canada | ambient, idm | 2024-05-01',
        'Boards of Canada',
        Date.now(),
        0,
        Date.now(),
        JSON.stringify(media),
      );

    const beforeSave = await request(`/?topic=MUSIC&feedId=${lbFeed.id}`).then((r) => r.text());
    expect(beforeSave).toContain('data-save-music="1"');
    expect(beforeSave).toContain('>Save music</button>');

    // The dedicated Save music card action opts into music metadata.
    const saveRes = await json('POST', '/api/saved-links', {
      url: albumUrl,
      title: 'Boards of Canada - Music Has the Right to Children',
      topic: 'MUSIC',
      saveAsMusic: true,
    });
    expect(saveRes.status).toBe(201);
    const saved = (await saveRes.json()).data;
    expect(saved.music).toMatchObject({
      title: 'Music Has the Right to Children',
      artist: 'Boards of Canada',
      kind: 'album',
      source: 'listenbrainz',
      releaseGroupMbid: 'rg-1111',
      artistMbid: 'art-2222',
      coverUrl: 'https://coverartarchive.org/release-group/rg-1111/front-250',
      tags: ['ambient', 'idm'],
    });

    // It disappeared from the ListenBrainz feed AND appeared in Saved Music feed!
    const lbItems = await request(`/?topic=MUSIC&feedId=${lbFeed.id}`).then((r) => r.text());
    expect(lbItems).not.toContain('Music Has the Right to Children');

    const savedFeed = getDb()
      .prepare('SELECT "id" FROM "Feed" WHERE "url" = ?')
      .get(SAVED_MUSIC_FEED_URL) as { id: string };
    const savedMusicHtml = await request(`/?topic=MUSIC&feedId=${savedFeed.id}`).then((r) => r.text());
    expect(savedMusicHtml).toContain('Music Has the Right to Children');
    expect(savedMusicHtml).toContain('Boards of Canada');
    expect(savedMusicHtml).toContain('ListenBrainz');
    expect(savedMusicHtml).toContain('/_img/caa/release-group/rg-1111/front-250');
  });

  it('keeps more than 30 saved music items when refreshing local/saved_music', async () => {
    for (let i = 0; i < 35; i++) {
      createSavedMusic({
        title: `Track ${i}`,
        artist: `Artist ${i}`,
        source: 'manual',
        topic: 'MUSIC',
      });
    }
    const savedFeed = getDb()
      .prepare('SELECT "id" FROM "Feed" WHERE "url" = ?')
      .get(SAVED_MUSIC_FEED_URL) as { id: string };
    expect(itemsOf(savedFeed.id)).toHaveLength(35);

    const refresh = await refreshSingleFeed(savedFeed.id);
    expect(refresh.ok).toBe(true);
    expect(itemsOf(savedFeed.id)).toHaveLength(35);
  });

  it('supports lookup endpoint and search/source filters via createSavedMusicApi', async () => {
    const fetchFn: FetchLike = async (url) => {
      if (url.startsWith('https://itunes.apple.com/search')) {
        return jsonRes({
          results: [
            {
              trackName: 'Teardrop',
              artistName: 'Massive Attack',
              collectionName: 'Mezzanine',
              artworkUrl100: 'https://is1-ssl.mzstatic.com/image/100x100bb.jpg',
            },
          ],
        });
      }
      return new Response(null, { status: 404 });
    };
    const app = new Hono();
    app.route('/api/saved-music', createSavedMusicApi({ fetchFn }));

    const lookup = await app.request('http://localhost/api/saved-music/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: 'Teardrop by Massive Attack' }),
    });
    expect(lookup.status).toBe(200);
    const body = await lookup.json();
    expect(body.data.matched).toBe(true);
    expect(body.data.primary.title).toBe('Teardrop');
    expect(body.data.primary.artist).toBe('Massive Attack');
    expect(body.data.primary.album).toBe('Mezzanine');

    createSavedMusic({ title: 'Teardrop', artist: 'Massive Attack', source: 'shazam', topic: 'MUSIC' });
    createSavedMusic({ title: 'Windowlicker', artist: 'Aphex Twin', source: 'spotify', topic: 'MUSIC' });

    const bySource = await (await app.request('http://localhost/api/saved-music?source=shazam')).json();
    expect(bySource.data).toHaveLength(1);
    expect(bySource.data[0].title).toBe('Teardrop');

    const byQuery = await (await app.request('http://localhost/api/saved-music?q=aphex')).json();
    expect(byQuery.data).toHaveLength(1);
    expect(byQuery.data[0].title).toBe('Windowlicker');
  });
});
