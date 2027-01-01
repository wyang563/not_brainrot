import { cuid, getDb } from '../db';
import {
  parseSavedFeedId,
  TELEMETRY_AFFINITY_PRIOR,
  TELEMETRY_EVENT_MAX_ROWS,
  TELEMETRY_EVENT_RETENTION_DAYS,
  TELEMETRY_EXPOSURE_MAX_ROWS,
  TELEMETRY_EXPOSURE_RETENTION_DAYS,
  TELEMETRY_HALF_LIFE_DAYS,
} from './constants';
import { computeContentKey } from './content-key';
import type { FeedEffort } from './types';
import type { TelemetryEventInput, TelemetrySettings } from './validations';

const DAY_MS = 86_400_000;
const PRUNE_EVERY_WRITES = 250;

type StoredInteractionType = 'view' | 'open' | 'play' | 'save' | 'hide';

const EVENT_WEIGHTS: Record<StoredInteractionType, number> = {
  save: 1.0,
  open: 0.3,
  play: 0.3,
  view: 0.25,
  hide: -0.8,
};

let writesSincePrune = 0;

function normalizeEffortOrNull(value: string | null | undefined): FeedEffort | null {
  return value === 'low' || value === 'medium' || value === 'high' ? value : null;
}

export function readTelemetrySettings(): TelemetrySettings {
  const row = getDb()
    .prepare('SELECT "enabled" FROM "TelemetrySettings" WHERE "id" = 1')
    .get() as { enabled: number } | undefined;
  return { enabled: row ? row.enabled === 1 : true };
}

export function saveTelemetrySettings(settings: TelemetrySettings): TelemetrySettings {
  getDb()
    .prepare(
      `INSERT INTO "TelemetrySettings" ("id", "enabled") VALUES (1, ?)
       ON CONFLICT("id") DO UPDATE SET "enabled" = excluded."enabled"`,
    )
    .run(settings.enabled ? 1 : 0);
  return readTelemetrySettings();
}

export interface IngestResult {
  accepted: number;
  ignored: boolean;
}

/**
 * Ingest a batch of telemetry events in a single transaction.
 * Passes are upserted into ItemExposure (deduped per sessionId, ignored once opened);
 * explicit interactions are logged in InteractionEvent and mark the item as opened when positive.
 */
