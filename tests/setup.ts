import { execSync } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, afterAll } from 'vitest';

const TEST_DB_PATH = path.resolve(__dirname, '../prisma/test.db');
process.env.DATABASE_URL = `file:${TEST_DB_PATH}`;
process.env.NODE_ENV = 'test';

beforeAll(async () => {
  for (const ext of ['', '-journal']) {
    const p = TEST_DB_PATH + ext;
    if (existsSync(p)) unlinkSync(p);
  }
  execSync('pnpm prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: `file:${TEST_DB_PATH}` },
  });
  const { ensureDefaultTopics } = await import('../lib/topics');
  await ensureDefaultTopics();
});

afterAll(async () => {
  const { prisma } = await import('../lib/prisma');
  await prisma.$disconnect();
});
