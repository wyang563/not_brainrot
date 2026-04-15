# Technical Design: not-brainrot RSS Feed Compiler

## Overview

A personal, single-user RSS feed aggregator optimized for iPhone. The app compiles forum feeds (Hacker News, Reddit-style) and blog/magazine feeds into a unified reading experience. Users manage their feed subscriptions, tag them by type and topic, save interesting URLs, and navigate a dynamically filtered feed list — all from a mobile-first interface designed to work as a PWA on the iPhone home screen.

**Core Principles:**
- No authentication (single-user personal tool)
- Speed via server-side caching of RSS items in SQLite
- Shareable filter state via URL params
- Offline-capable via PWA manifest + service worker
- Zero runtime cost for feed fetching (background node-cron jobs, not on-demand)

---

## Tech Stack

| Layer | Choice | Justification |
|---|---|---|
| Framework | Next.js 14 (App Router) | Unified frontend + backend, RSC for fast initial load, Route Handlers for API |
| Language | TypeScript (strict) | Type safety across data models, API contracts, and component props |
| Styling | Tailwind CSS + shadcn/ui | Utility-first, mobile-responsive, shadcn gives accessible unstyled primitives |
| Database | SQLite (via better-sqlite3) | Zero-config, file-based, no external service needed; ideal for single-user personal tool |
| ORM | Prisma 5 | Type-safe queries, schema-as-truth, excellent migration tooling |
| RSS Parsing | rss-parser | Lightweight, handles RSS 2.0 and Atom, works in Node.js |
| Background Jobs | node-cron | Runs inside the Next.js server process via instrumentation hook; no external scheduler |
| State Management | URL search params + TanStack Query | Filter state in URL (shareable); TanStack Query for server data with infinite scroll |
| PWA | next-pwa | Service worker generation, manifest injection, offline caching for iPhone home screen |
| Validation | Zod | Runtime validation on API inputs; schema reuse between client and server |
| Package Manager | pnpm | Fast, disk-efficient, strict dependency resolution |

---

## System Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        iPhone Browser                        │
│                   (PWA / Safari / Chrome)                    │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐   │
│  │              Next.js App (App Router)                │   │
│  │                                                      │   │
│  │  ┌─────────────┐    ┌──────────────────────────┐    │   │
│  │  │  React RSC  │    │   Client Components       │    │   │
│  │  │  (Server)   │    │   (NavBar, FeedList,      │    │   │
│  │  │             │    │    AddFeedModal, etc.)     │    │   │
│  │  └──────┬──────┘    └────────────┬─────────────┘    │   │
│  │         │                        │                   │   │
│  │         └───────────┬────────────┘                   │   │
│  │                     │                                │   │
│  │           ┌──────────▼──────────┐                   │   │
│  │           │   Route Handlers    │                   │   │
│  │           │  /api/feeds         │                   │   │
│  │           │  /api/feed-items    │                   │   │
│  │           │  /api/saved-links   │                   │   │
│  │           │  /api/cron/refresh  │                   │   │
│  │           └──────────┬──────────┘                   │   │
│  └──────────────────────│─────────────────────────────┘   │
└─────────────────────────│─────────────────────────────────┘
                          │
              ┌───────────▼────────────┐
              │       Prisma ORM       │
              └───────────┬────────────┘
                          │
              ┌───────────▼────────────┐
              │    SQLite (file-based) │
              │  ┌─────────────────┐  │
              │  │     feeds       │  │
              │  │   feed_items    │  │
              │  │  saved_links    │  │
              │  └─────────────────┘  │
              └────────────────────────┘

              ┌────────────────────────┐
              │   External RSS Feeds   │
              │  (HN, Reddit, blogs)   │
              └───────────┬────────────┘
                          │  fetched by
              ┌───────────▼────────────┐
              │  node-cron (in-process)│
              │  instrumentation.ts    │
              │  Forums: every 15 min  │
              │  Blogs:  every 60 min  │
              └────────────────────────┘
