import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { CSP } from '../src/app';
import type { RedditMedia } from '../src/lib/types';
import { createFeed, createTrial, json, request, resetDb, seedItems } from './helpers';
import { getDb } from '../src/db';

beforeEach(() => {
  resetDb();
});

const html = (path: string, init?: RequestInit) => request(path, init).then(async (r) => ({ res: r, body: await r.text() }));

it('renders discovery cards, attribution, settings and separate management controls', async () => {
  const followed = createFeed({ sourceKind: 'REDDIT', url: 'https://www.reddit.com/r/photos/' });
  seedItems(followed.id, 3);
  getDb().exec(`INSERT INTO RelatedSubreddit VALUES ('photos','film','Film',4000,'Related',0)`);
  await json('PUT', '/api/discovery/settings', { enabled: true, share: 75, breadth: 7 });
  const trial = createTrial('film');
  seedItems(trial, 2);
  for (const id of ['abcd1', 'abcd2']) {
    await json('POST', '/api/saved-links', { url: `https://reddit.com/r/film/comments/${id}/`, title: id, topic: 'NEWS' });
  }
  const { body } = await html('/');
  expect(body).toContain(`data-trial="${trial}"`);
  expect(body).toContain('via r/photos');
  expect(body).toContain('Follow r/film?');
  expect(body).toContain('Not for me');
  expect(body).not.toContain('>Discover<');
  expect(body).not.toContain('discover-pill');
  expect((await html('/?sort=new')).body).not.toContain('data-trial=');
  const manage = (await html('/manage')).body;
  expect(manage).toContain('/manage/settings');
  expect(manage).toContain('Previewing 1 subreddit');
  expect(manage).not.toContain('Suggested subreddits');
  getDb().exec(`INSERT INTO RelatedSubreddit VALUES ('photos','analog','Analog',5000,'Related',0)`);
  expect((await html('/manage')).body).toContain('Suggested subreddits (1)');
  await json('PUT', '/api/discovery/settings', { enabled: false, share: 75, breadth: 7 });
  const paused = (await html('/manage')).body;
  expect(paused).toContain('Discovery is off.');
  expect(paused).toContain('Paused: 1 subreddit');
  expect(manage.match(/data-testid="feed-row"/g)).toHaveLength(1);
  const partial = (await html('/manage/settings', { headers: { 'X-Partial': '1' } })).body;
  expect(partial).not.toContain('<!doctype');
  expect(partial).toContain('value="75"');
  expect(partial).toContain('value="7"');
});

it('shows the primary topic label on full, partial, appended and saved cards while keeping the Save slug', async () => {
  getDb().prepare('UPDATE Topic SET label = ? WHERE slug = ?').run('Audio gear', 'MUSIC');
  const feed = createFeed({ topics: ['TECHNOLOGY', 'MUSIC'] });
  seedItems(feed.id, 1);
  const query = '?topic=TECHNOLOGY&sort=new';
  const pages = [
    await html('/' + query),
    await html('/' + query, { headers: { 'X-Partial': '1' } }),
    await html('/_f/items' + query),
  ];
  for (const { body } of pages) {
    const article = body.match(/<article\b.*?<\/article>/s)?.[0];
    expect(article).toContain('data-topic="MUSIC"');
    expect(article).toContain('>Audio gear<');
  }
  await json('POST', '/api/saved-links', { url: 'https://example.com/album', title: 'Album', topic: 'MUSIC' });
  expect((await html('/saved')).body.match(/<article\b.*?<\/article>/s)?.[0]).toContain('>Audio gear<');
});

