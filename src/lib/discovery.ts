import { bool, cuid, getDb } from '../db';
import { DEFAULT_TRIAL_COUNT, DISCOVER_SHARE, DISCOVERY_HISTORY_DAYS, TRIAL_DAYS } from './constants';
import { extractRedditPost } from './embed';
import { parseSubredditFeedUrl, subredditFeedUrl, type PageFetcher } from './reddit-feeds';
import { fetchSidebar, RELATED_TITLE } from './reddit-sidebar';
import type { DiscoverySettings } from './validations';

const DAY = 86_400_000;
const MIN_MEMBERS = 2000;

export interface Candidate {
  sub: string;
  displayName: string;
  members: number;
  via: string[];
  topic: string;
  score: number;
}

export interface Trial {
  feedId: string;
  sub: string;
  name: string;
  via: string[];
  startedAt: number;
  daysLeft: number;
  saves: number;
  hides: number;
}

export class DiscoveryConflict extends Error {}

export function readDiscoverySettings(): DiscoverySettings {
  const row = getDb().prepare('SELECT enabled, share, breadth FROM DiscoverySettings WHERE id=1').get() as
    | { enabled: number; share: number; breadth: number }
    | undefined;
  if (row) return { ...row, enabled: bool(row.enabled) };
  const value = process.env.DISCOVER_SHARE?.trim();
  const fraction = value ? Number(value) : DISCOVER_SHARE;
  const share = Math.round(100 * (fraction >= 0 && fraction <= 1 ? fraction : DISCOVER_SHARE));
  return { enabled: share > 0, share, breadth: DEFAULT_TRIAL_COUNT };
}

export function saveDiscoverySettings({ enabled, share, breadth }: DiscoverySettings): void {
  const db = getDb();
  db.transaction(() => {
    db.prepare(`INSERT INTO DiscoverySettings (id, enabled, share, breadth) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, share=excluded.share, breadth=excluded.breadth`)
      .run(enabled && share > 0 ? 1 : 0, share, breadth);
    const trials = listTrials(Date.now());
    trials.sort((a, b) => b.saves - a.saves || a.startedAt - b.startedAt || a.feedId.localeCompare(b.feedId));
    for (const trial of trials.slice(breadth)) finishTrial(trial.feedId, 'release');
  })();
}

/** Count a Reddit post once even if saved twice, its slug changed, or FeedItem has been pruned. */
function postCounts(kind: 'save' | 'hide', since: Map<string, number>): Map<string, number> {
  if (!since.size) return new Map();
  const [table, column] = kind === 'save' ? ['SavedLink', 'savedAt'] : ['HiddenLink', 'hiddenAt'];
  const rows = getDb().prepare(`SELECT url, ${column} AS at FROM ${table} WHERE ${column} >= ? AND url LIKE '%/comments/%'`)
    .iterate(Math.min(...since.values())) as Iterable<{ url: string; at: number }>;
  const posts = new Map<string, Set<string>>();
  for (const row of rows) {
    const post = extractRedditPost(row.url);
    if (!post) continue;
    const sub = post.subreddit.toLowerCase();
    if (row.at < (since.get(sub) ?? Infinity)) continue;
    const ids = posts.get(sub) ?? new Set<string>();
    ids.add(post.postId);
    posts.set(sub, ids);
  }
  return new Map([...posts].map(([sub, ids]) => [sub, ids.size]));
}

interface Edge {
  fromSub: string;
  toSub: string;
  displayName: string;
  members: number | null;
  listTitle: string;
}