```

---

## Data Models

SQLite has no native enum support. `FeedType` and `Topic` are stored as `String` fields in the DB and validated via Zod at the API layer.

### Prisma Schema (`prisma/schema.prisma`)

```prisma
datasource db {
  provider = "sqlite"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

// FeedType values: "FORUM" | "BLOG"
// Topic values:    "NEWS" | "MUSIC" | "LITERATURE" | "TECHNOLOGY"
//                  "SCIENCE" | "CULTURE" | "POLITICS" | "OTHER"

model Feed {
  id              String     @id @default(cuid())
  name            String
  url             String     @unique
  type            String     // FeedType
  topic           String     // Topic
  isActive        Boolean    @default(true)
  fetchErrorCount Int        @default(0)
  lastFetched     DateTime?
  createdAt       DateTime   @default(now())
  updatedAt       DateTime   @updatedAt

  items           FeedItem[]

  @@index([type])
  @@index([topic])
  @@index([type, topic])
}

model FeedItem {
  id          String   @id @default(cuid())
  feedId      String
  guid        String
  title       String
  link        String
  summary     String?
  author      String?
  publishedAt DateTime
  fetchedAt   DateTime @default(now())

  feed        Feed     @relation(fields: [feedId], references: [id], onDelete: Cascade)

  @@unique([feedId, guid])
  @@index([feedId])
  @@index([publishedAt])
  @@index([feedId, publishedAt])
}

model SavedLink {
  id        String   @id @default(cuid())
  url       String
  title     String
  topic     String   // Topic
  notes     String?
  savedAt   DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([topic])
}
```

### TypeScript Types (`lib/types.ts`)

```typescript
export type FeedType = 'FORUM' | 'BLOG';

export type Topic =
  | 'NEWS' | 'MUSIC' | 'LITERATURE' | 'TECHNOLOGY'
  | 'SCIENCE' | 'CULTURE' | 'POLITICS' | 'OTHER';

export interface Feed {
  id: string;
  name: string;
  url: string;
  type: FeedType;
  topic: Topic;
  isActive: boolean;
  fetchErrorCount: number;
  lastFetched: string | null;
  createdAt: string;
}

export interface FeedItem {
  id: string;
  feedId: string;
  guid: string;
  title: string;
  link: string;
  summary: string | null;
  author: string | null;
  publishedAt: string;
  // joined from Feed:
  feedName?: string;
  feedType?: FeedType;
  feedTopic?: Topic;
}

export interface SavedLink {
  id: string;
  url: string;
  title: string;
  topic: Topic;
  notes: string | null;
  savedAt: string;
}

// URL filter state (mirrors ?type=&topic= params)
export interface FilterState {
  type: FeedType | 'ALL' | 'SAVED';
  topic: Topic | 'ALL';
}
```

### Zod Validation Schemas (`lib/validations.ts`)

```typescript
import { z } from 'zod';

export const FEED_TYPES = ['FORUM', 'BLOG'] as const;
export const TOPICS = [
  'NEWS', 'MUSIC', 'LITERATURE', 'TECHNOLOGY',
  'SCIENCE', 'CULTURE', 'POLITICS', 'OTHER',
] as const;

export const FeedTypeSchema = z.enum(FEED_TYPES);
export const TopicSchema = z.enum(TOPICS);

export const CreateFeedSchema = z.object({
  name: z.string().min(1).max(100),
  url: z.string().url(),
  type: FeedTypeSchema,
  topic: TopicSchema,
});

export const UpdateFeedSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  topic: TopicSchema.optional(),
  isActive: z.boolean().optional(),
});

export const CreateSavedLinkSchema = z.object({
  url: z.string().url(),
  title: z.string().min(1).max(200),
  topic: TopicSchema,
  notes: z.string().max(1000).optional(),
});
```

---

## API Design

All routes live under `app/api/`. Consistent response envelope:

```typescript
// Success
{ data: T }

// Error
{ error: { message: string, code: string } }
```

### Feeds

| Method | Path | Body / Query | Returns |
|---|---|---|---|
| GET | `/api/feeds` | `?type=&topic=` | `Feed[]` |
| POST | `/api/feeds` | `CreateFeedSchema` | `Feed` |
| PATCH | `/api/feeds/[id]` | `UpdateFeedSchema` | `Feed` |
| DELETE | `/api/feeds/[id]` | — | `{ id: string }` |

`POST /api/feeds` behavior: validate URL is reachable + parseable as RSS, create DB record, trigger an immediate first fetch (synchronous), then return the feed.

### Feed Items

| Method | Path | Body / Query | Returns |
|---|---|---|---|
| GET | `/api/feed-items` | `?type=&topic=&cursor=&limit=30` | `{ items: FeedItem[], nextCursor: string \| null }` |
| POST | `/api/feed-items/refresh` | `{ feedId?: string }` | `{ refreshed: number, newItems: number }` |

`GET /api/feed-items`: joins `FeedItem` with `Feed` to apply type/topic filters. Cursor-based pagination on `publishedAt DESC`. Items come from DB only — never fetches RSS live.

### Saved Links

| Method | Path | Body / Query | Returns |
|---|---|---|---|
| GET | `/api/saved-links` | `?topic=` | `SavedLink[]` |
| POST | `/api/saved-links` | `CreateSavedLinkSchema` | `SavedLink` |
| PATCH | `/api/saved-links/[id]` | partial `CreateSavedLinkSchema` | `SavedLink` |
| DELETE | `/api/saved-links/[id]` | — | `{ id: string }` |

### Cron (internal)

| Method | Path | Description |
|---|---|---|
| GET | `/api/cron/refresh` | Called by node-cron; `?feedType=FORUM\|BLOG`. Validates `Authorization: Bearer <CRON_SECRET>` header. |

---

## RSS Fetching & Caching Strategy

### Fetch Flow

```
node-cron (instrumentation.ts)
        │
        ▼ every 15 min (FORUM) or 60 min (BLOG)
