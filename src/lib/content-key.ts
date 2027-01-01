import { isSavedFeedUrl, LOCAL_FEED_PREFIX } from './constants';
import { extractRedditPost, extractYouTubeId } from './embed';

const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'mc_cid',
  'mc_eid',
  'ref',
  'ref_src',
  'ref_url',
  'igshid',
  'yclid',
  'spm',
]);

const MAX_KEY_LENGTH = 500;

function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith('utm_') || TRACKING_PARAMS.has(lower);
}

/** Canonicalize an http(s) URL by stripping tracking params, hash, www., and trailing slashes. */
export function canonicalizeUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const port = url.port && !((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443'))
    ? `:${url.port}`
    : '';
  let pathname = url.pathname.replace(/\/+$/, '');
  if (!pathname) pathname = '/';

  const kept: [string, string][] = [];
  for (const [k, v] of url.searchParams.entries()) {
    if (!isTrackingParam(k)) kept.push([k, v]);
  }
  kept.sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const query = kept.length > 0 ? `?${new URLSearchParams(kept).toString()}` : '';
  return `${url.protocol}//${host}${port}${pathname}${query}`;
}

export interface ContentKeyInput {
  link: string;
  feedId?: string | null;
  feedUrl?: string | null;
  guid?: string | null;
}

/**
 * Durable identifier for a piece of content across feed refreshes and between client and server hooks.
 * Priority: YouTube video ID → Reddit post ID → local feed guid → canonicalized URL → feed/guid fallback.
 */
export function computeContentKey(input: ContentKeyInput): string {
  const link = input.link.trim();

  // Saved feed cards track exposure independently from the original feed item's save event,
  // including for YouTube/Reddit URLs, so pass cooldown applies just like a regular feed.
  if (isSavedFeedUrl(input.feedUrl) && input.guid) {
    return `saved:${input.guid}`.slice(0, MAX_KEY_LENGTH);
  }

  const ytId = extractYouTubeId(link);
  if (ytId) return `yt:${ytId}`;

  const reddit = extractRedditPost(link);
  if (reddit) return `reddit:${reddit.postId.toLowerCase()}`;

  if (input.feedUrl?.startsWith(LOCAL_FEED_PREFIX) && input.guid) {
    return `local:${input.feedId ?? ''}:${input.guid}`.slice(0, MAX_KEY_LENGTH);
  }

  const canonical = canonicalizeUrl(link);
  if (canonical) return `url:${canonical}`.slice(0, MAX_KEY_LENGTH);

  if (input.feedId && input.guid) {
    return `item:${input.feedId}:${input.guid}`.slice(0, MAX_KEY_LENGTH);
  }

  return `raw:${link}`.slice(0, MAX_KEY_LENGTH);
}
