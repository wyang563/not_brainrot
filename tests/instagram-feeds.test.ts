import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { cuid, getDb } from '../src/db';
import { createInstagramMediaMiddleware } from '../src/instagram-media';
import {
  extractCsrfToken,
  fetchInstagramReelMedia,
  fetchInstagramReels,
  instagramCookie,
  instagramFeedUrl,
  isInstagramUrlExpired,
  parseInstagramProfileUrl,
  parseInstagramUrlDuration,
  parseInstagramUrlExpiry,
  resetInstagramQueryCache,
  shortcodeToMediaId,
  type InstagramFetcher,
} from '../src/lib/instagram-feeds';
import { refreshAllFeeds, refreshSingleFeed } from '../src/lib/feed-refresh';
import type { InstagramMedia } from '../src/lib/types';
import { createFeed, itemsOf, json, request, resetDb } from './helpers';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

function fakeReelsPageHtml(profileId: string, preloadJsUrl?: string): string {
  const preload = preloadJsUrl ? `<link rel="preload" href="${preloadJsUrl}" as="script" />` : '';
  return `<!DOCTYPE html><html><head>${preload}</head><body><script type="application/json">{"actorID":"17841450164867608","profile_id":"${profileId}","LSD",[],{"token":"test_lsd_token"},"DTSGInitialData",[],{"token":"test_dtsg_token"}}</script></body></html>`;
}

function fakeReelDetailHtml(media: Record<string, unknown>): string {
  const payload = { require: [['ScheduledServerJS', 'handle', null, [{ result: { data: { item: media } } }]]] };
  return `<!DOCTYPE html><html><body><script type="application/json" data-sjs>${JSON.stringify(payload)}</script></body></html>`;
}

describe('Instagram URL & helper parsing', () => {
  it.each([
    ['https://www.instagram.com/Creator.Name/', { username: 'creator.name' }],
    ['https://instagram.com/creator_1', { username: 'creator_1' }],
    ['https://m.instagram.com/creator_1/reels/?igsh=abc123', { username: 'creator_1' }],
    ['https://www.instagram.com/a/', { username: 'a' }],
  ])('parses profile URL %s', (url, expected) => {
    expect(parseInstagramProfileUrl(url)).toEqual(expected);
  });

  it.each([
    ['https://www.instagram.com/reel/Cx12345AbCd/'],
    ['https://www.instagram.com/p/Cx12345AbCd/'],
    ['https://www.instagram.com/explore/'],
    ['https://www.instagram.com/accounts/login/'],
    ['https://www.instagram.com/user/tagged/'],
    ['https://www.instagram.com/bad..name/'],
    ['https://www.instagram.com/.leadingdot/'],
    ['https://example.com/creator/'],
    ['not a url'],
  ])('rejects non-profile URL %s', (url) => {
    expect(parseInstagramProfileUrl(url)).toBeNull();
  });

  it('canonicalizes profile URLs', () => {
    expect(instagramFeedUrl({ username: 'my_creator' })).toBe('https://www.instagram.com/my_creator/');
  });

  it('converts shortcodes to numeric media IDs', () => {
    expect(shortcodeToMediaId('B')).toBeNull();
    expect(shortcodeToMediaId('AAAAAA')).toBe('0');
    expect(shortcodeToMediaId('AAAAAB')).toBe('1');
    expect(shortcodeToMediaId('Cx12345AbCd')).toMatch(/^\d+$/);
  });

  it('parses CDN expiry and efg duration from signed Instagram CDN URLs', () => {
    const efg = Buffer.from(JSON.stringify({ duration_s: 91 })).toString('base64');
    const url = `https://scontent.cdninstagram.com/v/reel.mp4?efg=${encodeURIComponent(efg)}&oe=67890000&oh=abc`;
    const exp = parseInstagramUrlExpiry(url);
    expect(exp).toBe(0x67890000 * 1000);
    expect(parseInstagramUrlDuration(url)).toBe(91);
    expect(isInstagramUrlExpired(exp, 0x67890000 * 1000 - 10_000)).toBe(true);
    expect(isInstagramUrlExpired(exp, 0x67890000 * 1000 - 120_000)).toBe(false);
    expect(parseInstagramUrlExpiry('https://scontent.cdninstagram.com/v/reel.mp4')).toBeNull();
  });

  it('normalizes INSTAGRAM_COOKIE from bare sessionid or full Cookie header', () => {
    const prev = process.env.INSTAGRAM_COOKIE;
    try {
      delete process.env.INSTAGRAM_COOKIE;
      expect(instagramCookie()).toBeNull();

      process.env.INSTAGRAM_COOKIE = 'bare_session_value';
      expect(instagramCookie()).toBe('sessionid=bare_session_value');
      expect(extractCsrfToken(instagramCookie()!)).toBeNull();

      process.env.INSTAGRAM_COOKIE = 'sessionid=abc; csrftoken=tok123; ds_user_id=99';
      expect(instagramCookie()).toBe('sessionid=abc; csrftoken=tok123; ds_user_id=99');
      expect(extractCsrfToken(instagramCookie()!)).toBe('tok123');
    } finally {
      if (prev === undefined) delete process.env.INSTAGRAM_COOKIE;
      else process.env.INSTAGRAM_COOKIE = prev;
    }
  });
});