export function ingestTelemetryEvents(events: readonly TelemetryEventInput[], now = Date.now()): IngestResult {
  if (!readTelemetrySettings().enabled) return { accepted: 0, ignored: true };
  if (events.length === 0) return { accepted: 0, ignored: false };

  const db = getDb();
  const upsertPass = db.prepare(`
    INSERT INTO "ItemExposure" ("contentKey", "feedId", "passCount", "lastSessionId", "lastPassedAt", "openedAt", "updatedAt")
    VALUES (?, ?, 1, ?, ?, NULL, ?)
    ON CONFLICT("contentKey") DO UPDATE SET
      "feedId" = COALESCE(excluded."feedId", "ItemExposure"."feedId"),
      "passCount" = CASE
        WHEN "ItemExposure"."openedAt" IS NULL
         AND (
           "ItemExposure"."lastSessionId" IS NULL
           OR excluded."lastSessionId" IS NULL
           OR "ItemExposure"."lastSessionId" != excluded."lastSessionId"
         )
        THEN "ItemExposure"."passCount" + 1
        ELSE "ItemExposure"."passCount"
      END,
      "lastSessionId" = CASE
        WHEN "ItemExposure"."openedAt" IS NULL THEN COALESCE(excluded."lastSessionId", "ItemExposure"."lastSessionId")
        ELSE "ItemExposure"."lastSessionId"
      END,
      "lastPassedAt" = CASE
        WHEN "ItemExposure"."openedAt" IS NULL THEN excluded."lastPassedAt"
        ELSE "ItemExposure"."lastPassedAt"
      END,
      "updatedAt" = excluded."updatedAt"
  `);

  const markOpened = db.prepare(`
    INSERT INTO "ItemExposure" ("contentKey", "feedId", "passCount", "lastSessionId", "lastPassedAt", "openedAt", "updatedAt")
    VALUES (?, ?, 0, NULL, NULL, ?, ?)
    ON CONFLICT("contentKey") DO UPDATE SET
      "feedId" = COALESCE(excluded."feedId", "ItemExposure"."feedId"),
      "openedAt" = COALESCE("ItemExposure"."openedAt", excluded."openedAt"),
      "updatedAt" = excluded."updatedAt"
  `);

  const insertEvent = db.prepare(`
    INSERT INTO "InteractionEvent" ("id", "ts", "sessionId", "contentKey", "feedId", "topic", "effort", "eventType")
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.transaction(() => {
    for (const ev of events) {
      const ts = ev.ts ?? now;
      const feedId = ev.feedId ?? null;
      const sessionId = ev.sessionId ?? null;
      if (ev.eventType === 'pass') {
        upsertPass.run(ev.contentKey, feedId, sessionId, ts, ts);
      } else {
        insertEvent.run(
          cuid(),
          ts,
          sessionId,
          ev.contentKey,
          feedId,
          ev.topic ?? null,
          normalizeEffortOrNull(ev.effort),
          ev.eventType,
        );
        if (ev.eventType === 'view' || ev.eventType === 'open' || ev.eventType === 'play' || ev.eventType === 'save') {
          markOpened.run(ev.contentKey, feedId, ts, ts);
        }
      }
    }
  })();

  writesSincePrune += events.length;
  if (writesSincePrune >= PRUNE_EVERY_WRITES) {
    writesSincePrune = 0;
    pruneTelemetry(now);
  }

  return { accepted: events.length, ignored: false };
}

/**
 * Server-side hook for Save and Hide mutations: resolves matching feed metadata by URL (when the URL came from a feed)
 * and logs a durable interaction event.
 */
export function recordItemActionByUrl(
  url: string,
  eventType: 'save' | 'hide',
  opts: { topic?: string | null; now?: number } = {},
): boolean {
  if (!readTelemetrySettings().enabled) return false;
  const db = getDb();
  const match = db
    .prepare(
      `SELECT i."feedId", i."guid", f."url" AS feedUrl, f."effort" AS feedEffort
         FROM "FeedItem" i
         JOIN "Feed" f ON f."id" = i."feedId"
        WHERE i."link" = ?
        ORDER BY i."fetchedAt" DESC
        LIMIT 1`,
    )
    .get(url) as { feedId: string; guid: string; feedUrl: string; feedEffort: string } | undefined;

  let topic = opts.topic ?? null;
  if (!topic && match?.feedId) {
    const row = db
      .prepare('SELECT "topicSlug" FROM "FeedTopic" WHERE "feedId" = ? ORDER BY "topicSlug" ASC LIMIT 1')
      .get(match.feedId) as { topicSlug: string } | undefined;
    topic = row?.topicSlug ?? null;
  }

  const contentKey = computeContentKey({
    link: url,
    feedId: match?.feedId,
    feedUrl: match?.feedUrl,
    guid: match?.guid,
  });

  const res = ingestTelemetryEvents(
    [
      {
        eventType,
        contentKey,
        feedId: match?.feedId ?? null,
        topic,
        effort: normalizeEffortOrNull(match?.feedEffort),
        ts: opts.now,
      },
    ],
    opts.now,
  );
  return res.accepted > 0;
}

export interface PruneOptions {
  exposureRetentionDays?: number;
  exposureMaxRows?: number;
  eventRetentionDays?: number;
  eventMaxRows?: number;
  checkpoint?: boolean;
}

export interface PruneResult {
  deletedExposures: number;
  deletedEvents: number;
}

function truncateWal(): void {
  try {
    getDb().pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // Ignore on read-only or in-memory connections where checkpointing is a no-op.
  }
}

/**
 * Enforce retention windows and hard row caps on ItemExposure and InteractionEvent,
 * keeping telemetry storage bounded well under a few megabytes.
 */
export function pruneTelemetry(now = Date.now(), opts: PruneOptions = {}): PruneResult {
  const db = getDb();
  const exposureCutoff = now - (opts.exposureRetentionDays ?? TELEMETRY_EXPOSURE_RETENTION_DAYS) * DAY_MS;
  const exposureMax = opts.exposureMaxRows ?? TELEMETRY_EXPOSURE_MAX_ROWS;
  const eventCutoff = now - (opts.eventRetentionDays ?? TELEMETRY_EVENT_RETENTION_DAYS) * DAY_MS;
  const eventMax = opts.eventMaxRows ?? TELEMETRY_EVENT_MAX_ROWS;

  let deletedExposures = 0;
  let deletedEvents = 0;

  db.transaction(() => {
    deletedExposures += db
      .prepare('DELETE FROM "ItemExposure" WHERE "updatedAt" < ?')
      .run(exposureCutoff).changes;

    const expCount = db.prepare('SELECT COUNT(*) FROM "ItemExposure"').pluck().get() as number;
    if (expCount > exposureMax) {
      deletedExposures += db
        .prepare(
          `DELETE FROM "ItemExposure"
           WHERE "contentKey" IN (
             SELECT "contentKey" FROM "ItemExposure"
             ORDER BY "updatedAt" ASC, "contentKey" ASC
             LIMIT ?
           )`,
        )
        .run(expCount - exposureMax).changes;
    }

    deletedEvents += db
      .prepare('DELETE FROM "InteractionEvent" WHERE "ts" < ?')
      .run(eventCutoff).changes;

    const evCount = db.prepare('SELECT COUNT(*) FROM "InteractionEvent"').pluck().get() as number;
    if (evCount > eventMax) {
      deletedEvents += db
        .prepare(
          `DELETE FROM "InteractionEvent"
           WHERE "id" IN (
             SELECT "id" FROM "InteractionEvent"
             ORDER BY "ts" ASC, "id" ASC
             LIMIT ?
           )`,
        )
        .run(evCount - eventMax).changes;
    }
  })();

  if (deletedExposures > 0 || deletedEvents > 0 || opts.checkpoint) {
    truncateWal();
  }
  return { deletedExposures, deletedEvents };
}

export function clearTelemetryHistory(): PruneResult {
  const db = getDb();
  const res = db.transaction(() => {
    const deletedExposures = db.prepare('DELETE FROM "ItemExposure"').run().changes;
    const deletedEvents = db.prepare('DELETE FROM "InteractionEvent"').run().changes;
    return { deletedExposures, deletedEvents };
  })();
  writesSincePrune = 0;
  truncateWal();
  return res;
}

export interface FeedAffinityEntry {
  affinity: number;
  interactions: number;
}

/**
 * 30-day half-life decayed per-feed affinity shrunk toward neutral 0.5 (prior = 8), clamped to [0.05, 0.95].
 */
export function computeFeedAffinities(now = Date.now()): Map<string, FeedAffinityEntry> {
  const rows = getDb()
    .prepare('SELECT "feedId", "eventType", "ts" FROM "InteractionEvent" WHERE "feedId" IS NOT NULL')
    .all() as { feedId: string; eventType: StoredInteractionType; ts: number }[];

  const halfLifeMs = TELEMETRY_HALF_LIFE_DAYS * DAY_MS;
  const acc = new Map<string, { weighted: number; decayedCount: number; interactions: number }>();

  for (const r of rows) {
    const weight = EVENT_WEIGHTS[r.eventType];
    if (weight === undefined) continue;
    const ageMs = Math.max(0, now - r.ts);
    const decay = Math.pow(0.5, ageMs / halfLifeMs);
    const prev = acc.get(r.feedId);
    if (prev) {
      prev.weighted += weight * decay;
      prev.decayedCount += decay;
      prev.interactions += 1;
    } else {
      acc.set(r.feedId, { weighted: weight * decay, decayedCount: decay, interactions: 1 });
    }
  }

  const out = new Map<string, FeedAffinityEntry>();
  for (const [feedId, { weighted, decayedCount, interactions }] of acc) {
    const raw = 0.5 + 0.5 * (weighted / (decayedCount + TELEMETRY_AFFINITY_PRIOR));
    const affinity = Math.max(0.05, Math.min(0.95, raw));
    out.set(feedId, { affinity, interactions });
  }
  return out;
}

export interface ExposureEntry {
  passCount: number;
  openedAt: number | null;
}

/** Fetch ItemExposure state for a batch of contentKeys (chunked to stay safely under SQLite's bind limit). */
export function getExposureMap(contentKeys: readonly string[]): Map<string, ExposureEntry> {
  const out = new Map<string, ExposureEntry>();
  if (contentKeys.length === 0) return out;
  const unique = Array.from(new Set(contentKeys));
  const db = getDb();
  const CHUNK = 500;
  for (let i = 0; i < unique.length; i += CHUNK) {
    const slice = unique.slice(i, i + CHUNK);
    const rows = db
      .prepare(
        `SELECT "contentKey", "passCount", "openedAt" FROM "ItemExposure"
         WHERE "contentKey" IN (${slice.map(() => '?').join(',')})`,
      )
      .all(...slice) as { contentKey: string; passCount: number; openedAt: number | null }[];
    for (const r of rows) {
      out.set(r.contentKey, { passCount: r.passCount, openedAt: r.openedAt });
    }
  }
  return out;
}

export interface TelemetryStats {
  enabled: boolean;
  exposureCount: number;
  eventCount: number;
  countsByType: { view: number; open: number; play: number; save: number; hide: number };
  topFeeds: { feedId: string; feedName: string; affinity: number; interactions: number }[];
}

export function getTelemetryStats(now = Date.now()): TelemetryStats {
  const db = getDb();
  const { enabled } = readTelemetrySettings();
  const exposureCount = db.prepare('SELECT COUNT(*) FROM "ItemExposure"').pluck().get() as number;
  const grouped = db
    .prepare('SELECT "eventType", COUNT(*) AS n FROM "InteractionEvent" GROUP BY "eventType"')
    .all() as { eventType: StoredInteractionType; n: number }[];

  const countsByType = { view: 0, open: 0, play: 0, save: 0, hide: 0 };
  let eventCount = 0;
  for (const g of grouped) {
    if (g.eventType in countsByType) {
      countsByType[g.eventType] = g.n;
      eventCount += g.n;
    }
  }

  const affinities = computeFeedAffinities(now);
  const feedIds = Array.from(affinities.keys());
  const topFeeds: TelemetryStats['topFeeds'] = [];
  if (feedIds.length > 0) {
    const rows = db
      .prepare(
        `SELECT "id", "name" FROM "Feed" WHERE "discovery" = 0 AND "id" IN (${feedIds.map(() => '?').join(',')})`,
      )
      .all(...feedIds) as { id: string; name: string }[];
    const seen = new Set<string>();
    for (const row of rows) {
      const entry = affinities.get(row.id);
      if (!entry) continue;
      seen.add(row.id);
      topFeeds.push({
        feedId: row.id,
        feedName: row.name,
        affinity: Math.round(entry.affinity * 1000) / 1000,
        interactions: entry.interactions,
      });
    }
    const savedSlugs = feedIds
      .filter((id) => !seen.has(id))
      .map((id) => ({ id, slug: parseSavedFeedId(id) }))
      .filter((x): x is { id: string; slug: string } => x.slug !== null);
    if (savedSlugs.length > 0) {
      const topicRows = db
        .prepare(`SELECT "slug", "label" FROM "Topic" WHERE "slug" IN (${savedSlugs.map(() => '?').join(',')})`)
        .all(...savedSlugs.map((x) => x.slug)) as { slug: string; label: string }[];
      const labelBySlug = new Map(topicRows.map((t) => [t.slug, t.label]));
      for (const { id, slug } of savedSlugs) {
        const entry = affinities.get(id);
        const label = labelBySlug.get(slug);
        if (!entry || !label) continue;
        topFeeds.push({
          feedId: id,
          feedName: `Saved (${label})`,
          affinity: Math.round(entry.affinity * 1000) / 1000,
          interactions: entry.interactions,
        });
      }
    }
    topFeeds.sort((a, b) => b.affinity - a.affinity || b.interactions - a.interactions || a.feedName.localeCompare(b.feedName));
  }

  return {
    enabled,
    exposureCount,
    eventCount,
    countsByType,
    topFeeds: topFeeds.slice(0, 5),
  };
}