/** One source vote per subreddit, even with more than one configured listing sort. */
function graph() {
  const db = getDb();
  const feeds = db.prepare(`SELECT f.url, f.isActive, MIN(ft.topicSlug) AS topic FROM Feed f
    LEFT JOIN FeedTopic ft ON ft.feedId=f.id WHERE f.sourceKind='REDDIT' AND f.discovery=0 GROUP BY f.id`)
    .all() as { url: string; isActive: number; topic: string | null }[];
  const followed = new Set<string>();
  const topics = new Map<string, string>();
  for (const feed of feeds) {
    const sub = parseSubredditFeedUrl(feed.url)?.subreddit;
    if (!sub) continue;
    followed.add(sub);
    const current = topics.get(sub);
    if (feed.isActive && feed.topic && (!current || feed.topic < current)) topics.set(sub, feed.topic);
  }
  const edges = new Map<string, Edge[]>();
  for (const row of db.prepare('SELECT * FROM RelatedSubreddit').iterate() as Iterable<Edge>) {
    if (!topics.has(row.fromSub) || row.fromSub === row.toSub || followed.has(row.toSub)) continue;
    const sources = edges.get(row.toSub) ?? [];
    sources.push(row);
    edges.set(row.toSub, sources);
  }
  return { topics, edges };
}

export function listCandidates(now: number): Candidate[] {
  const { topics, edges } = graph();
  if (!edges.size) return [];
  const cutoff = now - DISCOVERY_HISTORY_DAYS * DAY;
  const excluded = getDb().prepare(`SELECT sub FROM SubredditCandidate WHERE status != 'PASSED' OR decidedAt > ?`)
    .all(cutoff) as { sub: string }[];
  for (const { sub } of excluded) edges.delete(sub);
  const saves = postCounts('save', new Map([...topics.keys()].map((sub) => [sub, cutoff])));
  const candidates: Candidate[] = [];
  for (const [sub, sources] of edges) {
    if (/swap|market|exchange|sales|circlejerk|^(all|popular|random|randnsfw)$/i.test(sub)) continue;
    const members = Math.max(...sources.map((e) => e.members ?? 0));
    if (members < MIN_MEMBERS) continue;
    const votes = new Map<string, number>();
    const weights = sources.map(({ fromSub, listTitle }) => {
      const topic = topics.get(fromSub)!;
      votes.set(topic, (votes.get(topic) ?? 0) + 1);
      const weight = (RELATED_TITLE.test(listTitle) ? 1 : 0.5) * (1 + Math.log1p(saves.get(fromSub) ?? 0));
      return { fromSub, weight };
    });
    weights.sort((a, b) => b.weight - a.weight || a.fromSub.localeCompare(b.fromSub));
    const topic = [...votes].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0][0];
    candidates.push({ sub, displayName: sources[0].displayName, members, topic,
      via: weights.map((w) => w.fromSub), score: weights.reduce((sum, w) => sum + w.weight, 0) });
  }
  return candidates.sort((a, b) => b.score - a.score || a.sub.localeCompare(b.sub));
}

export function drawCandidates(pool: Candidate[], count: number, random = Math.random): Candidate[] {
  return pool.map((candidate) => ({ candidate, key: random() ** (1 / candidate.score) }))
    .sort((a, b) => b.key - a.key || a.candidate.sub.localeCompare(b.candidate.sub))
    .slice(0, Math.max(0, count)).map(({ candidate }) => candidate);
}

export function listTrials(now: number): Trial[] {
  const rows = getDb().prepare(`SELECT id, url, name, createdAt FROM Feed WHERE discovery=1 ORDER BY createdAt, id`)
    .all() as { id: string; url: string; name: string; createdAt: number }[];
  if (!rows.length) return [];
  const { edges } = graph();
  const trials = rows.map((row) => {
    const sub = parseSubredditFeedUrl(row.url)!.subreddit;
    const daysLeft = Math.max(0, Math.ceil((row.createdAt + TRIAL_DAYS * DAY - now) / DAY));
    return { sub, feedId: row.id, name: row.name, startedAt: row.createdAt, daysLeft,
      via: (edges.get(sub) ?? []).map((e) => e.fromSub).sort() };
  });
  const since = new Map(trials.map((trial) => [trial.sub, trial.startedAt]));
  const saves = postCounts('save', since);
  const hides = postCounts('hide', since);
  return trials.map((t) => ({ ...t, saves: saves.get(t.sub) ?? 0, hides: hides.get(t.sub) ?? 0 }));
}