describe('Instagram Reels fetcher (SSR + GraphQL)', () => {
  const prevCookie = process.env.INSTAGRAM_COOKIE;
  beforeEach(() => {
    resetInstagramQueryCache();
    process.env.INSTAGRAM_COOKIE = 'sessionid=test_sess; csrftoken=test_csrf; ds_user_id=42';
  });
  afterEach(() => {
    if (prevCookie === undefined) delete process.env.INSTAGRAM_COOKIE;
    else process.env.INSTAGRAM_COOKIE = prevCookie;
  });

  it('fetches Reels via profile SSR + PolarisProfileReelsTabContentQuery + Reel SSR details', async () => {
    const calls: { url: string; method?: string; csrf?: string | null; lsd?: string | null }[] = [];
    const futureOe = Math.floor((Date.now() + 3_600_000) / 1000).toString(16);
    const efg = Buffer.from(JSON.stringify({ duration_s: 43 })).toString('base64');

    const fetcher: InstagramFetcher = async (url, init) => {
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method, csrf: headers.get('x-csrftoken'), lsd: headers.get('x-fb-lsd') });
      if (url === 'https://www.instagram.com/skatepark/reels/') {
        return htmlResponse(fakeReelsPageHtml('123456789'));
      }
      if (url === 'https://www.instagram.com/graphql/query') {
        return jsonResponse({
          data: {
            fetch__XDTUserDict: {
              clips_connection: {
                edges: [
                  {
                    node: {
                      media: {
                        pk: '300111222333',
                        code: 'CxReelOne01',
                        original_width: 720,
                        original_height: 1280,
                        like_count: 500,
                        comment_count: 12,
                        play_count: 15000,
                        image_versions2: {
                          candidates: [
                            { width: 405, height: 405, url: 'https://cdn.example.com/square.jpg' },
                            { width: 405, height: 720, url: 'https://cdn.example.com/p720.jpg' },
                          ],
                        },
                      },
                    },
                  },
                  {
                    node: {
                      media: {
                        pk: '300111222444',
                        code: 'CxReelTwo02',
                        image_versions2: { candidates: [{ width: 405, height: 720, url: 'https://cdn.example.com/p2.jpg' }] },
                      },
                    },
                  },
                ],
              },
            },
          },
        });
      }
      if (url === 'https://www.instagram.com/reel/CxReelOne01/') {
        return htmlResponse(
          fakeReelDetailHtml({
            code: 'CxReelOne01',
            pk: '300111222333',
            taken_at: 1_760_000_000,
            caption: { text: 'First line headline\nSecond line details here.' },
            video_versions: [
              { width: 720, height: 1280, url: `https://cdn.example.com/720.mp4?efg=${encodeURIComponent(efg)}&oe=${futureOe}` },
              { width: 1080, height: 1920, url: `https://cdn.example.com/1080.mp4?efg=${encodeURIComponent(efg)}&oe=${futureOe}` },
            ],
            image_versions2: { candidates: [{ width: 405, height: 720, url: 'https://cdn.example.com/p720.jpg' }] },
          }),
        );
      }
      if (url === 'https://www.instagram.com/reel/CxReelTwo02/') {
        return htmlResponse(
          fakeReelDetailHtml({
            code: 'CxReelTwo02',
            pk: '300111222444',
            taken_at: 1_759_900_000,
            caption: null,
            video_versions: [{ width: 720, height: 1280, url: `https://cdn.example.com/two.mp4?oe=${futureOe}` }],
          }),
        );
      }
      return new Response('not found', { status: 404 });
    };

    const items = await fetchInstagramReels({ username: 'skatepark' }, new Date('2026-12-31T00:00:00Z'), fetcher);
    expect(calls[1].method).toBe('POST');
    expect(calls[1].csrf).toBe('test_csrf');
    expect(calls[1].lsd).toBe('test_lsd_token');
    expect(items).toHaveLength(2);

    expect(items[0].guid).toBe('ig:CxReelOne01');
    expect(items[0].link).toBe('https://www.instagram.com/reel/CxReelOne01/');
    expect(items[0].title).toBe('First line headline');
    expect(items[0].summary).toBe('First line headline\nSecond line details here.');
    expect(items[0].author).toBe('@skatepark');
    expect(items[0].uploadedAt?.getTime()).toBe(1_760_000_000 * 1000);

    const media0 = JSON.parse(items[0].media!) as InstagramMedia;
    expect(media0.kind).toBe('instagram');
    expect(media0.shortcode).toBe('CxReelOne01');
    expect(media0.mediaId).toBe('300111222333');
    expect(media0.videoUrl).toContain('1080.mp4');
    expect(media0.posterUrl).toBe('https://cdn.example.com/p720.jpg');
    expect(media0.duration).toBe(43);

    expect(items[1].title).toBe('Reel by @skatepark');
    expect(items[1].summary).toBeNull();
  });

  it('auto-discovers a rotated GraphQL doc_id from preload JS bundles when the default doc_id errors', async () => {
    const jsBundleUrl = 'https://static.cdninstagram.com/rsrc.php/v4/test-reels.js';
    const seenDocIds: string[] = [];
    const fetcher: InstagramFetcher = async (url, init) => {
      if (url === 'https://www.instagram.com/creator/reels/') {
        return htmlResponse(fakeReelsPageHtml('987654321', jsBundleUrl));
      }
      if (url === jsBundleUrl) {
        return new Response(
          `__d("PolarisProfileReelsTabContentQuery_instagramRelayOperation",[],(function(a,b,c,d,e,f){e.exports="999888777666555";a.exports="999888777666555"}),null);` +
            `__d("PolarisProfileReelsTabContentQuery$Parameters",[],(function(){return{__relay_internal__pv__NewFlag:1}}),null);`,
          { status: 200, headers: { 'Content-Type': 'application/javascript' } },
        );
      }
      if (url === 'https://www.instagram.com/graphql/query') {
        const params = new URLSearchParams(String(init?.body ?? ''));
        const docId = params.get('doc_id') ?? '';
        seenDocIds.push(docId);
        if (docId !== '999888777666555') {
          return jsonResponse({ errors: [{ message: 'missing_required_variable_value' }] });
        }
        return jsonResponse({
          data: {
            fetch__XDTUserDict: {
              clips_connection: {
                edges: [{ node: { media: { code: 'CxRotated01', pk: '111222' } } }],
              },
            },
          },
        });
      }
      if (url === 'https://www.instagram.com/reel/CxRotated01/') {
        return htmlResponse(
          fakeReelDetailHtml({
            code: 'CxRotated01',
            pk: '111222',
            taken_at: 1_760_000_500,
            caption: { text: 'Recovered after doc_id rotation' },
            video_versions: [{ width: 720, height: 1280, url: 'https://cdn.example.com/rot.mp4' }],
          }),
        );
      }
      return new Response('not found', { status: 404 });
    };

    const items = await fetchInstagramReels({ username: 'creator' }, new Date(), fetcher);
    expect(seenDocIds).toEqual(['40699992612978096', '999888777666555']);
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe('Recovered after doc_id rotation');
  });

  it('throws 401 when Instagram returns a not-logged-in page', async () => {
    const fetcher: InstagramFetcher = async () =>
      htmlResponse('<!DOCTYPE html><html class="not-logged-in"><body><a href="/accounts/login/">Log in</a></body></html>');
    await expect(fetchInstagramReels({ username: 'creator' }, new Date(), fetcher)).rejects.toThrow(/401/);
  });

  it('refreshes single Reel media URLs via /reel/<shortcode>/ SSR JSON', async () => {
    const futureOe = Math.floor((Date.now() + 7_200_000) / 1000).toString(16);
    const fetcher: InstagramFetcher = async (url) => {
      expect(url).toBe('https://www.instagram.com/reel/CxReelOne01/');
      return htmlResponse(
        fakeReelDetailHtml({
          code: 'CxReelOne01',
          pk: '300111222333',
          video_versions: [{ width: 720, height: 1280, url: `https://cdn.example.com/fresh.mp4?oe=${futureOe}` }],
          image_versions2: { candidates: [{ width: 405, height: 720, url: 'https://cdn.example.com/fresh.jpg' }] },
        }),
      );
    };
    const fresh = await fetchInstagramReelMedia('CxReelOne01', '300111222333', fetcher);
    expect(fresh?.videoUrl).toBe(`https://cdn.example.com/fresh.mp4?oe=${futureOe}`);
    expect(fresh?.posterUrl).toBe('https://cdn.example.com/fresh.jpg');
    expect(fresh?.videoExpiresAt).toBe(Number.parseInt(futureOe, 16) * 1000);
  });
});

