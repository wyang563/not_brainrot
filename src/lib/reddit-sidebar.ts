import { getDb } from '../db';
import { redlibUrl } from '../redlib';
import { defaultPageFetcher, parseSubredditFeedUrl, type PageFetcher } from './reddit-feeds';
import { decodeEntities } from './utils';

interface Related {
  toSub: string;
  displayName: string;
  members: number | null;
  listTitle: string;
}

export interface Sidebar {
  subscribers: number | null;
  nsfw: boolean;
  related: Related[];
}

export const RELATED_TITLE = /related|similar|sister|recommended|friends|adjacent/i;

function members(count?: string): number | null {
  const n = Number(count?.replaceAll(',', ''));
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** Redlib gates adult communities before rendering the filtered sidebar when show_nsfw is off. */
export function parseSidebar(html: string, sub: string): Sidebar | null {
  if (html.includes('id="nsfw_landing"')) return { subscribers: null, nsfw: true, related: [] };
  const aside = /<aside\b[^>]*>([\s\S]*?)<\/aside>/.exec(html)?.[1];
  if (!aside || /id="sub_name">r\/(\w+)<\/p>/.exec(aside)?.[1].toLowerCase() !== sub.toLowerCase()) return null;
  const subscribers = members(/<label>Members<\/label>\s*<div title="([\d,]+)"/.exec(aside)?.[1]);
  if (!subscribers) return null; // Redlib can render a placeholder when about fails.
  const related = new Map<string, Related>();
  // A widget may have two lists: the second is inside the folded "Show more" details.
  for (const widget of aside.split(/<(?:details|div) class="widget"/).slice(1)) {
    const title = /<summary class="widget_title">([^<]*)<\/summary>/.exec(widget)?.[1];
    for (const list of widget.matchAll(/<ul class="widget_communities">([\s\S]*?)<\/ul>/g)) {
      const listTitle = decodeEntities(title ?? '').trim();
      for (const li of list[1].matchAll(/<li>([\s\S]*?)<\/li>/g)) {
        const displayName = /href="\/r\/(\w{2,21})\/?"/.exec(li[1])?.[1];
        if (!displayName) continue;
        const toSub = displayName.toLowerCase();
        if (toSub === sub.toLowerCase()) continue;
        const count = members(/class="widget_members" title="([\d,]+) members"/.exec(li[1])?.[1]);
        const old = related.get(toSub);
        if (!old || (!RELATED_TITLE.test(old.listTitle) && RELATED_TITLE.test(listTitle))) {
          related.set(toSub, { toSub, displayName, members: count ?? old?.members ?? null, listTitle });
        }
      }
    }
  }
  return { subscribers, nsfw: false, related: [...related.values()] };
}

export class SidebarUnavailable extends Error {}

export async function fetchSidebar(sub: string, page: PageFetcher = defaultPageFetcher): Promise<Sidebar> {
  const base = redlibUrl();
  if (!base || !/^\w{2,21}$/.test(sub)) throw new SidebarUnavailable('Cannot fetch subreddit sidebar');
  try {
    const html = await page(`${base}/r/${sub}/hot`, `filters=${sub}; show_nsfw=off; hide_sidebar_and_summary=off`);
    const sidebar = parseSidebar(html, sub);
    if (sidebar) return sidebar;
  } catch (cause) {
    throw new SidebarUnavailable('Could not load subreddit details.', { cause });
  }
  throw new SidebarUnavailable('Missing subreddit details.');
}

/** Only on explicit subscription. Null scan timestamps do not enqueue work. */
export async function scanFollowedSubreddit(feedId: string, page?: PageFetcher): Promise<void> {
  const db = getDb();
  const lookup = db.prepare(`SELECT url FROM Feed WHERE id = ? AND sourceKind = 'REDDIT' AND discovery = 0`);
  const feed = lookup.get(feedId) as { url: string } | undefined;
  const sub = feed && parseSubredditFeedUrl(feed.url)?.subreddit;
  if (!sub || sub === 'all' || sub === 'popular' || !redlibUrl()) return;
  try {
    const sidebar = await fetchSidebar(sub, page);
    if (sidebar.nsfw) return;
    db.transaction(() => {
      if ((lookup.get(feedId) as { url: string } | undefined)?.url !== feed.url) return;
      const now = Date.now();
      db.prepare('DELETE FROM RelatedSubreddit WHERE fromSub = ?').run(sub);
      const insert = db.prepare(`INSERT INTO RelatedSubreddit (fromSub, toSub, displayName, members, listTitle, scannedAt)
        VALUES (?, ?, ?, ?, ?, ?)`);
      for (const row of sidebar.related) insert.run(sub, row.toSub, row.displayName, row.members, row.listTitle, now);
      db.prepare('UPDATE Feed SET subscribers = ?, relatedScannedAt = ? WHERE id = ?').run(sidebar.subscribers, now, feedId);
    })();
  } catch (err) {
    console.error(`[reddit-sidebar] scan failed for r/${sub}`, err);
  }
}