/api/cron/refresh?feedType=FORUM
        │
        ▼
Query DB for all active feeds of that type
        │
        ├─── For each feed (parallel, max 5 concurrent via p-limit):
        │         │
        │         ▼
        │    rss-parser.parseURL(feed.url)   [10s timeout]
        │         │
        │         ▼
        │    For each RSS item:
        │      - guid = item.guid ?? item.link ?? SHA256(title + pubDate)
        │      - Prisma upsert on [feedId, guid] (idempotent)
        │         │
        │         ▼
        │    Update feed.lastFetched = now()
        │    Reset feed.fetchErrorCount = 0
        │
        ├─── On per-feed error:
        │      - Increment fetchErrorCount
        │      - If fetchErrorCount >= 5: set isActive = false
        │
        ▼
Prune old items:
  - Forums: keep newest 500 items per feed
  - Blogs:  keep newest 200 items per feed
```

### rss-parser Config (`lib/rss-fetcher.ts`)

```typescript
import Parser from 'rss-parser';

export const parser = new Parser({
  timeout: 10000,
  maxRedirects: 5,
  headers: {
    'User-Agent': 'NotBrainrot/1.0',
    'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml',
  },
  customFields: {
    item: [
      ['media:content', 'mediaContent'],
      ['content:encoded', 'contentEncoded'],
    ],
  },
});
```

### Cron Initialization (`instrumentation.ts`)

```typescript
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const cron = await import('node-cron');
    const { refreshFeeds } = await import('./lib/feed-refresh');

    cron.schedule('*/15 * * * *', () => refreshFeeds('FORUM'));
    cron.schedule('0 * * * *',    () => refreshFeeds('BLOG'));
  }
}
```

---

## Frontend Component Hierarchy

```
app/layout.tsx
└── NavBar ('use client')
    ├── TypeFilterGroup   — [All] [Forums] [Blogs] [Saved] pills
    └── TopicFilterGroup  — [All] [News] [Music] [Tech] ... pills

app/page.tsx (RSC, reads searchParams)
└── FeedPage ('use client', infinite scroll)
    ├── FeedList
    │   └── FeedCard      — title, source name, topic badge, relative time
    ├── sentinel <div>    — IntersectionObserver trigger
    └── EmptyState        — shown when no items match filter

app/manage/page.tsx (RSC shell)
└── FeedManagerPage ('use client')
    ├── FeedTable
    │   └── FeedRow       — name, url, type badge, topic badge, edit/delete
    └── AddFeedModal      — form: name, url, FeedType selector, Topic selector

app/saved/page.tsx (RSC shell)
└── SavedLinksPage ('use client')
    ├── SavedLinkList
    │   └── SavedLinkCard — title, url, topic badge, notes, edit/delete
    └── AddSavedLinkModal — form: url, title, topic, notes
```

---

## Filter State & Navigation

Filter state lives entirely in URL search params so links are shareable and browser back/forward works naturally.

```
?type=FORUM&topic=NEWS
?type=ALL&topic=ALL      ← default (landing page shows all forum types)
?type=SAVED&topic=MUSIC
```

**NavBar behavior:**
- Two rows of horizontally-scrollable pill buttons
- `overflow-x-auto scrollbar-hide` — no visible scrollbar on iOS
- Active pill: filled background; inactive: outline
- `sticky top-0 z-50 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60`
- Pill click → `router.push('/?type=X&topic=Y')` → RSC re-renders with new `searchParams`

**Data flow:**
```
URL params
  → NavBar (active pill highlight)
  → page.tsx RSC (reads searchParams, passes to FeedPage as props)
  → FeedPage calls useInfiniteQuery(['feed-items', { type, topic }])
  → GET /api/feed-items?type=FORUM&topic=NEWS&limit=30
  → FeedList renders FeedCards
