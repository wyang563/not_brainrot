import { Hono, type Context } from 'hono';
import type { Child } from 'hono/jsx';
import { parseFeedItemsQuery } from './api/feed-items';
import { assets } from './assets';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  clearLoginFailures,
  clientIp,
  createSessionToken,
  isAppAuthEnabled,
  isLoginRateLimited,
  isSecureRequest,
  recordLoginFailure,
  sanitizeNextPath,
  verifyAppPassword,
  verifySessionCookieHeader,
} from './lib/auth';
import { getItemSummary, listActiveFeedsForTopic, listFeedItems, listFeeds, listSavedLinks } from './lib/queries';
import { isLedAuthRequired } from './lib/led/auth';
import { ledHub } from './lib/led/hub';
import { getAutoLedLocation, getLedLocation } from './lib/led/location';
import { listTopics } from './lib/topics';
import { listCandidates, listTrials, readDiscoverySettings } from './lib/discovery';
import { getTelemetryStats, readTelemetrySettings } from './lib/telemetry';
import type { EffortFilter, SortOrder } from './lib/types';
import { decodeEntities, reflowText } from './lib/utils';
import { LedPage } from './views/led';
import { LoginPage } from './views/login';
import { DiscoverySettingsPage, Document, FeedItemsChunk, FeedPage, Main, ManagePage, NavBar, SavedPage } from './views/pages';

export const pagesRouter = new Hono();

/**
 * Full document on a normal load; only the #app contents (nav + main) when the client
 * swaps views itself (header X-Partial: 1).
 */
function render(c: Context, path: string, topic: string, body: Child, topics = listTopics()): Response | Promise<Response> {
  const app = (
    <>
      <NavBar path={path} topic={topic} topics={topics} />
      <Main>{body}</Main>
    </>
  );
  c.header('Cache-Control', 'no-store');
  c.header('Vary', 'X-Partial');
  c.header('X-Build', assets().build);
  return c.html(c.req.header('X-Partial') ? app : <Document>{app}</Document>);
}

pagesRouter.get('/', (c) => {
  const topic = c.req.query('topic') || 'ALL';
  const feedId = c.req.query('feedId') || undefined;
  const sortParam = c.req.query('sort') as SortOrder | undefined;
  const sort: SortOrder = sortParam === 'new' || sortParam === 'random' ? sortParam : 'recommended';
  const effortParam = c.req.query('effort') as EffortFilter | undefined;
  const effort: EffortFilter = effortParam === 'quick' || effortParam === 'high' ? effortParam : 'all';
  const q = parseFeedItemsQuery({ topic, feedId, sort, effort });
  const data = 'error' in q ? q : listFeedItems(q);
  const feeds = topic !== 'ALL' && !('error' in q) ? listActiveFeedsForTopic(topic) : [];
  const topics = listTopics();
  const telemetryEnabled = readTelemetrySettings().enabled;
  return render(c, '/', topic, <FeedPage topic={topic} feedId={feedId} feeds={feeds} sort={sort} effort={effort} telemetryEnabled={telemetryEnabled} data={data} topics={topics} />, topics);
});

pagesRouter.get('/saved', (c) => {
  const topic = c.req.query('topic') || 'ALL';
  const topics = listTopics();
  return render(c, '/saved', topic, <SavedPage links={listSavedLinks(topic)} topics={topics} />, topics);
});

pagesRouter.get('/login', (c) => {
  c.header('Cache-Control', 'no-store');
  const next = sanitizeNextPath(c.req.query('next'));
  if (!isAppAuthEnabled() || verifySessionCookieHeader(c.req.header('cookie'))) {
    return c.redirect(next, 302);
  }
  return c.html(<LoginPage next={next} />);
});

pagesRouter.post('/login', async (c) => {
  c.header('Cache-Control', 'no-store');
  if (!isAppAuthEnabled()) return c.redirect('/', 302);
  const body = await c.req.parseBody();
  const password = typeof body.password === 'string' ? body.password : '';
  const next = sanitizeNextPath(typeof body.next === 'string' ? body.next : c.req.query('next'));
  const ip = clientIp(c);

  if (isLoginRateLimited(ip)) {
    return c.html(<LoginPage error="Too many failed attempts. Try again in a few minutes." next={next} />, 429);
  }

  if (!verifyAppPassword(password)) {
    recordLoginFailure(ip);
    return c.html(<LoginPage error="Incorrect password." next={next} />, 401);
  }

  clearLoginFailures(ip);
  c.header('Set-Cookie', buildSessionCookie(createSessionToken(), isSecureRequest(c)));
  return c.redirect(next, 303);
});

pagesRouter.post('/logout', (c) => {
  c.header('Cache-Control', 'no-store');
  c.header('Set-Cookie', buildClearSessionCookie(isSecureRequest(c)));
  return c.redirect(isAppAuthEnabled() ? '/login' : '/', 303);
});

pagesRouter.get('/manage', (c) => {
  const now = Date.now();
  return render(c, '/manage', 'ALL', (
    <ManagePage topics={listTopics()} feeds={listFeeds()} authEnabled={isAppAuthEnabled()}
      telemetry={getTelemetryStats(now)}
      settings={readDiscoverySettings()} trials={listTrials(now)} candidates={listCandidates(now).slice(0, 10)} />
  ));
});

pagesRouter.get('/manage/settings', (c) => {
  return render(c, '/manage/settings', 'ALL', <DiscoverySettingsPage settings={readDiscoverySettings()} />);
});

pagesRouter.get('/led', (c) => {
  const spotifyFlag = c.req.query('spotify');
  const spotifyErr = c.req.query('spotify_error');
  let spotifyNotice: { kind: 'ok' | 'error'; text: string } | null = null;
  if (spotifyFlag === 'connected') {
    spotifyNotice = { kind: 'ok', text: 'Spotify connected! Play a song on your phone to sync.' };
  } else if (spotifyErr) {
    const errMap: Record<string, string> = {
      not_configured: 'Spotify credentials are not set on the server (SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET).',
      invalid_state: 'Spotify login expired or was invalid. Please try connecting again.',
      access_denied: 'Spotify authorization was cancelled.',
      token_exchange_failed: 'Could not complete Spotify login. Check Redirect URI & credentials.',
    };
    spotifyNotice = { kind: 'error', text: errMap[spotifyErr] ?? `Spotify login failed (${spotifyErr}).` };
  }
  return render(
    c,
    '/led',
    'ALL',
    <LedPage
      status={ledHub.getStatus(isLedAuthRequired())}
      location={getLedLocation()}
      autoLocation={getAutoLedLocation()}
      spotifyNotice={spotifyNotice}
    />,
  );
});

/** Next page of cards for infinite scroll (Hot, Shuffle and New). */
pagesRouter.get('/_f/items', (c) => {
  const params = c.req.query();
  const q = parseFeedItemsQuery(params);
  if ('error' in q) return c.text(q.error, 400);
  const data = listFeedItems(q);
  const sp = new URLSearchParams(params);
  sp.delete('cursor');
  sp.delete('cursorId');
  c.header('Cache-Control', 'no-store');
  c.header('X-Build', assets().build);
  return c.html(<FeedItemsChunk {...data} query={sp} now={new Date()} topics={listTopics()} />);
});

/** Full article summary or video description, fetched as plain text on expansion. */
pagesRouter.get('/_f/summary/:id', (c) => {
  const summary = getItemSummary(c.req.param('id'));
  if (summary === undefined) return c.text('Not found', 404);
  c.header('Cache-Control', 'no-store');
  return c.text(reflowText(decodeEntities(summary ?? '')));
});
