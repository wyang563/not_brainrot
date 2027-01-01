// Dev-only end-to-end pass over every UI flow, against a throwaway copy of a DB.
// Usage: node scripts/e2e.mjs <source.db>
import { chromium, devices } from 'playwright-core';
import { execFileSync, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import assert from 'node:assert/strict';

const src = process.argv[2] ?? '/tmp/nr-dev.db';
const db = `${process.env.TMPDIR || '/tmp'}/nr-e2e-${process.pid}.db`;
// .backup (not a file copy) so rows still sitting in the source's WAL come along.
execFileSync('sqlite3', [src, `.backup ${db}`]);
// Migrate the copy first (a legacy DB still has Feed.type), so the INSERT below matches the current schema.
execFileSync('node', ['dist/server.mjs', '--migrate-only'], { env: { ...process.env, DATABASE_URL: `file:${db}` }, stdio: 'inherit' });
// A synthetic 120-item feed so New mode has a second page to scroll into.
const now = Date.now();
const rows = Array.from({ length: 120 }, (_, i) =>
  `('e2e-item-${i}','e2e-feed','g${i}','Synthetic item ${i}','https://example.com/e2e/${i}',${now - (i + 1) * 3600_000},${i},${now})`);
// The flows below use the NEWS and TECHNOLOGY topics; make sure the copy has them whatever the source DB holds.
execFileSync('sqlite3', [db, `INSERT OR IGNORE INTO Topic (slug,label) VALUES ('NEWS','News'),('TECHNOLOGY','Technology');`]);
// The copy's own subreddit feeds are dropped; one synthetic subreddit (under NEWS) is filled by the refresh below.
execFileSync('sqlite3', [db, `PRAGMA foreign_keys = ON; DELETE FROM Feed WHERE sourceKind = 'REDDIT';
DELETE FROM RelatedSubreddit; DELETE FROM SubredditCandidate; DELETE FROM DiscoverySettings;
INSERT INTO Feed (id,name,url,sourceKind,isActive,fetchErrorCount,createdAt,updatedAt) VALUES ('e2e-feed','Synthetic','https://example.invalid/feed.xml','RSS',1,0,${now},${now});
INSERT INTO FeedTopic VALUES ('e2e-feed','TECHNOLOGY');
INSERT INTO Feed (id,name,url,sourceKind,isActive,fetchErrorCount,createdAt,updatedAt) VALUES ('e2e-reddit','r/listentothis','https://www.reddit.com/r/listentothis/','REDDIT',1,0,${now},${now});
INSERT INTO FeedTopic VALUES ('e2e-reddit','NEWS');
INSERT INTO Feed (id,name,url,sourceKind,isActive,fetchErrorCount,createdAt,updatedAt,publishedAfter,publishedBefore,includeShorts,showRecent,showArchive) VALUES ('e2e-youtube','E2E channel','https://www.youtube.com/channel/UCe2eeeeeeeeeeeeeeeeeeee','YOUTUBE',0,0,${now},${now},${Date.UTC(2015, 0, 1)},${Date.UTC(2018, 0, 1)},1,0,1);
INSERT INTO FeedTopic VALUES ('e2e-youtube','NEWS');
INSERT INTO FeedItem (id,feedId,guid,title,link,publishedAt,sourceRank,fetchedAt) VALUES ${rows.join(',')};`]);
// An item a minute in the future, so it is first under New whatever the DB holds, with a summary past the card's excerpt.
const LONG = Array.from({ length: 1500 }, (_, i) => `word${i}`).join(' '); // far more than 3 cards' worth
execFileSync('sqlite3', [db, `INSERT INTO FeedItem (id,feedId,guid,title,link,summary,publishedAt,sourceRank,fetchedAt) VALUES ('e2e-long','e2e-feed','glong','Synthetic long summary','https://example.com/e2e/long','${LONG}',${now + 60_000},0,${now});`]);
const server = spawn('node', ['dist/server.mjs'], { env: { ...process.env, DATABASE_URL: `file:${db}`, PORT: '3300' }, stdio: 'inherit' });
await new Promise((r) => setTimeout(r, 500));
const base = 'http://localhost:3300';

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const ctx = await browser.newContext({ ...devices['iPhone 14 Pro'], permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const ok = (name) => console.log('  ✓', name);
const count = (sel) => page.$$eval(sel, (e) => e.length);

try {
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  assert.equal(await page.getAttribute('[data-testid=type-pill-FEED]', 'aria-current'), 'true');
  ok('default view is Feed / All');

  // Delay the first module load across a navigation. The detached LED page must never open a socket.
  const board = await browser.newPage({ ...devices['iPhone 14 Pro'], serviceWorkers: 'block' });
  board.on('pageerror', (e) => errors.push(String(e)));
  const sockets = [];
  board.on('websocket', (ws) => sockets.push(ws));
  const ledJs = /\/led\.[a-f0-9]+\.js$/;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await board.route(ledJs, async (route) => { await gate; await route.continue(); });
  const idleRequests = [];
  board.on('request', (req) => idleRequests.push(new URL(req.url()).pathname));
  const warmed = board.waitForResponse(base + '/saved');
  await board.goto(base + '/');
  await warmed;
  assert.equal(idleRequests.some((path) => path === '/led' || ledJs.test(path)), false);
  const loading = board.waitForRequest(ledJs);
  await board.click('[data-testid=type-pill-LED]');
  await loading;
  await board.click('[data-testid=type-pill-FEED]');
  await board.waitForSelector('[data-view=feed]');
  const loaded = board.waitForResponse(ledJs);
  release();
  await (await loaded).finished();
  await board.click('[data-testid=type-pill-LED]');
  await board.getByText('Live preview connected').waitFor();
  assert.equal(sockets.length, 1);
  const closed = sockets[0].waitForEvent('close');
  await board.click('[data-testid=type-pill-FEED]');
  await closed;
  await board.goto(base + '/led');
  await board.getByText('Live preview connected').waitFor();
  await board.close();
  ok('LED controls load on demand, ignore a stale import and close the preview on exit');

  // Save the first card -> leaves the feed, shows up in Saved. The long-summary card is kept for the More test
  // below (being newest, it can rank first in Hot).
  const CARD = '[data-testid=feed-card]:not(:has-text("Synthetic long summary"))';
  const firstTitle = await page.textContent(`${CARD} h3`);
  await page.click(`${CARD} [data-testid=save-feed-item-btn]`);
  await page.waitForFunction((t) => ![...document.querySelectorAll('[data-testid=feed-card] h3')].some((h) => h.textContent === t), firstTitle);
  ok('save removes the card');
  await page.click('[data-testid=type-pill-SAVED]');
  await page.waitForSelector('[data-testid=saved-link-card]');
  assert.equal((await page.textContent('[data-testid=saved-link-card] h3')).trim(), firstTitle.trim());
  ok('saved card appears on /saved');

  // Manual save via modal.
  await page.click('[data-testid=add-saved-link-btn]');
  await page.fill('[data-testid=add-saved-link-modal] input[name=url]', 'https://example.com/hand-saved');
  await page.fill('[data-testid=add-saved-link-modal] input[name=title]', 'Hand saved link');
  await page.fill('[data-testid=add-saved-link-modal] textarea', 'a note');
  await page.click('[data-testid=add-saved-link-modal] button[type=submit]');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=saved-link-card] h3')].some((h) => h.textContent === 'Hand saved link'));
  assert.equal(await page.isHidden('[data-testid=add-saved-link-modal]'), true);
  ok('save-a-link modal creates a link and closes');

  // Title lookup is automatic, updates when a URL changes, and never overwrites a manual edit.
  await page.route('**/api/saved-links/title', async (route) => {
    const { url } = route.request().postDataJSON();
    if (url.endsWith('/slow')) await new Promise((resolve) => setTimeout(resolve, 600));
    const title = url.endsWith('/missing') ? null : `Title for ${new URL(url).pathname}`;
    await route.fulfill({ json: { data: { title } } });
  });
  await page.click('[data-testid=add-saved-link-btn]');
  const linkModal = page.locator('[data-testid=add-saved-link-modal]');
  const linkUrl = linkModal.locator('input[name=url]');
  const linkTitle = linkModal.locator('input[name=title]');
  await linkUrl.fill('https://example.com/first');
  await page.waitForFunction(() => document.querySelector('[data-modal="add-saved-link"] input[name=title]').value === 'Title for /first');
  await linkUrl.fill('https://example.com/second');
  await page.waitForFunction(() => document.querySelector('[data-modal="add-saved-link"] input[name=title]').value === 'Title for /second');
  const slowLookup = page.waitForResponse((res) => res.url().endsWith('/api/saved-links/title') && res.request().postDataJSON().url.endsWith('/slow'));
  await linkUrl.fill('https://example.com/slow');
  await linkModal.getByText('Looking up title…').waitFor();
  await linkTitle.fill('My own title');
  await slowLookup;
  assert.equal(await linkTitle.inputValue(), 'My own title');
  await linkTitle.fill('');
  await linkUrl.fill('https://example.com/missing');
  await linkModal.getByText('Title unavailable. Enter it manually.').waitFor();
  await linkTitle.fill('Manual fallback');
  await linkModal.locator('button[type=submit]').click();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=saved-link-card] h3')].some((h) => h.textContent === 'Manual fallback'));
  await page.unroute('**/api/saved-links/title');
  ok('save-a-link autofills title and preserves manual edits');

  // Overlay click closes the modal.
  await page.click('[data-testid=add-saved-link-btn]');
  await page.mouse.click(10, 10);
  assert.equal(await page.isHidden('[data-testid=add-saved-link-modal]'), true);
  ok('overlay click closes modal');

  // Delete a saved link.
  const before = await count('[data-testid=saved-link-card]');
  await page.click('[data-testid=saved-link-card] [data-testid=saved-link-delete]');
  await page.waitForFunction((n) => document.querySelectorAll('[data-testid=saved-link-card]').length === n - 1, before);
  ok('delete saved link');

  // Hide on the feed.
  await page.click('[data-testid=type-pill-FEED]');
  await page.waitForSelector('[data-testid=feed-card]');
  const hideHref = await page.getAttribute(`${CARD} a`, 'href');
  await page.click(`${CARD} [data-testid=hide-feed-item-btn]`);
  await page.waitForFunction((h) => ![...document.querySelectorAll('[data-testid=feed-card] a.cl')].some((a) => a.getAttribute('href') === h), hideHref);
  await page.reload({ waitUntil: 'networkidle' });
  assert.equal(await page.$(`[data-testid=feed-card] a.cl[href="${hideHref}"]`), null);
  ok('hide persists across reload');

  // Sort persists across pill changes, resets after leaving "/".
  await page.click('[data-testid=sort-new]');
  await page.waitForFunction(() => document.querySelector('[data-testid=sort-new]')?.getAttribute('aria-selected') === 'true');
  await page.click('[data-testid=topic-pill-TECHNOLOGY]');
  await page.waitForURL(/topic=TECHNOLOGY/);
  await page.waitForFunction(() => document.querySelector('[data-testid=sort-new]')?.getAttribute('aria-selected') === 'true');
  assert.ok(!page.url().includes('sort='));
  ok('sort kept across pills and not in URL');

  // Shuffle takes over from Hot/New and deals a fresh order on each tap; tapping Hot leaves it.
  await page.click('[data-testid=shuffle-button]');
  await page.waitForFunction(() => document.querySelector('[data-testid=shuffle-button]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('[data-current-sort=random]'));
  assert.equal(await page.$('[role=tab][aria-selected=true]'), null);
  await page.click('[data-testid=sort-recommended]');
  await page.waitForFunction(() => document.querySelector('[data-current-sort=recommended]') && document.querySelector('[data-testid=shuffle-button]')?.getAttribute('aria-pressed') === 'false');
  await page.click('[data-testid=sort-new]');
  await page.waitForFunction(() => document.querySelector('[data-current-sort=new]'));
  ok('shuffle toggles random order and Hot/New leave it');

  // Infinite scroll in New mode (if enough items).
  await page.click('[data-testid=topic-pill-ALL]');
  await page.waitForURL((u) => !u.search.includes('topic'));
  const hasCursor = await page.$('[data-testid=sentinel][data-cursor]');
  if (hasCursor) {
    const n = await count('[data-testid=feed-card]');
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForFunction((n) => document.querySelectorAll('[data-testid=feed-card]').length > n, n);
    ok('infinite scroll loads the next page');
  } else throw new Error('expected a second page in New mode');

  // A cut summary: More shows the whole text in the card, Less puts the excerpt back.
  // The expanded card stays capped inside the viewport frame; the rest of the text scrolls inside it.
  await page.evaluate(() => window.scrollTo(0, 0));
  const longCard = page.locator('[data-testid=feed-card]', { hasText: 'Synthetic long summary' });
  assert.match(await longCard.locator('.sum').textContent(), /word59…$/);
  await longCard.scrollIntoViewIfNeeded(); // off screen, content-visibility reports a placeholder height
  const collapsed = (await longCard.boundingBox()).height;
  await longCard.locator('[data-act=more]').click();
  await page.waitForFunction(() => document.querySelector('[data-act=more]')?.getAttribute('aria-expanded') === 'true');
  const panel = longCard.locator('.sum-full');
  assert.match(await panel.textContent(), /word1499$/);
  assert.equal(await longCard.locator('.sum').isHidden(), true);
  const expanded = (await longCard.boundingBox()).height;
  const maxFrame = await page.evaluate(() => {
    const navH = document.querySelector('[data-testid=nav-bar]')?.getBoundingClientRect().height ?? 0;
    return window.innerHeight - navH;
  });
  assert.ok(expanded <= maxFrame + 2 && expanded > collapsed, `collapsed ${collapsed}px, expanded ${expanded}px, frame ${maxFrame}px`);
  assert.ok(await panel.evaluate((el) => el.scrollHeight > el.clientHeight), 'panel scrolls');
  await longCard.locator('[data-act=more]').click();
  assert.equal(await panel.isHidden(), true);
  assert.match(await longCard.locator('.sum').textContent(), /word59…$/);
  assert.equal(await longCard.locator('[data-act=more]').textContent(), 'More');
  ok('More expands a cut summary into a scrolling panel inside the viewport frame, Less collapses it');

  await page.click('[data-testid=nav-manage-link]');
  await page.waitForSelector('[data-manage-section=topics] > summary');
  assert.equal(await count('[data-manage-section]'), 3);
  assert.equal(await count('[data-manage-section][open]'), 0);
  await page.click('[data-manage-section=topics] > summary');
  assert.equal(await page.$('[data-testid=type-filter-row]'), null);
  ok('manage page hides filter rows');

  // Topic add (slug derivation), duplicate error, delete with confirm.
  await page.fill('[data-testid=topic-input]', 'Board Games!');
  await page.click('[data-testid=add-topic-btn]');
  await page.waitForSelector('[data-testid=delete-topic-BOARD_GAMES]');
  ok('add topic derives slug BOARD_GAMES');
  await page.fill('[data-testid=topic-input]', 'board games');
  await page.click('[data-testid=add-topic-btn]');
  await page.waitForFunction(() => document.querySelector('[data-testid=topics-manager] .form-error')?.textContent?.includes('already exists'));
  ok('duplicate topic shows error');
  await page.fill('[data-testid=topic-input]', '!!!');
  await page.click('[data-testid=add-topic-btn]');
  await page.waitForFunction(() => document.querySelector('[data-testid=topics-manager] .form-error')?.textContent === 'Label must contain letters or digits');
  ok('empty slug error');
  page.once('dialog', (d) => d.accept());
  await page.click('[data-testid=delete-topic-BOARD_GAMES]');
  await page.waitForSelector('[data-testid=delete-topic-BOARD_GAMES]', { state: 'detached' });
  ok('delete topic after confirm');

  // Topic reorder: ‹/› moves the chip at once, and the nav pills follow once it is saved.
  const chipOrder = () => page.$$eval('[data-testid=topic-chip]', (els) => els.map((e) => e.dataset.slug));
  const pillOrder = () =>
    page.$$eval('[data-testid^="topic-pill-"]', (els) => els.map((e) => e.dataset.testid.slice('topic-pill-'.length)));
  const moveTopic = async (dir) => {
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/topics/order') && r.ok());
    await page.click(`[data-testid=move-topic-${dir}-TECHNOLOGY]`);
    await saved;
  };
  const startOrder = await chipOrder();
  const from = startOrder.indexOf('TECHNOLOGY');
  const [dir, back] = from > 0 ? ['left', 'right'] : ['right', 'left'];
  await moveTopic(dir);
  const after = await chipOrder();
  assert.equal(after.indexOf('TECHNOLOGY'), from + (dir === 'left' ? -1 : 1));
  ok(`move topic ${dir} moves the chip at once`);
  await page.click('header a[href="/"]');
  await page.waitForSelector('[data-testid=topic-filter-row]');
  assert.deepEqual(await pillOrder(), ['ALL', ...after]);
  ok('nav pills follow the new topic order');
  await page.click('[data-testid=nav-manage-link]');
  await page.waitForSelector('[data-testid=topics-manager]');
  await moveTopic(back);
  assert.deepEqual(await chipOrder(), startOrder);
  ok(`move topic ${back} restores the order`);

  await page.click('[data-manage-section=feeds] > summary');
  assert.equal(await count('[data-manage-section][open]'), 2);
  await page.click('[data-manage-section=topics] > summary');
  assert.equal(await count('[data-manage-section][open]'), 1);
  ok('Manage starts collapsed and keeps sections open independently across edits and navigation');

  // Add a local feed via modal (submit disabled until a topic is checked).
  await page.click('[data-testid=add-feed-btn]');
  assert.equal(await page.isDisabled('[data-testid=add-feed-modal] button[type=submit]'), true);
  await page.fill('[data-testid=add-feed-modal] input[name=name]', 'Hacker News Best');
  await page.fill('[data-testid=add-feed-modal] input[name=url]', 'https://hnrss.org/best');
  await page.check('[data-testid=add-feed-modal] [data-testid=topic-checkbox-TECHNOLOGY]');
  await page.click('[data-testid=add-feed-modal] button[type=submit]');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=feed-row]')].some((r) => r.dataset.name === 'Hacker News Best'), null, { timeout: 15000 });
  ok('add feed via modal (with initial fetch)');

  const row = '[data-testid=feed-row][data-name="Hacker News Best"]';
  await page.click(`${row} [data-testid=feed-edit-btn]`);
  assert.equal(await page.isChecked('[data-testid=edit-feed-modal] [data-testid=topic-checkbox-TECHNOLOGY]'), true);
  await page.check('[data-testid=edit-feed-modal] [data-testid=topic-checkbox-NEWS]');
  await page.click('[data-testid=edit-feed-modal] button[type=submit]');
  await page.waitForFunction((r) => document.querySelector(r)?.dataset.topics === 'NEWS,TECHNOLOGY', row);
  ok('edit topics');

  // YouTube fields: shown in Add only for a youtube.com URL, and in Edit only for a YOUTUBE feed (pre-filled).
  // The seeded YouTube feed is paused, so no refresh here calls the Data API.
  const addFields = '[data-testid=add-feed-modal] [data-testid=youtube-fields]';
  await page.click('[data-testid=add-feed-btn]');
  assert.equal(await page.isVisible(addFields), false);
  await page.fill('[data-testid=add-feed-modal] input[name=url]', 'https://www.youtube.com/@GoogleDevelopers');
  assert.equal(await page.isVisible(addFields), true);
  await page.uncheck('[data-testid=add-feed-modal] [data-testid=recent-checkbox]');
  await page.uncheck('[data-testid=add-feed-modal] [data-testid=archive-checkbox]');
  await page.fill('[data-testid=add-feed-modal] input[name=name]', 'Both off');
  await page.check('[data-testid=add-feed-modal] [data-testid=topic-checkbox-NEWS]');
  await page.click('[data-testid=add-feed-modal] button[type=submit]');
  await page.waitForFunction(() => document.querySelector('[data-testid=add-feed-modal] .form-error')?.textContent === 'Turn on Recent or Archive');
  await page.check('[data-testid=add-feed-modal] [data-testid=recent-checkbox]');
  await page.check('[data-testid=add-feed-modal] [data-testid=archive-checkbox]');
  for (const query of ['playlist_id=PL123', 'user=GoogleDevelopers']) {
    await page.fill('[data-testid=add-feed-modal] input[name=url]', `https://www.youtube.com/feeds/videos.xml?${query}`);
    assert.equal(await page.isVisible(addFields), false);
    assert.equal(await page.locator(addFields).evaluate((el) => el.disabled), true);
  }
  await page.fill('[data-testid=add-feed-modal] input[name=url]', 'https://hnrss.org/best');
  assert.equal(await page.isVisible(addFields), false);
  await page.click('[data-testid=add-feed-modal] [data-close]');
  ok('add modal shows the YouTube fields only for a YouTube URL, and needs Recent or Archive');

  const editFields = '[data-testid=edit-feed-modal] [data-testid=youtube-fields]';
  await page.click('[data-testid=feed-row][data-name="E2E channel"] [data-testid=feed-edit-btn]');
  assert.equal(await page.isVisible(editFields), true);
  assert.equal(await page.inputValue('[data-testid=edit-feed-modal] input[name=url]'), 'https://www.youtube.com/channel/UCe2eeeeeeeeeeeeeeeeeeee');
  assert.equal(await page.inputValue('[data-testid=edit-feed-modal] input[name=startDate]'), '2015-01-01');
  assert.equal(await page.inputValue('[data-testid=edit-feed-modal] input[name=endDate]'), '2017-12-31');
  assert.equal(await page.isChecked('[data-testid=edit-feed-modal] [data-testid=include-shorts-checkbox]'), true);
  assert.equal(await page.isChecked('[data-testid=edit-feed-modal] [data-testid=recent-checkbox]'), false);
  assert.equal(await page.isChecked('[data-testid=edit-feed-modal] [data-testid=archive-checkbox]'), true);
  await page.click('[data-testid=edit-feed-modal] [data-close]');
  await page.click(`${row} [data-testid=feed-edit-btn]`);
  assert.equal(await page.isVisible(editFields), false);
  await page.click('[data-testid=edit-feed-modal] [data-close]');
  ok('edit modal pre-fills the YouTube fields for a YouTube feed only');

  await page.click(`${row} [data-testid=feed-pause-btn]`);
  await page.waitForFunction((r) => document.querySelector(r + ' [data-testid=feed-pause-btn]')?.textContent?.trim() === 'Resume', row);
  ok('pause feed');
  await page.click(`${row} [data-testid=feed-pause-btn]`);
  await page.waitForFunction((r) => document.querySelector(r + ' [data-testid=feed-pause-btn]')?.textContent?.trim() === 'Pause', row);
  ok('resume feed');
  await page.click(`${row} [data-testid=feed-delete-btn]`);
  await page.waitForSelector(row, { state: 'detached' });
  ok('delete feed');

  // Refresh feeds status text.
  // Manage has no type pills. Navigate directly rather than waiting for a missing button.
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await page.click('[data-testid=refresh-button]');
  await page.waitForFunction(() => /^Refreshed \d+/.test(document.querySelector('[data-testid=refresh-status]')?.textContent ?? ''), null, { timeout: 60000 });
  ok('refresh status: ' + (await page.textContent('[data-testid=refresh-status]')));

  // Back button restores the previous view.
  await page.click('[data-testid=topic-pill-TECHNOLOGY]');
  await page.waitForURL(/topic=TECHNOLOGY/);
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('[data-testid=topic-pill-ALL]')?.getAttribute('aria-current') === 'true');
  ok('back button');

  // Back gesture with a modal open must not leave the page scroll-locked.
  await page.click('[data-testid=type-pill-SAVED]');
  await page.waitForURL(/saved/);
  await page.click('[data-testid=add-saved-link-btn]');
  await page.goBack();
  await page.waitForFunction(() => !location.pathname.startsWith('/saved'));
  assert.equal(await page.evaluate(() => document.documentElement.style.overflow), '');
  assert.equal(await page.evaluate(() => document.getElementById('bar').className === 'on'), false);
  ok('back with modal open releases scroll lock; no stuck progress bar');

  // Reddit posts (refreshed from Redlib above) are cards under their topic. The title opens the post in the sheet;
  // Close and Escape shut it, leaving the feed where it was; the subreddit name opens the live subreddit.
  await page.goto(base + '/?topic=NEWS', { waitUntil: 'load' });
  if (process.env.REDLIB_URL) {
    const card = page.locator('[data-testid=feed-card]', { has: page.locator('button.sub', { hasText: 'r/listentothis' }) }).first();
    await card.scrollIntoViewIfNeeded();
    // Where the card sits on screen (scrollY alone moves when images above it finish loading).
    const top = async () => Math.round((await card.boundingBox()).y);
    const before = await top();
    await card.locator('a.cl').click();
    const frame = page.frameLocator('[data-testid=redlib-viewer] iframe');
    await frame.locator('.post').first().waitFor({ timeout: 30_000 });
    await frame.locator('#redlib').click(); // a navigation inside the frame must not trap Close
    await frame.locator('.post').first().waitFor({ timeout: 30_000 });
    await page.click('[data-act=close-viewer]');
    await page.waitForSelector('[data-testid=redlib-viewer]', { state: 'hidden' });
    assert.equal(await count('[data-testid=redlib-viewer] iframe'), 0);
    assert.ok(Math.abs((await top()) - before) <= 2, `card moved from ${before}px to ${await top()}px`);
    assert.equal(await page.evaluate(() => document.documentElement.style.overflow), '');
    await card.locator('button.sub').click();
    assert.equal(await page.getAttribute('[data-testid=redlib-viewer] iframe', 'src'), '/r/listentothis');
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid=redlib-viewer]', { state: 'hidden' });
    ok('Reddit cards: the post and the subreddit open in the sheet; Close/Escape return to the same spot');
  } else {
    assert.equal(await count('[data-sheet]'), 0);
    ok('Reddit cards: no sheet without REDLIB_URL');
  }

  // Only seed trials after refresh, so this check needs neither live Redlib nor a populated sidebar graph.
  execFileSync('sqlite3', [db, `INSERT INTO Feed (id,name,url,sourceKind,discovery,createdAt,updatedAt) VALUES
    ('test-reddit','r/photos','https://www.reddit.com/r/photos/','REDDIT',0,${now},${now}),
    ('test-trial','r/film','https://www.reddit.com/r/film/','REDDIT',1,${now},${now});
    INSERT INTO FeedTopic VALUES ('test-reddit','NEWS'),('test-trial','NEWS');
    INSERT INTO SubredditCandidate VALUES ('film','TRIAL',${now});
    INSERT INTO FeedItem (id,feedId,guid,title,link,publishedAt,fetchedAt) VALUES
    ('reddit-a','test-reddit','ra','Followed 1','https://reddit.com/r/photos/comments/r0001/',${now},${now}),
    ('reddit-b','test-reddit','rb','Followed 2','https://reddit.com/r/photos/comments/r0002/',${now},${now}),
    ('reddit-c','test-reddit','rc','Followed 3','https://reddit.com/r/photos/comments/r0003/',${now},${now}),
    ('trial-a','test-trial','aa','First','https://reddit.com/r/film/comments/abc11/',${now},${now}),
    ('trial-b','test-trial','bb','Second','https://reddit.com/r/film/comments/abc12/',${now},${now});`]);
  let refreshed = false;
  page.on('request', (req) => { if (req.url().endsWith('/api/feed-items/refresh')) refreshed = true; });
  await page.goto(base + '/manage');
  await page.click('[data-manage-section=reddit] > summary');
  await page.click('a[href="/manage/settings"]');
  const toggle = page.locator('input[name=enabled]');
  await toggle.check();
  await page.click('button[data-value="75"]');
  await page.click('button[data-step="1"]');
  await page.click('form[data-form=discovery] button[type=submit]');
  await page.getByText('Saved', { exact: true }).waitFor();
  await page.click('[data-view=settings] a[href="/manage"]');
  await page.waitForSelector('[data-manage-section=reddit][open]');
  assert.equal(await count('[data-manage-section][open]'), 1);
  await page.click('a[href="/manage/settings"]');
  await page.waitForSelector('[data-view=settings]');
  await page.reload();
  assert.equal(await page.inputValue('[name=share]'), '75');
  assert.equal(await page.inputValue('[name=breadth]'), '11');
  await page.click('a[href="/"]');
  await page.waitForSelector('article[data-trial]');
  assert.equal(await count('[data-testid=discover-pill]'), 0);
  assert.equal(await count('article[data-trial]'), 2);
  await page.click('[data-testid=sort-new]');
  await page.waitForSelector('[data-current-sort=new]');
  assert.equal(await count('article[data-trial]'), 0);
  await page.click('[data-testid=sort-recommended]');
  await page.waitForSelector('article[data-trial]');
  await page.route('**/api/discovery/actions', (route) => route.fulfill({ status: 409, json: { error: { message: 'Retry' } } }), { times: 1 });
  await page.click('article[data-trial] [data-act=dismiss]');
  await page.getByText('Retry', { exact: true }).waitFor();
  assert.equal(await count('article[data-trial]'), 2);
  await page.click('article[data-trial] [data-act=dismiss]');
  await page.waitForFunction(() => document.querySelectorAll('article[data-trial]').length === 0);
  await page.click('[data-testid=nav-manage-link]');
  await page.waitForSelector('[data-view=manage]');
  assert.equal(await count('[data-trial]'), 0);
  assert.equal(refreshed, false);
  ok('settings persist without refresh, Hot mixes trials while New excludes them, failed dismiss restores all trial cards');

  // YouTube autoplay, on a topic of its own seeded only now, so the Save/Hide flows above never took these cards:
  // three videos (newest under New), then plain items to scroll past. YouTube itself is blocked and its IFrame API
  // is a fake that records what the page asks of the player (real playback is checked by hand on a phone).
  const vids = ['e2eVideo001', 'e2eVideo002', 'e2eVideo003'];
  const videoRows = vids.map((v, i) => `('e2e-v${i}','e2e-video','gv${i}','Video ${i}','https://www.youtube.com/watch?v=${v}',${now + 300_000 - i * 1000},${i},${now})`);
  const plainRows = Array.from({ length: 10 }, (_, i) => `('e2e-p${i}','e2e-video','gp${i}','Plain ${i}','https://example.com/e2e/plain/${i}',${now - i * 1000},${10 + i},${now})`);
  execFileSync('sqlite3', [db, `INSERT INTO Topic (slug,label,position) VALUES ('E2E_VIDEO','E2E video',99);
INSERT INTO Feed (id,name,url,sourceKind,isActive,fetchErrorCount,createdAt,updatedAt) VALUES ('e2e-video','Videos','https://example.invalid/videos.xml','RSS',1,0,${now},${now});
INSERT INTO FeedTopic VALUES ('e2e-video','E2E_VIDEO');
INSERT INTO FeedItem (id,feedId,guid,title,link,publishedAt,sourceRank,fetchedAt) VALUES ${[...videoRows, ...plainRows].join(',')};`]);
  // The fake YT.Player: an about:blank frame in place of its element; methods only after onReady (as the real one),
  // which fires after 10 ms unless window.__ytNoReady; every call is logged in window.__yt.calls.
  const FAKE_YT = `(() => {
    const yt = (window.__yt = { calls: [], time: 0, state: 1, muted: true, videoId: null, player: null });
    const methods = {
      loadVideoById(a) { this.id = a.videoId; yt.calls.push(['load', a.videoId, a.startSeconds]); },
      playVideo() { yt.calls.push(['play']); },
      pauseVideo() { yt.calls.push(['pause']); },
      mute() { yt.muted = true; yt.calls.push(['mute']); },
      isMuted() { return yt.muted; },
      getCurrentTime() { return yt.time; },
      getVideoData() { return { video_id: yt.videoId ?? this.id }; },
      getPlayerState() { return yt.state; },
    };
    class Player {
      constructor(el, o) {
        this.o = o;
        this.id = o.videoId;
        const f = document.createElement('iframe');
        f.src = 'about:blank';
        f.width = o.width;
        f.height = o.height;
        el.replaceWith(f);
        yt.calls.push(['new', o.videoId, o.playerVars.start]);
        yt.player = this;
        setTimeout(() => { if (!window.__ytNoReady) { Object.assign(this, methods); o.events.onReady(); } }, 10);
      }
    }
    window.YT = { Player };
    window.onYouTubeIframeAPIReady?.();
  })();`;
  const contexts = [];
  /** A fresh iPhone page on the video topic, under New; `api` is 'fake' or 'abort', `delay` holds the fake back. */
  async function videoPage({ api = 'fake', noReady = false, delay = 0, noScrollend = false } = {}) {
    const c = await browser.newContext({ ...devices['iPhone 14 Pro'] });
    contexts.push(c);
    if (noReady) await c.addInitScript(() => (window.__ytNoReady = true));
    // Each programmatic scroll step fires scrollend in Chrome; a real glide (or Safari without scrollend) does not.
    if (noScrollend) await c.addInitScript(() => window.addEventListener('scrollend', (e) => e.stopImmediatePropagation(), true));
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(String(e)));
    await p.route(/youtube-nocookie\.com|i\.ytimg\.com/, (r) => r.abort());
    await p.route('https://www.youtube.com/iframe_api', async (r) => {
      if (api === 'abort') return r.abort();
      if (delay) await new Promise((res) => setTimeout(res, delay));
      return r.fulfill({ contentType: 'application/javascript', body: FAKE_YT });
    });
    await openVideos(p);
    return p;
  }
  async function openVideos(p) {
    await p.goto(base + '/?topic=E2E_VIDEO', { waitUntil: 'load' });
    await p.click('[data-testid=sort-new]');
    await p.waitForFunction(() => document.querySelector('[data-testid=feed-card] h3')?.textContent === 'Video 0');
  }
  const settle = (p, ms = 700) => p.waitForTimeout(ms);
  // Scroll so box i's centre is the centre of the area under the nav.
  const centre = (p, i) =>
    p.evaluate((i) => {
      const r = document.querySelectorAll('.yt-box')[i].getBoundingClientRect();
      const top = document.querySelector('[data-testid=nav-bar]').getBoundingClientRect().bottom;
      window.scrollBy(0, (r.top + r.bottom) / 2 - (top + innerHeight) / 2);
    }, i);
  const toBottom = (p) => p.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const tap = (p, i) => p.evaluate((i) => document.querySelectorAll('.yt-box')[i].querySelector('button').click(), i);
  const calls = (p) => p.evaluate(() => window.__yt?.calls ?? []);
  const last = async (p) => (await calls(p)).at(-1);
  const cardFrames = (p) => p.$$eval('.yt-stage .yt-fallback', (fs) => fs.map((f) => f.src));
  /** Whether the layer shows, and how far it is from box i (max of the four edges, px). */
  const layerOn = (p, i) =>
    p.evaluate((i) => {
      const l = document.querySelector('.yt-layer');
      if (!l || l.hidden || l.closest('[hidden]')) return { shown: false };
      const a = l.getBoundingClientRect();
      const b = document.querySelectorAll('.yt-box')[i].getBoundingClientRect();
      return { shown: true, off: Math.max(...['top', 'left', 'width', 'height'].map((k) => Math.abs(a[k] - b[k]))), frames: l.querySelectorAll('iframe').length };
    }, i);
  const fire = (p, event, arg) => p.evaluate(([event, arg]) => window.__yt.player.o.events[event](arg), [event, arg]);

  // Landscape keeps the iframe in its original parent, so neither player should navigate or restart.
  async function checkLandscape(p, index, selector, back) {
    const open = p.locator('[data-act=landscape]').nth(index);
    const frame = p.locator(selector);
    const before = await p.evaluate(() => scrollY);
    const player = await frame.evaluateHandle((el) => el.contentWindow);
    const previous = await calls(p);
    await open.tap();
    const stage = p.getByRole('dialog', { name: 'Landscape video' });
    await stage.waitFor();
    assert.equal(await p.locator('#app').evaluate((el) => el.inert), true);
    const bounds = await frame.boundingBox();
    assert.ok(bounds.height > bounds.width && bounds.width >= 200, JSON.stringify(bounds));
    const flip = stage.getByRole('button', { name: 'Flip landscape' });
    const flipped = await stage.evaluate((el) => el.classList.contains('flipped'));
    await flip.tap();
    assert.equal(await stage.evaluate((el) => el.classList.contains('flipped')), !flipped);
    assert.equal(await p.evaluate(() => localStorage.getItem('nr-yt-flip')), flipped ? '0' : '1');
    await settle(p, 200);
    if (back) await p.goBack();
    else await stage.getByRole('button', { name: 'Close landscape' }).tap();
    await stage.waitFor({ state: 'hidden' });
    await settle(p, 200);
    assert.equal(await frame.evaluate((el, win) => el.contentWindow === win, player), true);
    assert.deepEqual(await calls(p), previous);
    assert.equal(await p.locator('#app').evaluate((el) => el.inert), false);
    assert.ok(Math.abs((await p.evaluate(() => scrollY)) - before) < 2);
    assert.equal(await open.evaluate((el) => el === document.activeElement), true);
    await player.dispose();
  }

  let vp = await videoPage();
  await centre(vp, 0);
  await vp.waitForFunction(() => window.__yt?.calls.length, null, { timeout: 5000 });
  await settle(vp, 100);
  assert.deepEqual((await calls(vp))[0], ['new', vids[0], 0]);
  let on = await layerOn(vp, 0);
  assert.ok(on.shown && on.off <= 1 && on.frames === 1, JSON.stringify(on));
  await centre(vp, 1);
  await settle(vp);
  assert.deepEqual(await last(vp), ['load', vids[1], 0]);
  on = await layerOn(vp, 1);
  assert.ok(on.shown && on.off <= 1 && on.frames === 1, JSON.stringify(on));
  assert.deepEqual(await cardFrames(vp), []);
  await checkLandscape(vp, 1, '.yt-layer iframe', false);
  assert.ok((await layerOn(vp, 1)).off <= 1);
  ok('Landscape and Flip reuse the API player; Close restores the same card');
  await toBottom(vp);
  await settle(vp);
  assert.deepEqual(await last(vp), ['pause']);
  assert.equal((await layerOn(vp, 1)).shown, false);
  assert.ok(await vp.$$eval('.yt-box', (bs) => bs.every((b) => b.getBoundingClientRect().height >= 200)));
  ok('one layer player follows the most centered video (boxes at least 200 px tall) and pauses when none is in frame');

  await centre(vp, 0);
  await settle(vp);
  await vp.evaluate(() => (window.__yt.time = 42.7));
  await centre(vp, 1);
  await settle(vp);
  await centre(vp, 0);
  await settle(vp);
  assert.deepEqual(await last(vp), ['load', vids[0], 42]);
  await vp.evaluate(() => (window.__yt.muted = false));
  const callsBefore = (await calls(vp)).length;
  await centre(vp, 2);
  await settle(vp);
  assert.ok(!(await calls(vp)).slice(callsBefore).some((c) => c[0] === 'mute'), 'an unmuted player stays unmuted');
  await fire(vp, 'onAutoplayBlocked');
  assert.deepEqual((await calls(vp)).slice(-2), [['mute'], ['play']]);
  await vp.evaluate(() => Object.assign(window.__yt, { state: 0, time: 99 })); // video 2 ended
  await centre(vp, 1);
  await settle(vp);
  await vp.evaluate(() => (window.__yt.state = 1));
  await centre(vp, 2);
  await settle(vp);
  assert.deepEqual(await last(vp), ['load', vids[2], 0]);
  ok('a video resumes where it stopped, sound stays as the player has it, an ended video starts over');

  // Video 2 is playing in the layer. An error for another video (it arrived after a load) changes nothing; one for
  // video 2 moves it to a per-card player, which it keeps.
  await vp.evaluate((v) => (window.__yt.videoId = v), vids[0]);
  await fire(vp, 'onError', { data: 150 });
  assert.equal((await layerOn(vp, 2)).shown, true);
  await vp.evaluate(() => (window.__yt.videoId = null));
  await fire(vp, 'onError', { data: 150 });
  assert.equal((await layerOn(vp, 2)).shown, false);
  let frames = await cardFrames(vp);
  assert.ok(frames.length === 1 && frames[0].includes(`/embed/${vids[2]}?`) && frames[0].includes('mute=1'), String(frames));
  await centre(vp, 1);
  await settle(vp);
  assert.deepEqual(await cardFrames(vp), []);
  assert.deepEqual(await last(vp), ['load', vids[1], 99]);
  await centre(vp, 2);
  await settle(vp);
  frames = await cardFrames(vp);
  assert.ok(frames.length === 1 && frames[0].includes(vids[2]) && (await layerOn(vp, 2)).shown === false, String(frames));
  ok('a video that errors in the layer player plays in its own card from then on; a stale error is ignored');

  // The switch is kept per device (on Manage). With it off, a first tap plays in the card at once (the API loads meanwhile);
  // the next tap uses the layer player, and the card's player goes.
  await vp.click('[data-testid=nav-manage-link]');
  await vp.waitForSelector('[data-testid=autoplay-toggle]');
  await vp.click('[data-testid=autoplay-toggle]');
  assert.equal(await vp.getAttribute('[data-testid=autoplay-toggle]', 'aria-pressed'), 'false');
  await vp.reload({ waitUntil: 'load' });
  assert.equal(await vp.getAttribute('[data-testid=autoplay-toggle]', 'aria-pressed'), 'false');
  await openVideos(vp);
  assert.equal(await vp.locator('[data-testid=autoplay-toggle]').count(), 0);
  await centre(vp, 0);
  await settle(vp);
  assert.deepEqual(await calls(vp), []);
  assert.deepEqual(await cardFrames(vp), []);
  await tap(vp, 0);
  frames = await cardFrames(vp);
  assert.ok(frames.length === 1 && frames[0].includes(vids[0]) && !frames[0].includes('mute=1'), String(frames));
  await vp.waitForFunction(() => window.__yt);
  await tap(vp, 1);
  await settle(vp, 100);
  assert.deepEqual(await cardFrames(vp), []);
  assert.deepEqual((await calls(vp))[0], ['new', vids[1], 0]);
  assert.equal((await layerOn(vp, 1)).off <= 1, true);
  // Back on: a tap during the settle wait of a scroll wins over the pick that scroll started.
  await vp.click('[data-testid=nav-manage-link]');
  await vp.waitForSelector('[data-testid=autoplay-toggle]');
  await vp.click('[data-testid=autoplay-toggle]');
  assert.equal(await vp.getAttribute('[data-testid=autoplay-toggle]', 'aria-pressed'), 'true');
  // Chrome fires scrollend immediately for programmatic scrolling. Exercise the pending
  // settle timer instead, as on a device without scrollend support.
  await vp.addInitScript(() => window.addEventListener('scrollend', (e) => e.stopImmediatePropagation(), true));
  await openVideos(vp);
  await settle(vp);
  await centre(vp, 1);
  await settle(vp);
  // Keep video 1 closest to the centre, but bring video 2's play button on screen.
  const point = await vp.evaluate(async () => {
    const third = document.querySelectorAll('.yt-box')[2];
    const r = third.getBoundingClientRect();
    window.scrollBy(0, (r.top + r.bottom) / 2 - innerHeight + 48);
    await new Promise(requestAnimationFrame);
    const box = third.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
  await vp.touchscreen.tap(point.x, point.y);
  await settle(vp);
  assert.deepEqual(await last(vp), ['load', vids[2], 0]);
  ok('the Autoplay switch is kept per device; a tap plays at once and wins over a pending pick');

  vp = await videoPage({ api: 'abort' });
  await centre(vp, 0);
  await settle(vp);
  await vp.waitForFunction(() => document.querySelector('.yt-stage .yt-fallback'));
  frames = await cardFrames(vp);
  assert.ok(frames.length === 1 && frames[0].includes(vids[0]) && frames[0].includes('mute=1'), String(frames));
  await checkLandscape(vp, 0, '.yt-fallback', true);
  ok('without the IFrame API, Back restores the original inline fallback frame');

  vp = await videoPage({ noReady: true });
  await centre(vp, 0);
  await settle(vp);
  assert.equal((await layerOn(vp, 0)).shown, true);
  await vp.waitForFunction(() => document.querySelector('.yt-stage .yt-fallback'), null, { timeout: 7000 });
  assert.equal((await layerOn(vp, 0)).shown, false);
  ok('a player that is not ready in 5 s gives way to a per-card player');

  vp = await videoPage({ delay: 2000 });
  await centre(vp, 0);
  await settle(vp);
  await toBottom(vp);
  await settle(vp);
  await vp.waitForFunction(() => window.__yt, null, { timeout: 5000 });
  await settle(vp, 300);
  assert.deepEqual(await calls(vp), []);
  assert.deepEqual(await cardFrames(vp), []);
  ok('a video that scrolled away while the API loaded never starts');
  vp = await videoPage({ delay: 2000 });
  await tap(vp, 0);
  assert.equal((await cardFrames(vp)).length, 1);
  ok('a tap during API loading starts the inline fallback immediately');
  vp = await videoPage({ delay: 2000 });
  await vp.locator('[data-act=landscape]').first().tap();
  const started = await cardFrames(vp);
  assert.equal(started.length, 1);
  assert.ok(started[0].includes(vids[0]), 'Landscape starts the selected video');
  await vp.getByRole('dialog', { name: 'Landscape video' }).waitFor();
  await vp.keyboard.press('Escape');
  await vp.locator('html:not(.yt-wide)').waitFor();
  assert.equal((await cardFrames(vp)).length, 1);
  ok('Landscape starts a fallback immediately and Escape returns to the feed');

  // A slow glide (finger up, under 0.25 px/ms) toward video 1 switches to it before the scrolling stops; the settle
  // timer alone would wait for the end, since scroll events keep coming.
  vp = await videoPage({ noScrollend: true });
  await centre(vp, 0);
  await vp.waitForFunction(() => window.__yt?.calls.length, null, { timeout: 5000 });
  await settle(vp, 300);
  const glide = await vp.evaluate(async (v) => {
    const r = document.querySelectorAll('.yt-box')[1].getBoundingClientRect();
    const top = document.querySelector('[data-testid=nav-bar]').getBoundingClientRect().bottom;
    const steps = Math.ceil(((r.top + r.bottom) / 2 - (top + innerHeight) / 2) / 3);
    for (let i = 0; i < steps; i++) {
      window.scrollBy(0, 3);
      await new Promise((res) => setTimeout(res, 20));
      if (window.__yt.calls.some((c) => c[0] === 'load' && c[1] === v)) return { pickedAt: i, steps };
    }
    return { pickedAt: -1, steps };
  }, vids[1]);
  assert.ok(glide.pickedAt >= 0 && glide.pickedAt < glide.steps - 1, JSON.stringify(glide));
  ok(`a slow glide starts the next video before it stops (step ${glide.pickedAt} of ${glide.steps})`);
  for (const c of contexts) await c.close();

  assert.deepEqual(errors, []);
  ok('no page errors');
} catch (e) {
  console.error('FAILED:', e.message, errors);
  await page.screenshot({ path: '/tmp/e2e-fail.png' });
  process.exitCode = 1;
} finally {
  await browser.close();
  server.kill();
  for (const suffix of ['', '-wal', '-shm']) rmSync(db + suffix, { force: true });
}