describe('GET /', () => {
  it('renders the full document with nav, pills and feed list', async () => {
    const feed = createFeed({ name: 'HN', topic: 'TECHNOLOGY' });
    seedItems(feed.id, 3);
    const { res, body } = await html('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(body.startsWith('<!doctype html>')).toBe(true);
    for (const id of [
      'nav-bar',
      'nav-manage-link',
      'type-filter-row',
      'type-pill-FEED',
      'type-pill-SAVED',
      'topic-filter-row',
      'topic-pill-ALL',
      'topic-pill-TECHNOLOGY',
      'feed-list',
      'refresh-button',
      'sort-recommended',
      'sort-new',
      'effort-filter',
      'effort-all',
      'effort-quick',
      'effort-high',
      'shuffle-button',
      'sentinel',
      'feed-card',
      'save-feed-item-btn',
      'hide-feed-item-btn',
      'archive-feed-item-btn',
    ]) {
      expect(body, id).toContain(`data-testid="${id}"`);
    }
    expect(body.match(/data-testid="feed-card"/g)).toHaveLength(3);
    expect(body).not.toContain('class="ty"');
    expect(body).toContain('Not Brain Rot');
    expect(body).toContain('rel="manifest" href="/manifest.json"');
    expect(body).toContain('name="apple-mobile-web-app-status-bar-style" content="black-translucent"');
  });

  it('renders Hot infinite-scroll cursor and effort filter state across / and /_f/items, plus Manage effort controls', async () => {
    const low = createFeed({ name: 'Quick Feed', effort: 'low', url: 'https://quick.example/rss' });
    const high = createFeed({ name: 'Deep Feed', effort: 'high', url: 'https://deep.example/rss' });
    seedItems(low.id, 35);
    seedItems(high.id, 5);

    const page1 = await html('/?effort=quick');
    expect(page1.body).toContain('data-current-effort="quick"');
    expect(page1.body).toContain('data-testid="effort-quick" aria-pressed="true"');
    expect(page1.body).toContain('data-effort="low"');
    expect(page1.body).not.toContain('magnetic-counter');
    expect(page1.body.match(/data-testid="feed-card"/g)).toHaveLength(30);
    const cursorMatch = page1.body.match(/data-cursor="([^"]+)"/);
    expect(cursorMatch?.[1]).toMatch(/^\d+:30$/);
    expect(page1.body).toContain('data-q="sort=recommended&amp;effort=quick"');

    const page2 = await html(`/_f/items?sort=recommended&effort=quick&cursor=${encodeURIComponent(cursorMatch![1])}`);
    expect(page2.body.match(/data-testid="feed-card"/g)).toHaveLength(5);
    expect(page2.body).not.toContain('Deep Feed');

    const manage = await html('/manage');
    expect(manage.body).toContain('data-testid="feed-effort-picker"');
    expect(manage.body).toContain('data-testid="add-feed-effort"');
    expect(manage.body).toContain('data-testid="edit-feed-effort"');
    expect(manage.body).toContain('data-effort="low"');
    expect(manage.body).toContain('data-effort="high"');
  });

  it('embeds telemetry content keys on feed cards and renders Recommendation & history on Manage', async () => {
    const feed = createFeed({ name: 'Essays', effort: 'high', url: 'https://essays.example/rss' });
    seedItems(feed.id, 1);

    const home = await html('/');
    expect(home.body).toContain('data-telemetry="1"');
    expect(home.body).toContain(`data-source-feed="${feed.id}"`);
    expect(home.body).toContain(`data-content-key="url:https://example.com/items/${feed.id}-0"`);

    await json('POST', '/api/events', {
      events: [{ eventType: 'save', contentKey: `url:https://example.com/items/${feed.id}-0`, feedId: feed.id }],
    });
    const manage = await html('/manage');
    expect(manage.body).toContain('data-manage-section="telemetry"');
    expect(manage.body).toContain('data-testid="telemetry-manager"');
    expect(manage.body).toContain('data-testid="telemetry-toggle"');
    expect(manage.body).toContain('data-testid="telemetry-stats"');
    expect(manage.body).toContain('data-testid="telemetry-top-feeds"');
    expect(manage.body).toContain('Essays');
    expect(manage.body).toContain('data-testid="clear-telemetry-btn"');

    await json('PUT', '/api/events/settings', { enabled: false });
    expect((await html('/')).body).toContain('data-telemetry="0"');
  });

  it("sends no Referrer-Policy (YouTube's player needs the Referer)", async () => {
    for (const path of ['/', '/saved', '/manage', '/api/topics']) {
      expect((await request(path)).headers.get('Referrer-Policy'), path).toBeNull();
    }
  });

  it('sets the Content-Security-Policy header on pages, API and static responses', async () => {
    expect((await request('/')).headers.get('Content-Security-Policy')).toBe(CSP);
    expect((await request('/api/topics')).headers.get('Content-Security-Policy')).toBe(CSP);
    expect(CSP).toContain("frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://www.instagram.com;");
    expect(CSP).toContain("frame-ancestors 'none'");
  });

  it('renders the Autoplay switch on Manage only, pressed by default', async () => {
    for (const path of ['/', '/saved']) {
      const { body } = await html(path);
      expect(body, path).not.toContain('autoplay-toggle');
    }
    const { body } = await html('/manage');
    expect(body).toMatch(/<button[^>]*data-act="autoplay"[^>]*data-testid="autoplay-toggle"[^>]*aria-pressed="true"/);
  });

  it('marks the Feed pill and the topic pill from the query', async () => {
    const { body } = await html('/?topic=MUSIC');
    expect(body).toMatch(/data-testid="type-pill-FEED"[^>]*aria-current="true"/);
    expect(body).toMatch(/data-testid="topic-pill-MUSIC"[^>]*aria-current="true"/);
    expect(body).not.toMatch(/data-testid="type-pill-SAVED"[^>]*aria-current/);
  });

  it('ignores a legacy ?type= param and shows every feed', async () => {
    const a = createFeed({ url: 'https://a.example' });
    const b = createFeed({ url: 'https://b.example' });
    seedItems(a.id, 2);
    seedItems(b.id, 3);
    const { body } = await html('/?type=BLOG');
    expect(body.match(/data-testid="feed-card"/g)).toHaveLength(5);
    expect(body).toMatch(/data-testid="type-pill-FEED"[^>]*aria-current="true"/);
  });

  it('shows the empty state when no items match', async () => {
    const { body } = await html('/');
    expect(body).toContain('No items match these filters yet.');
  });

  it('renders "Failed to load feed." for an invalid topic', async () => {
    const { res, body } = await html('/?topic=nope');
    expect(res.status).toBe(200);
    expect(body).toContain('Failed to load feed.');
  });

  it('omits the feeds menu on the All tab and on topics with no active feeds', async () => {
    createFeed({ name: 'HN', topic: 'TECHNOLOGY' });
    createFeed({ name: 'Paused', topic: 'MUSIC', url: 'https://paused.example/rss', isActive: false });

    const all = await html('/');
    expect(all.body).not.toContain('data-testid="feeds-menu-button"');
    expect(all.body).not.toContain('data-testid="feed-picker-menu"');
    expect(all.body).toContain('>Refresh feeds<');

    const emptyTopic = await html('/?topic=MUSIC');
    expect(emptyTopic.body).not.toContain('data-testid="feeds-menu-button"');
    expect(emptyTopic.body).not.toContain('data-testid="feed-picker-menu"');
  });

  it('renders a hidden feeds menu on topic tabs with active feeds sorted alphabetically and supports filtering by feed', async () => {
    const zed = createFeed({ name: 'Zed News', topic: 'NEWS', url: 'https://zed.example/rss' });
    const alpha = createFeed({ name: 'alpha blog', topic: 'NEWS', url: 'https://alpha.example/rss' });
    createFeed({ name: 'Paused News', topic: 'NEWS', url: 'https://paused.example/rss', isActive: false });
    createFeed({ name: 'Other Topic', topic: 'MUSIC', url: 'https://music.example/rss' });
    seedItems(zed.id, 2);
    seedItems(alpha.id, 3);

    const topicPage = await html('/?topic=NEWS');
    expect(topicPage.body).toContain('data-testid="feeds-menu-button"');
    expect(topicPage.body).toMatch(/data-testid="feeds-menu-button"[^>]*aria-expanded="false"/);
    expect(topicPage.body).toMatch(/data-testid="feed-picker-menu"[^>]*hidden/);
    expect(topicPage.body).toMatch(/data-testid="feed-pill-ALL"[^>]*aria-current="true"/);
    expect(topicPage.body).not.toContain('Paused News');
    expect(topicPage.body).not.toContain('Other Topic');
    expect(topicPage.body.indexOf(`data-testid="feed-pill-${alpha.id}"`)).toBeLessThan(
      topicPage.body.indexOf(`data-testid="feed-pill-${zed.id}"`),
    );
    expect(topicPage.body).toContain('>Refresh feeds<');
    expect(topicPage.body).not.toContain('data-feed-id=');
    expect(topicPage.body.match(/data-testid="feed-card"/g)).toHaveLength(5);

    const singleFeed = await html(`/?topic=NEWS&feedId=${alpha.id}&sort=new`);
    expect(singleFeed.body.match(/data-testid="feed-card"/g)).toHaveLength(3);
    expect(singleFeed.body).toMatch(/data-testid="feeds-menu-button"[^>]*data-active="true"/);
    expect(singleFeed.body).toContain('>alpha blog<');
    expect(singleFeed.body).toMatch(new RegExp(`data-testid="feed-pill-${alpha.id}"[^>]*aria-current="true"`));
    expect(singleFeed.body).not.toMatch(/data-testid="feed-pill-ALL"[^>]*aria-current/);
    expect(singleFeed.body).toMatch(new RegExp(`data-testid="refresh-button"[^>]*data-feed-id="${alpha.id}"`));
    expect(singleFeed.body).toContain('>Refresh feed<');
    expect(singleFeed.body).toContain(`data-q="sort=new&amp;topic=NEWS&amp;feedId=${alpha.id}"`);
  });

  it('replaces saved items with Saved feed cards in All/topic streams while excluding them from the source feed', async () => {
    const feed = createFeed({ topic: 'NEWS' });
    seedItems(feed.id, 2);
    const saveRes = await json('POST', '/api/saved-links', {
      url: `https://example.com/items/${feed.id}-0`,
      title: 'S',
      topic: 'NEWS',
      notes: 'Keep handy',
    });
    const savedId = (await saveRes.json()).data.id as string;

    // Source feed excludes the saved item.
    const sourceFeed = await html(`/?topic=NEWS&feedId=${feed.id}`);
    expect(sourceFeed.body.match(/data-testid="feed-card"/g)).toHaveLength(1);

    // All and topic streams show 1 regular card + 1 Saved card (with Delete, not Save/Hide).
    const { body } = await html('/');
    expect(body.match(/data-testid="feed-card"/g)).toHaveLength(2);
    expect(body).toContain('data-saved-link-card="1"');
    expect(body).toContain('data-source-feed="saved:NEWS"');
    expect(body).toContain(`data-id="${savedId}"`);
    expect(body).toContain(`data-content-key="saved:saved-link-${savedId}"`);
    expect(body).toContain('Keep handy');
    expect(body).toContain('data-act="delete-saved"');

    // Topic feeds picker exposes the Saved virtual feed.
    const newsPage = await html('/?topic=NEWS');
    expect(newsPage.body).toContain('data-testid="feed-pill-saved:NEWS"');
  });

  it('returns only nav + main (no <html>) for X-Partial requests', async () => {
    const { res, body } = await html('/', { headers: { 'X-Partial': '1' } });
    expect(res.headers.get('Vary')).toContain('X-Partial');
    expect(body).not.toContain('<html');
    expect(body).not.toContain('<head>');
    expect(body).toContain('data-testid="nav-bar"');
    expect(body).toContain('data-testid="feed-list"');
  });

  it('stamps the document and partials with the build id, so a stale page can tell', async () => {
    const full = await html('/');
    expect(full.body).toContain('<html lang="en" data-build="dev">');
    const partial = await request('/', { headers: { 'X-Partial': '1' } });
    expect(partial.headers.get('X-Build')).toBe('dev');
  });

  it('renders the RYM card variant with a YouTube Music link and no archive button', async () => {
    const feed = createFeed({ name: 'RYM', url: 'local/rym_music_recs', sourceKind: 'LOCAL', topic: 'MUSIC' });
    const { getDb, cuid } = await import('../src/db');
    getDb()
      .prepare(
        `INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "summary", "author", "publishedAt", "sourceRank", "fetchedAt")
         VALUES (?, ?, 'rym-album-1', 'OK Computer', 'https://rateyourmusic.com/search?searchterm=x', 'Alt Rock | 16 June 1997 | RYM 4.30', 'Radiohead', ?, 0, ?)`,
      )
      .run(cuid(), feed.id, Date.now(), Date.now());
    const { body } = await html('/');
    expect(body).toContain('data-testid="youtube-music-feed-item-link"');
    expect(body).toContain('data-testid="preview-music-btn"');
    expect(body).toContain('data-artist="Radiohead"');
    expect(body).toContain('data-album="OK Computer"');
    expect(body).toContain('https://music.youtube.com/search?q=OK+Computer');
    expect(body).not.toContain('data-testid="archive-feed-item-btn"');
    expect(body).toContain('Radiohead');
    expect(body).toContain('RYM 4.30');
  });

  it('renders the ListenBrainz card variant with cover art, reason and artist+album YouTube Music search', async () => {
    const feed = createFeed({ name: 'ListenBrainz', url: 'local/listenbrainz_recs', sourceKind: 'LOCAL', topic: 'MUSIC' });
    const { getDb, cuid } = await import('../src/db');
    const media = JSON.stringify({
      kind: 'music',
      releaseGroupMbid: 'rg-123',
      artistMbid: 'art-123',
      releaseDate: '2013-04-08',
      coverUrl: 'https://coverartarchive.org/release/rel-123/999-250.jpg',
      reason: 'Connects La Femme & LCD Soundsystem',
      source: 'bridge',
      tags: ['coldwave', 'psychedelic'],
    });
    getDb()
      .prepare(
        `INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "summary", "author", "publishedAt", "sourceRank", "fetchedAt", "media")
         VALUES (?, ?, 'lb-rg-rg-123', 'Psycho Tropical Berlin', 'https://musicbrainz.org/release-group/rg-123', 'Connects La Femme & LCD Soundsystem', 'La Femme', ?, 0, ?, ?)`,
      )
      .run(cuid(), feed.id, Date.now(), Date.now(), media);
    const { body } = await html('/');
    expect(body).toContain('/_img/caa/release/rel-123/999-250.jpg');
    expect(body).toContain('Connects La Femme &amp; LCD Soundsystem');
    expect(body).toContain('coldwave, psychedelic · 2013');
    expect(body).toContain('data-title="La Femme - Psycho Tropical Berlin"');
    expect(body).not.toContain('data-testid="rym-search-feed-item-link"');
    expect(body).toContain('data-testid="youtube-music-feed-item-link"');
    expect(body).toContain('https://music.youtube.com/search?q=La+Femme+Psycho+Tropical+Berlin');
    expect(body).toContain('data-testid="preview-music-btn"');
    expect(body).toContain('data-artist="La Femme"');
    expect(body).toContain('data-album="Psycho Tropical Berlin"');
    expect(body).not.toContain('data-testid="archive-feed-item-btn"');
  });

  it('renders the ListenBrainz Fresh Releases card variant with full release date and no archive button', async () => {
    const feed = createFeed({
      name: 'Fresh Releases',
      url: 'local/listenbrainz_fresh_releases',
      sourceKind: 'LOCAL',
      topic: 'MUSIC',
    });
    const { getDb, cuid } = await import('../src/db');
    const media = JSON.stringify({
      kind: 'music',
      releaseGroupMbid: 'rg-fresh-1',
      artistMbid: 'art-kglw',
      releaseDate: '2027-01-15',
      coverUrl: 'https://coverartarchive.org/release/rel-fresh-1/555-250.jpg',
      reason: 'Upcoming Album',
      source: 'fresh_release',
      tags: ['psychedelic rock', 'garage rock'],
    });
    getDb()
      .prepare(
        `INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "summary", "author", "publishedAt", "sourceRank", "fetchedAt", "media")
         VALUES (?, ?, 'lb-rg-rg-fresh-1', 'Phantom Island', 'https://musicbrainz.org/release-group/rg-fresh-1', 'Upcoming Album', 'King Gizzard', ?, 0, ?, ?)`,
      )
      .run(cuid(), feed.id, Date.now(), Date.now(), media);
    const { body } = await html('/');
    expect(body).toContain('/_img/caa/release/rel-fresh-1/555-250.jpg');
    expect(body).toContain('Upcoming Album');
    expect(body).toContain('psychedelic rock, garage rock · 15 Jan 2027');
    expect(body).toContain('data-title="King Gizzard - Phantom Island"');
    expect(body).toContain('https://music.youtube.com/search?q=King+Gizzard+Phantom+Island');
    expect(body).not.toContain('data-testid="archive-feed-item-btn"');
  });
});

