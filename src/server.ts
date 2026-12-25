import { serve } from '@hono/node-server';
import { getDb } from './db';
import { ensureDefaultTopics } from './lib/topics';
import { syncSavedMusicFeedItems } from './lib/saved-music';
import { ledHub } from './lib/led/hub';
import { attachLedWebSocket } from './lib/led/ws-server';
import { createApp } from './app';
import { warmCoverArtCache } from './image-cache';

// Open the DB and run migrations before accepting traffic (replaces `prisma migrate deploy`).
getDb();
// Also seeded on every topics read (spec §3); seeding at boot means a fresh DB accepts
// feeds before anything has listed topics.
ensureDefaultTopics();
// Ensure the compiled Saved Music local feed exists in the Music topic at boot.
syncSavedMusicFeedItems({ ensureFeed: true });

if (process.argv.includes('--migrate-only')) {
  console.log('[db] migrations applied');
  process.exit(0);
}

const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? '0.0.0.0';
const server = serve({ fetch: createApp().fetch, port, hostname }, (info) => {
  console.log(`[not-brainrot] listening on http://${hostname}:${info.port}`);
});

attachLedWebSocket(server, ledHub);

// Pre-warm Cover Art Archive thumbnails already stored in FeedItem so the Music tab paints fast after a deploy.
setTimeout(() => {
  const rows = getDb()
    .prepare(`SELECT "media" FROM "FeedItem" WHERE "media" LIKE '%"coverUrl"%'`)
    .pluck()
    .all() as string[];
  const urls: string[] = [];
  for (const raw of rows) {
    try {
      const parsed = JSON.parse(raw) as { kind?: string; coverUrl?: string | null };
      if ((parsed.kind === 'music' || parsed.kind === 'saved_music') && parsed.coverUrl) urls.push(parsed.coverUrl);
    } catch {
      // ignore
    }
  }
  if (urls.length > 0) void warmCoverArtCache(urls);
}, 2_000).unref();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[not-brainrot] received ${signal}; blanking LED board and closing server`);
  await ledHub.shutdown();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2_000).unref();
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