describe('Instagram feed API, refresh orchestration, media proxy, and cards', () => {
  let cacheDir: string;
  const prevCookie = process.env.INSTAGRAM_COOKIE;
  const prevCacheDir = process.env.IG_MEDIA_CACHE_DIR;

  beforeEach(() => {
    resetDb();
    resetInstagramQueryCache();
    cacheDir = mkdtempSync(path.join(tmpdir(), 'nr-ig-test-'));
    process.env.IG_MEDIA_CACHE_DIR = cacheDir;
    delete process.env.INSTAGRAM_COOKIE;
  });

  afterEach(() => {
    if (prevCookie === undefined) delete process.env.INSTAGRAM_COOKIE;
    else process.env.INSTAGRAM_COOKIE = prevCookie;
    if (prevCacheDir === undefined) delete process.env.IG_MEDIA_CACHE_DIR;
    else process.env.IG_MEDIA_CACHE_DIR = prevCacheDir;
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it('creates an INSTAGRAM feed via POST /api/feeds, canonicalizes URL, and rejects duplicates and post links', async () => {
    const bad = await json('POST', '/api/feeds', {
      name: 'Single Reel',
      url: 'https://www.instagram.com/reel/Cx12345AbCd/',
      topics: ['CULTURE'],
    });
    expect(bad.status).toBe(400);

    const created = await json('POST', '/api/feeds', {
      name: 'Skate Clips',
      url: 'https://instagram.com/SkateClips/reels/?igsh=track123',
      topics: ['CULTURE'],
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { data: { url: string; sourceKind: string } };
    expect(body.data.url).toBe('https://www.instagram.com/skateclips/');
    expect(body.data.sourceKind).toBe('INSTAGRAM');

    const dup = await json('POST', '/api/feeds', {
      name: 'Skate Clips Again',
      url: 'https://www.instagram.com/skateclips/',
      topics: ['CULTURE'],
    });
    expect(dup.status).toBe(409);
  });

  it('refreshes INSTAGRAM feeds with cooldown, reuses cached Reels, and stops batch early on 429', async () => {
    process.env.INSTAGRAM_COOKIE = 'sessionid=test_sess; csrftoken=test_csrf';
    const recentFeed = createFeed({
      name: 'Recent Creator',
      url: 'https://www.instagram.com/recent_creator/',
      sourceKind: 'INSTAGRAM',
      topic: 'CULTURE',
      lastFetched: Date.now() - 10 * 60_000, // within 3h cooldown
    });
    const staleFeed = createFeed({
      name: 'Stale Creator',
      url: 'https://www.instagram.com/stale_creator/',
      sourceKind: 'INSTAGRAM',
      topic: 'CULTURE',
      lastFetched: Date.now() - 5 * 3_600_000,
    });

    const futureOe = Math.floor((Date.now() + 7_200_000) / 1000).toString(16);
    const requested: string[] = [];
    const fetcher: InstagramFetcher = async (url) => {
      requested.push(url);
      if (url.endsWith('/reels/')) return htmlResponse(fakeReelsPageHtml('555'));
      if (url.endsWith('/graphql/query')) {
        return jsonResponse({
          data: {
            fetch__XDTUserDict: {
              clips_connection: {
                edges: [{ node: { media: { code: 'CxStale0001', pk: '5550001' } } }],
              },
            },
          },
        });
      }
      if (url.includes('/reel/CxStale0001/')) {
        return htmlResponse(
          fakeReelDetailHtml({
            code: 'CxStale0001',
            pk: '5550001',
            taken_at: 1_760_000_000,
            caption: { text: 'Fresh reel from stale creator' },
            video_versions: [{ width: 720, height: 1280, url: `https://cdn.example.com/s1.mp4?oe=${futureOe}` }],
          }),
        );
      }
      return new Response('not found', { status: 404 });
    };

    const res = await refreshAllFeeds({ instagramFetcher: fetcher });
    expect(res.refreshed).toBe(2);
    expect(res.newItems).toBe(1);
    expect(res.failed).toBe(0);
    expect(requested.every((u) => !u.includes('recent_creator'))).toBe(true);
    expect(itemsOf(staleFeed.id)).toHaveLength(1);
    expect(itemsOf(recentFeed.id)).toHaveLength(0);

    // Second refresh of staleFeed reuses already-stored fresh Reel without re-fetching /reel/CxStale0001/!
    requested.length = 0;
    const second = await refreshSingleFeed(staleFeed.id, { instagramFetcher: fetcher });
    expect(second.ok).toBe(true);
    expect(requested.some((u) => u.includes('/reel/CxStale0001/'))).toBe(false);

    // Rate-limit test: 429 on first creator stops the rest of the batch immediately.
    const rateLimitedA = createFeed({
      name: 'A',
      url: 'https://www.instagram.com/aaa_creator/',
      sourceKind: 'INSTAGRAM',
      topic: 'CULTURE',
    });
    const rateLimitedB = createFeed({
      name: 'B',
      url: 'https://www.instagram.com/bbb_creator/',
      sourceKind: 'INSTAGRAM',
      topic: 'CULTURE',
    });
    const rlCalls = vi.fn<InstagramFetcher>(async () => new Response('rate limited', { status: 429 }));
    const rlRes = await refreshAllFeeds({ instagramFetcher: rlCalls, forceInstagram: true });
    expect(rlCalls).toHaveBeenCalledTimes(1);
    expect(rlRes.failed).toBeGreaterThanOrEqual(2);
    expect(itemsOf(rateLimitedA.id)).toHaveLength(0);
    expect(itemsOf(rateLimitedB.id)).toHaveLength(0);
  });

  it('serves cached WebP posters and Range-proxied video with transparent expiry refresh', async () => {
    process.env.INSTAGRAM_COOKIE = 'sessionid=test_sess; csrftoken=test_csrf';
    const feed = createFeed({
      name: 'Creator',
      url: 'https://www.instagram.com/creator/',
      sourceKind: 'INSTAGRAM',
      topic: 'CULTURE',
    });
    const expiredOe = Math.floor((Date.now() - 3_600_000) / 1000).toString(16);
    const freshOe = Math.floor((Date.now() + 7_200_000) / 1000).toString(16);
    const media: InstagramMedia = {
      kind: 'instagram',
      shortcode: 'CxProxy0001',
      mediaId: '9990001',
      username: 'creator',
      posterUrl: 'https://cdn.example.com/poster.png',
      videoUrl: `https://cdn.example.com/expired.mp4?oe=${expiredOe}`,
      videoExpiresAt: Number.parseInt(expiredOe, 16) * 1000,
      width: 720,
      height: 1280,
      duration: 21,
      likeCount: 10,
      commentCount: 2,
      playCount: 100,
    };
    getDb()
      .prepare(
        `INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "publishedAt", "fetchedAt", "media")
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cuid(),
        feed.id,
        'ig:CxProxy0001',
        'Proxy test reel',
        'https://www.instagram.com/reel/CxProxy0001/',
        Date.now(),
        Date.now(),
        JSON.stringify(media),
      );

    const pngBuf = await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: 220, g: 40, b: 80 } },
    })
      .png()
      .toBuffer();

    const apiFetcher = vi.fn<InstagramFetcher>(async () =>
      htmlResponse(
        fakeReelDetailHtml({
          code: 'CxProxy0001',
          pk: '9990001',
          video_versions: [{ width: 720, height: 1280, url: `https://cdn.example.com/fresh.mp4?oe=${freshOe}` }],
          image_versions2: { candidates: [{ width: 405, height: 720, url: 'https://cdn.example.com/poster.png' }] },
        }),
      ),
    );

    const mediaFetcher = vi.fn<InstagramFetcher>(async (url, init) => {
      if (url.includes('poster.png')) {
        return new Response(new Uint8Array(pngBuf), { status: 200, headers: { 'Content-Type': 'image/png' } });
      }
      if (url.includes('fresh.mp4')) {
        const range = new Headers(init?.headers).get('range');
        return new Response('mp4-bytes', {
          status: range ? 206 : 200,
          headers: {
            'Content-Type': 'video/mp4',
            'Accept-Ranges': 'bytes',
            ...(range ? { 'Content-Range': 'bytes 0-8/9' } : {}),
          },
        });
      }
      return new Response('expired', { status: 403 });
    });

    const testApp = new Hono();
    testApp.use('*', createInstagramMediaMiddleware({ apiFetcher, mediaFetcher }));

    const missing = await testApp.request('http://localhost/_ig/video/CxUnknown99');
    expect(missing.status).toBe(404);

    const poster1 = await testApp.request('http://localhost/_ig/poster/CxProxy0001.webp');
    expect(poster1.status).toBe(200);
    expect(poster1.headers.get('content-type')).toBe('image/webp');
    expect((await poster1.arrayBuffer()).byteLength).toBeGreaterThan(0);

    const poster2 = await testApp.request('http://localhost/_ig/poster/CxProxy0001.webp');
    expect(poster2.status).toBe(200);
    expect(mediaFetcher.mock.calls.filter(([u]) => u.includes('poster.png'))).toHaveLength(1);

    const videoRes = await testApp.request('http://localhost/_ig/video/CxProxy0001', {
      headers: { Range: 'bytes=0-8' },
    });
    expect(videoRes.status).toBe(206);
    expect(videoRes.headers.get('content-type')).toBe('video/mp4');
    expect(videoRes.headers.get('content-range')).toBe('bytes 0-8/9');
    expect(await videoRes.text()).toBe('mp4-bytes');
    expect(apiFetcher).toHaveBeenCalledTimes(1);

    const persisted = JSON.parse(itemsOf(feed.id)[0].media!) as InstagramMedia;
    expect(persisted.videoUrl).toBe(`https://cdn.example.com/fresh.mp4?oe=${freshOe}`);
  });

  it('renders Instagram Reel cards on / and allows instagram.com in CSP frame-src', async () => {
    process.env.INSTAGRAM_COOKIE = 'sessionid=test_sess; csrftoken=test_csrf';
    const feed = createFeed({
      name: 'Street Skate',
      url: 'https://www.instagram.com/streetskate/',
      sourceKind: 'INSTAGRAM',
      topic: 'CULTURE',
    });
    const fetcher: InstagramFetcher = async (url) => {
      if (url.endsWith('/reels/')) return htmlResponse(fakeReelsPageHtml('777'));
      if (url.endsWith('/graphql/query')) {
        return jsonResponse({
          data: {
            fetch__XDTUserDict: {
              clips_connection: {
                edges: [{ node: { media: { code: 'CxCardTest1', pk: '7770001' } } }],
              },
            },
          },
        });
      }
      return htmlResponse(
        fakeReelDetailHtml({
          code: 'CxCardTest1',
          pk: '7770001',
          taken_at: Math.floor(Date.now() / 1000) - 600,
          caption: { text: 'Kickflip down the stairs\nLonger description line that should stay hidden on Reel cards.' },
          video_duration: 34,
          video_versions: [{ width: 720, height: 1280, url: 'https://cdn.example.com/kickflip.mp4' }],
          image_versions2: { candidates: [{ width: 405, height: 720, url: 'https://cdn.example.com/kickflip.jpg' }] },
        }),
      );
    };

    const r = await refreshSingleFeed(feed.id, { instagramFetcher: fetcher });
    expect(r.ok).toBe(true);
    expect(r.newItems).toBe(1);

    const res = await request('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain('https://www.instagram.com');
    const html = await res.text();
    expect(html).toContain('ig-card');
    expect(html).toContain('ig-stage');
    expect(html).toContain('data-testid="instagram-reel-box"');
    expect(html).toContain('data-ig-video="/_ig/video/CxCardTest1"');
    expect(html).toContain('data-ig-poster="/_ig/poster/CxCardTest1.webp"');
    expect(html).toContain('src="/_ig/poster/CxCardTest1.webp"');
    expect(html).toContain('0:34');
    expect(html).toContain('Kickflip down the stairs');
    expect(html).not.toContain('Longer description line that should stay hidden on Reel cards.');
    expect(html).not.toContain('class="sum"');
  });
});