function decide(sub: string, status: 'TRIAL' | 'BLOCKED' | 'PASSED', now: number): void {
  getDb().prepare(`INSERT INTO SubredditCandidate (sub, status, decidedAt) VALUES (?, ?, ?)
    ON CONFLICT(sub) DO UPDATE SET status=excluded.status, decidedAt=excluded.decidedAt`).run(sub, status, now);
}

function eligible(sub: string, now: number): Candidate {
  const candidate = listCandidates(now).find((c) => c.sub === sub);
  if (!candidate) throw new DiscoveryConflict('This suggestion is no longer available.');
  return candidate;
}

export function freeTrialSlots(): number {
  const { enabled, breadth } = readDiscoverySettings();
  if (!enabled) return 0;
  const { n } = getDb().prepare('SELECT COUNT(*) AS n FROM Feed WHERE discovery=1').get() as { n: number };
  return Math.max(0, breadth - n);
}

function checkSlot(): void {
  if (!freeTrialSlots()) throw new DiscoveryConflict('Enable discovery or free a trial slot first.');
}

/** Validate before allocating a slot. Never import the trial's own recommendations here. */
export async function startTrial(sub: string, page?: PageFetcher): Promise<string> {
  checkSlot();
  eligible(sub, Date.now());
  const sidebar = await fetchSidebar(sub, page);
  const db = getDb();
  const id = db.transaction(() => {
    checkSlot();
    const now = Date.now();
    const candidate = eligible(sub, now);
    if (sidebar.nsfw || !sidebar.subscribers || sidebar.subscribers < MIN_MEMBERS) {
      decide(sub, 'PASSED', now);
      return null;
    }
    const id = cuid();
    const url = subredditFeedUrl({ subreddit: sub, sort: 'hot' });
    db.prepare(`INSERT INTO Feed (id, name, url, sourceKind, discovery, subscribers, createdAt, updatedAt)
      VALUES (?, ?, ?, 'REDDIT', 1, ?, ?, ?)`)
      .run(id, `r/${candidate.displayName}`, url, sidebar.subscribers, now, now);
    db.prepare('INSERT INTO FeedTopic (feedId, topicSlug) VALUES (?, ?)').run(id, candidate.topic);
    decide(sub, 'TRIAL', now);
    return id;
  })();
  if (!id) throw new DiscoveryConflict('This community is not eligible for discovery.');
  return id;
}

/** Release drops an excess trial without voting against it. Follow keeps the feed and its posts. */
export function finishTrial(feedId: string, action: 'follow' | 'pass' | 'block' | 'release'): string {
  const db = getDb();
  return db.transaction(() => {
    const row = db.prepare('SELECT url FROM Feed WHERE id=? AND discovery=1').get(feedId) as { url: string } | undefined;
    if (!row) throw new DiscoveryConflict('This trial has already ended.');
    const sub = parseSubredditFeedUrl(row.url)!.subreddit;
    const now = Date.now();
    if (action === 'follow') {
      db.prepare('UPDATE Feed SET discovery=0, emptyStreak=0, updatedAt=? WHERE id=?').run(now, feedId);
    } else {
      db.prepare('DELETE FROM Feed WHERE id=?').run(feedId);
    }
    if (action === 'pass' || action === 'block') decide(sub, action === 'pass' ? 'PASSED' : 'BLOCKED', now);
    else db.prepare('DELETE FROM SubredditCandidate WHERE sub=?').run(sub);
    return sub;
  })();
}

export function blockCandidate(sub: string): void {
  const now = Date.now();
  eligible(sub, now);
  decide(sub, 'BLOCKED', now);
}

export function reconcileTrials(now: number): void {
  if (!readDiscoverySettings().enabled) return;
  for (const trial of listTrials(now)) {
    if (trial.hides >= 3 || (!trial.saves && !trial.daysLeft)) finishTrial(trial.feedId, 'pass');
  }
}
