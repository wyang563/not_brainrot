import { serve } from '@hono/node-server';
import { getDb } from './db';
import { ensureDefaultTopics } from './lib/topics';
import { ledHub } from './lib/led/hub';
import { attachLedWebSocket } from './lib/led/ws-server';
import { createApp } from './app';

// Open the DB and run migrations before accepting traffic (replaces `prisma migrate deploy`).
getDb();
// Also seeded on every topics read (spec §3); seeding at boot means a fresh DB accepts
// feeds before anything has listed topics.
ensureDefaultTopics();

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