```

---

## State Management

| State | Mechanism | Rationale |
|---|---|---|
| Filter (type, topic) | URL search params | Shareable, survives refresh, no hydration mismatch |
| Server data (items, feeds, saved) | TanStack Query | Handles infinite scroll, cache invalidation, optimistic mutations |
| Modal open/close, form values | `useState` | Local UI state, no need to persist |

---

## Mobile UX Design

### Layout at 390px (iPhone 14 Pro base)

```
┌─────────────────────────────────┐
│ [All] [Forums] [Blogs] [Saved]  │  ← sticky row 1 (horizontal scroll)
│ [All] [News] [Music] [Tech] ... │  ← sticky row 2 (horizontal scroll)
├─────────────────────────────────┤
│ ┌─────────────────────────────┐ │
│ │ [TECH] [FORUM]              │ │  ← topic + type badges
│ │                             │ │
│ │ Article title wrapping to   │ │
│ │ two lines on mobile         │ │
│ │                             │ │
│ │ Hacker News · 2h ago        │ │  ← source + relative time
│ └─────────────────────────────┘ │
│ ┌─────────────────────────────┐ │
│ │ ...next card...             │ │
│ └─────────────────────────────┘ │
│           [loading spinner]      │  ← IntersectionObserver sentinel
└─────────────────────────────────┘
```

- FeedCard: `rounded-lg border bg-card p-4 shadow-sm`
- Title: `text-base font-medium leading-snug` (16px, readable)
- Source + time: `text-sm text-muted-foreground`
- Min touch target: 48px (Apple HIG)
- Full card is tappable → opens link in new tab

### Infinite Scroll

`IntersectionObserver` on a sentinel `<div>` at bottom of list. When sentinel enters viewport, TanStack Query's `fetchNextPage()` is called. Cursor-based on `publishedAt DESC` — stable under concurrent cron inserts.

### PWA for iPhone Home Screen

**`public/manifest.json`:**
```json
{
  "name": "not-brainrot",
  "short_name": "not-brainrot",
  "start_url": "/",
  "display": "standalone",
  "background_color": "#0a0a0a",
  "theme_color": "#0a0a0a",
  "orientation": "portrait",
  "icons": [
    { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
```

**iOS-specific `<head>` tags in `app/layout.tsx`:**
```html
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<link rel="apple-touch-icon" href="/icons/icon-192.png" />
```

**`next.config.js`:**
```javascript
const withPWA = require('next-pwa')({
  dest: 'public',
  disable: process.env.NODE_ENV === 'development',
  runtimeCaching: [{
    urlPattern: /^https?:\/\/.*\/api\/feed-items/,
    handler: 'NetworkFirst',
    options: { cacheName: 'feed-items', expiration: { maxAgeSeconds: 900 } },
  }],
});
```

---

## File & Folder Structure

```
not_brainrot/
├── app/
│   ├── layout.tsx                    # RootLayout: NavBar, PWA meta, fonts
│   ├── page.tsx                      # Home (RSC): reads searchParams → FeedPage
│   ├── manage/
│   │   └── page.tsx                  # Feed management page
│   ├── saved/
│   │   └── page.tsx                  # Saved links page
│   └── api/
│       ├── feeds/
│       │   ├── route.ts              # GET, POST /api/feeds
│       │   └── [id]/route.ts         # PATCH, DELETE /api/feeds/[id]
│       ├── feed-items/
│       │   ├── route.ts              # GET /api/feed-items
│       │   └── refresh/route.ts      # POST /api/feed-items/refresh
│       ├── saved-links/
│       │   ├── route.ts              # GET, POST /api/saved-links
│       │   └── [id]/route.ts         # PATCH, DELETE /api/saved-links/[id]
│       └── cron/
│           └── refresh/route.ts      # GET /api/cron/refresh
│
├── components/
│   ├── nav-bar.tsx
│   ├── feed-card.tsx
│   ├── feed-list.tsx
│   ├── feed-page.tsx                 # 'use client': infinite scroll + filter props
│   ├── saved-link-card.tsx
│   ├── saved-links-page.tsx
│   ├── feed-manager-page.tsx
│   ├── add-feed-modal.tsx
│   ├── add-saved-link-modal.tsx
│   ├── topic-badge.tsx
│   ├── load-more-button.tsx
│   ├── empty-state.tsx
│   └── ui/                           # shadcn generated primitives
│       ├── button.tsx
│       ├── dialog.tsx
│       ├── input.tsx
│       ├── select.tsx
│       ├── badge.tsx
│       └── ...
│
├── lib/
│   ├── prisma.ts                     # Prisma client singleton
│   ├── rss-fetcher.ts                # rss-parser instance + fetchFeed()
│   ├── feed-refresh.ts               # Core refresh logic (cron + manual refresh)
│   ├── types.ts                      # Shared TypeScript interfaces
│   ├── validations.ts                # Zod schemas + enum constants
│   ├── utils.ts                      # cn(), formatRelativeTime(), truncate()
│   └── constants.ts                  # TOPICS array, FEED_TYPES, pagination limits
│
├── hooks/
│   ├── use-feed-items.ts             # useInfiniteQuery for feed items
│   ├── use-feeds.ts                  # useQuery + mutations for feeds CRUD
│   ├── use-saved-links.ts            # useQuery + mutations for saved links
│   └── use-filter-state.ts           # reads/writes URL search params
│
├── prisma/
│   ├── schema.prisma
│   └── dev.db                        # SQLite file (gitignored in production)
│
├── public/
│   ├── manifest.json
│   └── icons/
│       ├── icon-192.png
│       └── icon-512.png
│
├── instrumentation.ts                # node-cron scheduler init
├── next.config.js                    # next-pwa config
├── tailwind.config.ts
├── tsconfig.json
├── pnpm-lock.yaml
├── package.json
├── .env                              # DATABASE_URL, CRON_SECRET
└── .env.example
```

---

## Development Setup

```bash
# 1. Create Next.js project
pnpm dlx create-next-app@latest not_brainrot \
  --typescript --tailwind --eslint --app --src-dir=false \
  --import-alias "@/*"

cd not_brainrot

# 2. Install dependencies
pnpm add prisma @prisma/client rss-parser zod \
  @tanstack/react-query next-pwa p-limit node-cron

pnpm add -D @types/node-cron

# 3. Install and initialize shadcn/ui
pnpm dlx shadcn-ui@latest init
pnpm dlx shadcn-ui@latest add button dialog input select badge sheet

# 4. Initialize Prisma with SQLite
pnpm dlx prisma init --datasource-provider sqlite
# Edit prisma/schema.prisma with the schema above

# 5. Run migrations
pnpm prisma migrate dev --name init

# 6. Generate Prisma client
pnpm prisma generate

# 7. Configure .env
# DATABASE_URL="file:./prisma/dev.db"
# CRON_SECRET="your-random-secret-here"

# 8. Start dev server
pnpm dev
```

---

## Deployment

SQLite requires a persistent filesystem — **Vercel is not suitable** (ephemeral filesystem resets on each deploy).

**Recommended targets:**
- **Fly.io** with a persistent volume mounted at the DB path — simplest, free tier available
- **Railway** with a persistent disk
- **Self-hosted VPS** (any Linux server with Node.js)

**Production startup:**
```bash
pnpm prisma migrate deploy   # run pending migrations
pnpm build
pnpm start
```

node-cron starts automatically when `instrumentation.ts` registers on server boot — no separate process or external scheduler required.

---

## Key Implementation Notes

**Why cursor-based pagination instead of offset?**
Feed items are sorted by `publishedAt DESC`. As cron inserts new items, offset pagination would skip or duplicate items across page loads. Cursor on `publishedAt` is stable.

**Why cache in DB instead of fetching RSS live?**
External RSS feeds have 200ms–3s latency each and rate-limit aggressively. Fetching 10+ feeds per page load would be slow and risk IP bans. DB reads are sub-50ms.

**GUID deduplication fallback chain:**
`item.guid` → `item.link` → `SHA256(item.title + item.pubDate)`
The `[feedId, guid]` unique constraint makes all upserts idempotent across cron cycles.

**SQLite concurrency:**
SQLite allows only one writer at a time. The cron job is the only writer during refresh cycles; API route writes (add feed, save link) are infrequent and short. WAL mode (`PRAGMA journal_mode=WAL`) should be enabled for better read/write concurrency.

**Why no auth?**
Single-user personal tool. Adding auth (e.g., NextAuth.js) would add significant complexity for no security benefit — RSS feeds are public data. If this ever becomes multi-user, add a `userId` FK to `Feed` and `SavedLink`.

---

## Verification Checklist

1. `pnpm prisma studio` — confirm Feed, FeedItem, SavedLink tables exist with correct columns
2. `POST /api/feeds` with a valid RSS URL — verify items appear in DB after immediate fetch
3. `GET /api/feed-items?type=FORUM&topic=NEWS` — returns paginated items with `nextCursor`
4. Click all NavBar filter combinations — URL params update, feed list changes below
5. Add a saved link via the modal → appears in Saved view
6. Add to iPhone home screen via Safari share sheet — opens in standalone mode
7. Trigger `POST /api/feed-items/refresh` manually — confirm new items appear without full reload