describe('Reddit cards', () => {
  const savedRedlibUrl = process.env.REDLIB_URL;
  beforeEach(() => {
    process.env.REDLIB_URL = 'http://127.0.0.1:9';
  });
  afterEach(() => {
    if (savedRedlibUrl === undefined) delete process.env.REDLIB_URL;
    else process.env.REDLIB_URL = savedRedlibUrl;
  });

  const NO_MEDIA: RedditMedia = { images: [], video: null, url: null, score: null, comments: null };

  async function redditPost(media: Partial<RedditMedia> | null, link = 'https://www.reddit.com/r/pics/comments/abc12/t/') {
    const feed = createFeed({ name: 'r/pics', url: 'https://www.reddit.com/r/pics/', sourceKind: 'REDDIT', topic: 'NEWS' });
    const { getDb, cuid } = await import('../src/db');
    getDb()
      .prepare(
        `INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "summary", "publishedAt", "fetchedAt", "media")
         VALUES (?, ?, ?, 'A post', ?, 'Post text', ?, ?, ?)`,
      )
      .run(cuid(), feed.id, link, link, Date.now(), Date.now(), media && JSON.stringify({ ...NO_MEDIA, ...media }));
    return (await html('/?topic=NEWS')).body;
  }

  it('links the title to reddit.com and opens the thread, or the subreddit from its name, in the sheet', async () => {
    const body = await redditPost({ comments: 3, score: '42' });
    const card = body.slice(body.indexOf('data-testid="feed-card"'));
    expect(card.match(/<a [^>]*>/)![0]).toContain('href="https://www.reddit.com/r/pics/comments/abc12/t/"');
    expect(card.match(/<a [^>]*>/)![0]).toContain('data-sheet="/r/pics/comments/abc12/t"');
    expect(card).toContain('<button data-sheet="/r/pics" class="sub">r/pics</button>');
    expect(card).toMatch(/<button data-sheet="\/r\/pics\/comments\/abc12\/t" data-testid="comments-btn">3 comments<\/button>/);
    expect(card).toContain('↑ 42');
  });

  it("shows a post's images through the image shrinker: one full width, several as a gallery", async () => {
    let body = await redditPost({ images: ['/preview/pre/a.jpg?s=1'] });
    expect(body).toContain('<img class="rimg" src="/_img/preview/pre/a.jpg?s=1" loading="lazy" decoding="async" alt=""/>');
    expect(body).not.toContain('class="gal"');
    resetDb();
    body = await redditPost({ images: ['/preview/pre/a.jpg?s=1', '/preview/pre/b.jpg?s=2', '/img/c.jpg'] });
    expect(body.match(/class="rimg"/g)).toHaveLength(3);
    expect(body).toContain('<span class="gal-n">1 / 3</span>');
  });

  it('shows a video that downloads nothing until played, with a shrunk poster', async () => {
    const body = await redditPost({ video: { src: '/vid/abc/CMAF/1080.mp4', poster: '/preview/external-pre/p.png?s=3' } });
    expect(body).toMatch(/<video class="rvid" controls="" playsinline="" preload="none" poster="\/_img\/preview\/external-pre\/p.png\?s=3" src="\/vid\/abc\/CMAF\/1080.mp4">/);
  });

  it("gives a YouTube link post the YouTube player, and another link post a link to its site", async () => {
    let body = await redditPost({ url: 'https://youtu.be/OpG_9PRNzOA' });
    expect(body).toContain('<p class="sum">Post text</p>');
    expect(body).toContain('data-act="landscape"');
    expect(body).not.toContain('Show description');
    expect(body).toMatch(/<div class="yt-box [^"]*"><button type="button" data-act="yt" data-id="OpG_9PRNzOA"/);
    resetDb();
    body = await redditPost({ url: 'https://www.example.org/article' });
    expect(body).not.toContain('data-act="landscape"');
    expect(body).toContain('<a class="ext" href="https://www.example.org/article" target="_blank" rel="noopener noreferrer">example.org ↗</a>');
  });

  it('loads no frame with the feed; the one sheet sits outside #app', async () => {
    const body = await redditPost({ images: ['/preview/pre/a.jpg?s=1'] });
    expect(body).not.toContain('<iframe');
    expect(body.match(/data-testid="redlib-viewer"/g)).toHaveLength(1);
    expect(body.indexOf('data-testid="redlib-viewer"')).toBeGreaterThan(body.indexOf('id="app"'));
    const partial = await (await request('/?topic=NEWS', { headers: { 'X-Partial': '1' } })).text();
    expect(partial).not.toContain('redlib-viewer');
  });

  it('gives a reddit.com thread on a plain RSS card a Comments button', async () => {
    const feed = createFeed({ topic: 'NEWS' });
    const { getDb, cuid } = await import('../src/db');
    getDb()
      .prepare(
        `INSERT INTO "FeedItem" ("id", "feedId", "guid", "title", "link", "publishedAt", "fetchedAt")
         VALUES (?, ?, 'g', 'Lucid', 'https://www.reddit.com/r/unixporn/comments/1xv94f8/slug/', ?, ?)`,
      )
      .run(cuid(), feed.id, Date.now(), Date.now());
    const { body } = await html('/');
    expect(body).toContain('<button data-sheet="/r/unixporn/comments/1xv94f8/slug" data-testid="comments-btn">Comments</button>');
    expect(body).not.toContain('class="sub"');
  });

  it('shows plain cards, with no sheet, when REDLIB_URL is unset', async () => {
    delete process.env.REDLIB_URL;
    const body = await redditPost({ images: ['/preview/pre/a.jpg?s=1'], comments: 3 });
    expect(body).toContain('data-testid="feed-card"');
    expect(body).not.toContain('data-sheet');
    expect(body).not.toContain('class="rimg"');
    expect(body).not.toContain('redlib-viewer');
  });

  it('lets Manage refresh a REDDIT feed', async () => {
    createFeed({ name: 'r/pics', url: 'https://www.reddit.com/r/pics/', sourceKind: 'REDDIT' });
    const { body } = await html('/manage');
    expect(body).toMatch(/<button type="button" data-act="refresh-feed" class="row-btn">/);
  });
});

