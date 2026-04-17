# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- `npm run dev` — Next.js dev server on port 3000
- `npm run build` / `npm start` — production build / serve
- `npm run lint` — `next lint`
- `npm test` — Vitest single run (`vitest run`)
- `npm run test:watch` — Vitest watch mode
- Run a single test file: `npx vitest run tests/feed-refresh.test.ts`
- Run tests matching a name: `npx vitest run -t "refresh adds new items"`
- `npm run db:migrate` — create/apply dev migration (Prisma)
- `npm run db:deploy` — apply migrations in production
- `npm run db:studio` — Prisma Studio UI
- `npm run db:generate` — regenerate Prisma client (run after `schema.prisma` changes)

Vitest uses `pool: 'forks'` with `singleFork: true` (see `vitest.config.ts`), so all tests share one process — module-level state (like the Prisma client) persists across tests. Default test timeout is 20s.

## Stack

Next.js 14 (App Router) · React 18 · TypeScript 5.6 (strict mode, `@/*` path alias → repo root) · Tailwind · Prisma 5 on SQLite · Zod · React Query 5 · rss-parser · p-limit · Vitest + happy-dom. Deployed to Fly.io (app `not-brainrot`, region `ams`, SQLite DB on a `/data` volume).

`next.config.js` marks `@prisma/client`, `rss-parser`, and `xml2js` as server externals — keep them out of client components.

## What the app is

A personal RSS aggregator. Users register feeds of type `FORUM` or `BLOG` under user-defined topics, browse a unified stream, and **save** or **hide** individual links. Saved and hidden URLs are filtered out of the main feed. Refresh is manual — triggered by a UI button or `POST /api/feed-items/refresh`. No background scheduler.

## Architecture — non-obvious parts

### Feed refresh pipeline (`lib/feed-refresh.ts` + `lib/rss-fetcher.ts`)
1. `refreshAllFeeds()` fans out per feed type; `p-limit(4)` caps concurrent HTTP fetches.
2. `rss-fetcher` parses XML with a 10s timeout and normalizes across RSS/Atom variants (guid, `contentSnippet` vs `contentEncoded`, `pubDate` vs `isoDate`).
3. `upsertItems()` deduplicates on the `(feedId, guid)` unique index.
4. `pruneFeed()` trims each feed to `MAX_ITEMS_PER_FEED` (15) by `publishedAt desc`.
5. Fetch failures increment `Feed.fetchErrorCount`; at `FETCH_ERROR_THRESHOLD` (5) the feed is deactivated (`isActive = false`).

### Feed item query (`app/api/feed-items/route.ts`)
- Three sort modes: `recommended` (default lightweight re-ranker with soft topic balance), `new` (cursor pagination on `publishedAt`), and `random` (shuffled recent window).
- `SavedLink.url` and `HiddenLink.url` are excluded at the Prisma layer via `link: { notIn: [...] }`. Keep exclusion in the DB query — don't filter in-memory.

### Validation (`lib/validations.ts`, `lib/api.ts`)
- Zod schemas (`CreateFeed`, `CreateSavedLink`, `FeedItemsQuery`, `RefreshBody`) are the single source of truth. API routes consume them via `parseJson()` in `lib/api.ts`, which returns the standard `{ error: { message, code } }` envelope on failure. Reuse these helpers rather than writing ad-hoc validation or response shaping.
- Topic slugs must be uppercase + underscore; this is enforced on both client and server.

### React Query cache keys
- `['feed-items', type, topic, sort]` — FeedPage infinite scroll.
- `['saved-links']` — saved links view.
- FeedCard save/hide mutations must invalidate **both** keys, otherwise the two views drift out of sync.

### Prisma models (`prisma/schema.prisma`)
`Topic`, `Feed`, `FeedItem` (unique `(feedId, guid)`; cascades on `Feed` delete), `SavedLink`, `HiddenLink` (unique `url`). `FeedType` is a plain string column — valid values `"FORUM" | "BLOG"`.

## Reuse before writing new code

- `lib/api.ts` → `ok()`, `fail()`, `parseJson()` for API responses.
- `lib/validations.ts` → all request-shape validation.
- `lib/constants.ts` → `FEED_TYPES`, `DEFAULT_TOPICS`, `PAGE_SIZE_DEFAULT`, concurrency/error thresholds.
- `hooks/use-topics.ts` → topic list fetching.