describe('GET /saved and /manage', () => {
  it('renders the saved page with its test ids', async () => {
    await json('POST', '/api/saved-links', { url: 'https://a.example', title: 'A link', topic: 'NEWS', notes: 'note' });
    const { res, body } = await html('/saved');
    expect(res.status).toBe(200);
    for (const id of ['nav-bar', 'type-filter-row', 'topic-filter-row', 'add-saved-link-btn', 'add-saved-link-modal', 'saved-link-card', 'saved-link-delete']) {
      expect(body, id).toContain(`data-testid="${id}"`);
    }
    expect(body).toMatch(/data-testid="type-pill-SAVED"[^>]*aria-current="true"/);
    expect(body).toContain('A link');
  });

  it('shows the saved empty state', async () => {
    const { body } = await html('/saved');
    expect(body).toContain('No saved links yet.');
  });

  it('renders the manage page with its test ids and no filter rows', async () => {
    createFeed({ name: 'Paused one', isActive: false, topics: ['NEWS', 'MUSIC'] });
    const { res, body } = await html('/manage');
    expect(res.status).toBe(200);
    const sections = [...body.matchAll(/<details data-manage-section="(\w+)"[^>]*>/g)];
    expect(sections.map((m) => m[1])).toEqual(['feeds', 'topics', 'reddit', 'telemetry']);
    expect(sections.every(([tag]) => !tag.includes(' open'))).toBe(true);
    expect(body).toContain('Reddit recommendations');
    expect(body).not.toContain('Trying ·');
    expect(body).not.toContain('Suggested subreddits');
    for (const id of [
      'topics-manager',
      'topic-input',
      'add-topic-btn',
      'topic-chip',
      'delete-topic-NEWS',
      'move-topic-left-NEWS',
      'move-topic-right-NEWS',
      'add-feed-btn',
      'add-feed-modal',
      'edit-feed-modal',
      'feed-row',
      'feed-pause-btn',
      'feed-edit-btn',
      'feed-delete-btn',
      'topic-checkbox-NEWS',
      'magnetic-toggle',
      'autoplay-toggle',
    ]) {
      expect(body, id).toContain(`data-testid="${id}"`);
    }
    expect(body).toContain('Magnetic feed view');
    expect(body).toContain("localStorage.getItem('nr-magnetic')!=='off'");
    expect(body).not.toContain('magnetic-counter');
    const tag = (id: string) => body.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`))![0];
    expect(tag('magnetic-toggle')).toContain('aria-pressed="true"');
    expect(tag('move-topic-left-NEWS')).toContain('disabled=""'); // first chip
    expect(tag('move-topic-right-NEWS')).not.toContain('disabled=""');
    expect(body).not.toContain('data-testid="type-filter-row"');
    expect(body).toContain('paused');
    expect(body).toContain('Resume');
  });

  it('renders the nav topic pills in the saved order, after All', async () => {
    const defaults = ['NEWS', 'MUSIC', 'LITERATURE', 'TECHNOLOGY', 'SCIENCE', 'CULTURE', 'POLITICS', 'OTHER'];
    await json('PUT', '/api/topics/order', { slugs: ['OTHER', ...defaults.filter((s) => s !== 'OTHER')] });
    const { body } = await html('/');
    const pills = [...body.matchAll(/data-testid="topic-pill-([A-Z0-9_]+)"/g)].map((m) => m[1]);
    expect(pills.slice(0, 3)).toEqual(['ALL', 'OTHER', 'NEWS']);
  });

  it('shows a YouTube feed\'s settings on its row and in data attributes for Edit', async () => {
    createFeed({
      name: 'GD',
      url: 'https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw',
      sourceKind: 'YOUTUBE',
      publishedAfter: Date.parse('2015-01-01T00:00:00Z'),
      publishedBefore: Date.parse('2018-01-01T00:00:00Z'),
      includeShorts: 1,
    });
    createFeed({ name: 'Blog', url: 'https://b.example/feed.xml' });
    const { body } = await html('/manage');
    const row = body.match(/<div[^>]*data-testid="feed-row"[^>]*data-name="GD"[^>]*>/)![0];
    expect(row).toContain('data-kind="YOUTUBE"');
    expect(row).toContain('data-start="2015-01-01"');
    expect(row).toContain('data-end="2017-12-31"');
    expect(row).toContain('data-shorts="1"');
    expect(body).toContain('2015-01-01 – 2017-12-31 · Shorts');
    const blog = body.match(/<div[^>]*data-testid="feed-row"[^>]*data-name="Blog"[^>]*>/)![0];
    expect(blog).toContain('data-url="https://b.example/feed.xml"');
    expect(blog).not.toContain('data-shorts');
  });

  it('labels a YouTube row by its sources and archive state', async () => {
    const { getDb } = await import('../src/db');
    const { seedVideos } = await import('./fixtures/youtube');
    createFeed({ name: 'Both', url: 'https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw', sourceKind: 'YOUTUBE' });
    createFeed({ name: 'Recent', url: 'https://www.youtube.com/channel/UCaaaaaaaaaaaaaaaaaaaaaa', sourceKind: 'YOUTUBE', showArchive: 0 });
    createFeed({ name: 'Failed', url: 'https://www.youtube.com/channel/UCbbbbbbbbbbbbbbbbbbbbbb', sourceKind: 'YOUTUBE', showRecent: 0 });
    await seedVideos('UC_x5XG1OV2P6uZZ5FSM9Ttw', 1240);
    getDb().exec(`INSERT INTO "YouTubeChannel" ("channelId", "filledAt") VALUES ('UC_x5XG1OV2P6uZZ5FSM9Ttw', 1);
      INSERT INTO "YouTubeChannel" ("channelId", "fillError") VALUES ('UCbbbbbbbbbbbbbbbbbbbbbb', 'YOUTUBE_API_KEY is not set');`);
    const { body } = await html('/manage');
    expect(body).toContain('Recent + archive (1,240 videos) · All dates · no Shorts');
    expect(body).toContain('Recent only · no Shorts');
    expect(body).toContain('Archive only (fill failed) · All dates · no Shorts');
    const row = body.match(/<div[^>]*data-testid="feed-row"[^>]*data-name="Recent"[^>]*>/)![0];
    expect(row).toContain('data-recent="1"');
    expect(row).toContain('data-archive="0"');
  });

  it('shows a YouTube video\'s upload date beside the card time', async () => {
    const { getDb } = await import('../src/db');
    const feed = createFeed({ url: 'https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw', sourceKind: 'YOUTUBE' });
    seedItems(feed.id, 3);
    const set = getDb().prepare('UPDATE "FeedItem" SET "uploadedAt" = ? WHERE "guid" = ?');
    set.run(Date.parse('2014-03-04T15:00:00Z'), `item-${feed.id}-0`);
    set.run(Date.parse('2014-09-04T15:00:00Z'), `item-${feed.id}-1`);
    const { body } = await html('/?sort=new');
    expect(body).toContain(' · uploaded 4 Mar 2014');
    expect(body).toContain(' · uploaded 4 Sep 2014');
    expect(body.match(/· uploaded/g)).toHaveLength(2);
  });

  it('has a hidden, disabled YouTube fieldset in both feed modals', async () => {
    const { body } = await html('/manage');
    const fieldsets = [...body.matchAll(/<fieldset[^>]*data-testid="youtube-fields"[^>]*>/g)].map((m) => m[0]);
    expect(fieldsets).toHaveLength(2);
    for (const fs of fieldsets) {
      expect(fs).toContain('hidden');
      expect(fs).toContain('disabled');
    }
    expect(body).toContain('aria-label="Edit feed"');
    expect(body.match(/data-testid="recent-checkbox"/g)).toHaveLength(2);
    expect(body.match(/data-testid="archive-checkbox"/g)).toHaveLength(2);
    expect(body).not.toContain('Edit topics');
  });

  it('shows the manage empty state', async () => {
    const { body } = await html('/manage');
    expect(body).toContain('No feeds yet. Add your first one above.');
  });
});

describe('summaries', () => {
  const long = Array.from({ length: 120 }, (_, i) => `w${i}`).join(' ') + '\n\nLast &amp; paragraph.';
  const seedSummaries = async () => {
    const feed = createFeed();
    seedItems(feed.id, 2);
    const { getDb } = await import('../src/db');
    const ids = getDb().prepare('SELECT "id" FROM "FeedItem" WHERE "feedId" = ? ORDER BY "publishedAt" DESC').all(feed.id) as { id: string }[];
    getDb().prepare('UPDATE "FeedItem" SET "summary" = ? WHERE "id" = ?').run(long, ids[0].id);
    getDb().prepare('UPDATE "FeedItem" SET "summary" = ? WHERE "id" = ?').run('Short one.', ids[1].id);
    return ids.map((r) => r.id);
  };

  it('starts short and long YouTube descriptions collapsed, with no toggle for empty descriptions', async () => {
    const feed = createFeed({ url: 'https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw', sourceKind: 'YOUTUBE' });
    seedItems(feed.id, 4);
    const update = getDb().prepare('UPDATE FeedItem SET link = ?, summary = ? WHERE guid = ?');
    [long, 'Short one.', '  ', null].forEach((summary, i) => {
      update.run(`https://www.youtube.com/watch?v=e2eVideo00${i}`, summary, `item-${feed.id}-${i}`);
    });
    const { body } = await html('/?sort=new');
    expect(body.match(/data-act="yt"/g)).toHaveLength(4);
    expect(body.match(/data-act="landscape"/g)).toHaveLength(4);
    expect(body).not.toContain('Short one.');
    expect(body).not.toContain('w0 w1');
    const buttons = [...body.matchAll(/data-act="more" data-id="([^"]+)" aria-expanded="false"[^>]*>Show description</g)];
    expect(buttons).toHaveLength(2);
    expect((await html(`/_f/summary/${buttons[0][1]}`)).body).toContain('w119');
    expect((await html(`/_f/summary/${buttons[1][1]}`)).body).toBe('Short one.');
  });

  it('cards carry a 60-word excerpt, and a cut one gets a More button with the item id', async () => {
    const [longId] = await seedSummaries();
    const { body } = await html('/?sort=new');
    expect(body).toContain('<p class="sum">w0 w1');
    expect(body).toContain('w59…</p>');
    expect(body).not.toContain('w60');
    expect(body).toContain(`<button data-act="more" data-id="${longId}" aria-expanded="false" class="more">More</button>`);
    expect(body).toContain('<p class="sum">Short one.</p>');
    expect(body.match(/data-act="more"/g)).toHaveLength(1);
  });

  it('GET /_f/summary/:id returns the whole summary as plain text, entities decoded', async () => {
    const [longId] = await seedSummaries();
    const res = await request(`/_f/summary/${longId}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/plain');
    const text = await res.text();
    expect(text.split(/\s+/)).toHaveLength(123);
    expect(text.endsWith('\n\nLast & paragraph.')).toBe(true);
    expect((await request('/_f/summary/nope')).status).toBe(404);
  });
});

describe('GET /_f/items', () => {
  it('carries a tied cursor through New fragments and clears it at the end', async () => {
    const feed = createFeed({ topic: 'NEWS' });
    seedItems(feed.id, 101);
    getDb().exec('UPDATE FeedItem SET publishedAt = 123456789');
    let path = `/?sort=new&topic=NEWS&feedId=${feed.id}`;
    for (const count of [50, 50, 1]) {
      const { body } = await html(path);
      expect(body.match(/data-testid="feed-card"/g)).toHaveLength(count);
      const q = body.match(/data-q="([^"]+)"/)![1].replaceAll('&amp;', '&');
      expect(q).toContain(`topic=NEWS&feedId=${feed.id}`);
      expect(new URLSearchParams(q).getAll('cursorId')).toHaveLength(count === 1 ? 0 : 1);
      path = `/_f/items?${q}&cursor=${body.match(/data-cursor="([^"]+)"/)?.[1]}`;
    }
  });

  it('returns the next page of cards with a sentinel cursor for sort=new', async () => {
    const feed = createFeed();
    seedItems(feed.id, 75);
    // A legacy `type` param (from stale cached HTML) is ignored.
    const { res, body } = await html('/_f/items?type=FORUM&sort=new');
    expect(res.status).toBe(200);
    expect(body).not.toContain('<html');
    expect(body.match(/data-testid="feed-card"/g)).toHaveLength(50);
    const cursor = body.match(/data-testid="sentinel"[^>]*data-cursor="([^"]+)"/)?.[1];
    expect(cursor).toBeTruthy();

    const next = await html(`/_f/items?sort=new&cursor=${encodeURIComponent(cursor!)}`);
    expect(next.body.match(/data-testid="feed-card"/g)).toHaveLength(25);
    expect(next.body).not.toMatch(/data-testid="sentinel"[^>]*data-cursor=/);
  });

  it('filters by feedId on /_f/items', async () => {
    const a = createFeed({ url: 'https://a.example/rss', topic: 'NEWS' });
    const b = createFeed({ url: 'https://b.example/rss', topic: 'NEWS' });
    seedItems(a.id, 4);
    seedItems(b.id, 6);
    const { res, body } = await html(`/_f/items?topic=NEWS&feedId=${a.id}&sort=new`);
    expect(res.status).toBe(200);
    expect(body.match(/data-testid="feed-card"/g)).toHaveLength(4);
  });

  it('returns 400 for an invalid sort', async () => {
    const res = await request('/_f/items?sort=oldest');
    expect(res.status).toBe(400);
  });
});

describe('link safety', () => {
  it('never renders a javascript: URL as a clickable href', async () => {
    const { getDb } = await import('../src/db');
    const { resetDb, createFeed } = await import('./helpers');
    await resetDb();
    const feed = await createFeed();
    getDb()
      .prepare(
        `INSERT INTO "FeedItem" ("id","feedId","guid","title","link","publishedAt","sourceRank","fetchedAt")
         VALUES ('x1', ?, 'g-js', 'Evil', 'javascript:alert(1)', ?, 0, ?)`,
      )
      .run(feed.id, Date.now(), Date.now());
    const { createApp } = await import('../src/app');
    const html = await (await createApp().request('/')).text();
    expect(html).toContain('Evil');
    expect(html).not.toMatch(/\shref="javascript:/);
    expect(html).toContain('data-href="javascript:alert(1)"');
  });
});
