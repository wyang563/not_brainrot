import { getDb, toDate } from '../../db';
import { LISTENBRAINZ_FRESH_RELEASES_ITEMS } from '../constants';
import type { MusicMedia } from '../types';
import { coverArtUrl, releaseGroupUrl, type FetchLike } from './listenbrainz-recs';
import type { LocalFeedContext, LocalFeedItemInput } from './registry';

const LB_API_BASE = 'https://api.listenbrainz.org/1';
const USER_AGENT = 'not-brainrot/1.0 (https://github.com/not-brainrot)';
const FETCH_TIMEOUT_MS = 15_000;

const FRESH_RELEASES_DAYS = 90;
const RESERVED_UPCOMING_SLOTS = 3;
const ALLOWED_PRIMARY_TYPES = new Set(['Album', 'EP']);
const EXCLUDED_SECONDARY_TYPES = new Set(['Compilation', 'Live', 'Remix', 'DJ-mix']);

export interface ListenBrainzFreshReleasesOptions {
  fetchFn?: FetchLike;
  days?: number;
}

interface RawFreshRelease {
  artist_credit_name?: string | null;
  artist_mbids?: string[] | null;
  caa_id?: number | null;
  caa_release_mbid?: string | null;
  confidence?: number | null;
  release_date?: string | null;
  release_group_mbid?: string | null;
  release_group_primary_type?: string | null;
  release_group_secondary_type?: string | string[] | null;
  release_mbid?: string | null;
  release_name?: string | null;
  release_tags?: Array<string | { tag?: string | null }> | null;
}

interface NormalizedFreshRelease {
  releaseGroupMbid: string;
  artistMbid: string;
  artistName: string;
  title: string;
  primaryType: string;
  releaseDate: string | null;
  releaseTimestampMs: number | null;
  caaId: number | null;
  caaReleaseMbid: string | null;
  confidence: number;
  tags: string[];
}

function parseReleaseDateUtc(raw: string | null | undefined): { isoDate: string; timestampMs: number } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (full) {
    const y = Number(full[1]);
    const m = Number(full[2]);
    const d = Number(full[3]);
    const ms = Date.UTC(y, m - 1, d);
    const check = new Date(ms);
    if (check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d) {
      return { isoDate: trimmed, timestampMs: ms };
    }
    return null;
  }
  const ym = /^(\d{4})-(\d{2})$/.exec(trimmed);
  if (ym) {
    const y = Number(ym[1]);
    const m = Number(ym[2]);
    if (m >= 1 && m <= 12) return { isoDate: trimmed, timestampMs: Date.UTC(y, m - 1, 1) };
    return null;
  }
  const yr = /^(\d{4})$/.exec(trimmed);
  if (yr) {
    return { isoDate: trimmed, timestampMs: Date.UTC(Number(yr[1]), 0, 1) };
  }
  return null;
}

function hasExcludedSecondaryType(raw: string | string[] | null | undefined): boolean {
  if (!raw) return false;
  const parts = Array.isArray(raw) ? raw : raw.split(/[+,]/);
  return parts.some((p) => EXCLUDED_SECONDARY_TYPES.has(p.trim()));
}

function extractReleaseTags(raw: RawFreshRelease['release_tags']): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const tag = (typeof entry === 'string' ? entry : entry?.tag ?? '').trim();
    const key = tag.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= 3) break;
  }
  return out;
}

function loadExcludedUrls(): Set<string> {
  const rows = getDb()
    .prepare('SELECT "url" FROM "SavedLink" UNION SELECT "url" FROM "HiddenLink"')
    .all() as Array<{ url: string }>;
  return new Set(rows.map((r) => r.url));
}

function loadExistingPublishedAt(feedId: string): Map<string, number> {
  const rows = getDb()
    .prepare('SELECT "guid", "publishedAt" FROM "FeedItem" WHERE "feedId" = ?')
    .all(feedId) as Array<{ guid: string; publishedAt: number }>;
  const map = new Map<string, number>();
  for (const row of rows) {
    const ms = toDate(row.publishedAt).getTime();
    if (Number.isFinite(ms)) map.set(row.guid, ms);
  }
  return map;
}

function releaseStatus(release: NormalizedFreshRelease, todayIso: string): 'past' | 'today' | 'upcoming' {
  if (!release.releaseDate) return 'past';
  if (release.releaseDate.length === 10) {
    if (release.releaseDate > todayIso) return 'upcoming';
    if (release.releaseDate === todayIso) return 'today';
    return 'past';
  }
  if (release.releaseTimestampMs !== null) {
    const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
    if (release.releaseTimestampMs > todayMs) return 'upcoming';
  }
  return 'past';
}

function formatReason(status: 'past' | 'today' | 'upcoming', primaryType: string): string {
  if (status === 'upcoming') return `Upcoming ${primaryType}`;
  if (status === 'today') return `Out today · ${primaryType}`;
  return `New ${primaryType}`;
}

function formatSummary(release: NormalizedFreshRelease, reason: string): string {
  return [reason, release.tags.join(', ') || null, release.releaseDate].filter(Boolean).join(' | ');
}

export function createListenBrainzFreshReleasesProvider(options: ListenBrainzFreshReleasesOptions = {}) {
  const fetchFn: FetchLike = options.fetchFn ?? ((input, init) => fetch(input, init));
  const days = Math.max(1, Math.min(90, options.days ?? FRESH_RELEASES_DAYS));

  return async function listenbrainzFreshReleasesProvider(
    context: LocalFeedContext,
  ): Promise<LocalFeedItemInput[]> {
    const user = (process.env.LISTENBRAINZ_USER ?? '').trim();
    if (!user) {
      throw new Error('LISTENBRAINZ_USER is not set');
    }
    const token = (process.env.LISTENBRAINZ_TOKEN ?? '').trim();

    const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
    if (token) headers.Authorization = `Token ${token}`;

    const url = `${LB_API_BASE}/user/${encodeURIComponent(user)}/fresh_releases?past=true&future=true&days=${days}&sort=release_date`;
    const res = await fetchFn(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (res.status === 204 || res.status === 404) return [];
    if (!res.ok) {
      throw new Error(`ListenBrainz fresh_releases request failed (${res.status})`);
    }

    let data: { payload?: { releases?: RawFreshRelease[] } } | null = null;
    try {
      data = (await res.json()) as { payload?: { releases?: RawFreshRelease[] } };
    } catch {
      throw new Error('ListenBrainz fresh_releases returned a non-JSON response');
    }

    const rawReleases = data?.payload?.releases ?? [];
    if (rawReleases.length === 0) return [];

    const excludedUrls = loadExcludedUrls();
    const existingPublishedAt = loadExistingPublishedAt(context.feed.id);

    // Filter to Album/EP studio releases and deduplicate by release_group_mbid.
    const byRg = new Map<string, NormalizedFreshRelease>();
    for (const raw of rawReleases) {
      const rgMbid = raw.release_group_mbid?.trim();
      const title = raw.release_name?.trim();
      const artistName = raw.artist_credit_name?.trim();
      const primaryType = raw.release_group_primary_type?.trim() ?? '';
      if (!rgMbid || !title || !artistName) continue;
      if (!ALLOWED_PRIMARY_TYPES.has(primaryType)) continue;
      if (hasExcludedSecondaryType(raw.release_group_secondary_type)) continue;
      if (excludedUrls.has(releaseGroupUrl(rgMbid))) continue;

      const parsedDate = parseReleaseDateUtc(raw.release_date);
      const normalized: NormalizedFreshRelease = {
        releaseGroupMbid: rgMbid,
        artistMbid: raw.artist_mbids?.[0]?.trim() ?? '',
        artistName,
        title,
        primaryType,
        releaseDate: parsedDate?.isoDate ?? null,
        releaseTimestampMs: parsedDate?.timestampMs ?? null,
        caaId: raw.caa_id ?? null,
        caaReleaseMbid: raw.caa_release_mbid ?? raw.release_mbid ?? null,
        confidence: Number(raw.confidence ?? 0),
        tags: extractReleaseTags(raw.release_tags),
      };

      const prev = byRg.get(rgMbid);
      if (!prev) {
        byRg.set(rgMbid, normalized);
      } else {
        const prevHasCover = Boolean(prev.caaId);
        const curHasCover = Boolean(normalized.caaId);
        if ((curHasCover && !prevHasCover) || (curHasCover === prevHasCover && normalized.confidence > prev.confidence)) {
          byRg.set(rgMbid, normalized);
        }
      }
    }

    const nowMs = context.now.getTime();
    const todayIso = context.now.toISOString().slice(0, 10);
    const released: Array<{ release: NormalizedFreshRelease; status: 'past' | 'today' }> = [];
    const upcoming: NormalizedFreshRelease[] = [];

    for (const release of byRg.values()) {
      const status = releaseStatus(release, todayIso);
      if (status === 'upcoming') upcoming.push(release);
      else released.push({ release, status });
    }

    // Released albums: newest release date first, tie-broken by confidence.
    released.sort((a, b) => {
      const dateDiff = (b.release.releaseTimestampMs ?? 0) - (a.release.releaseTimestampMs ?? 0);
      if (dateDiff !== 0) return dateDiff;
      return b.release.confidence - a.release.confidence;
    });

    // Upcoming albums: soonest release date first, tie-broken by confidence.
    upcoming.sort((a, b) => {
      const dateDiff = (a.releaseTimestampMs ?? Number.MAX_SAFE_INTEGER) - (b.releaseTimestampMs ?? Number.MAX_SAFE_INTEGER);
      if (dateDiff !== 0) return dateDiff;
      return b.confidence - a.confidence;
    });

    // Put released albums first (playable now), reserving up to RESERVED_UPCOMING_SLOTS for upcoming drops.
    const upcomingCap = Math.min(upcoming.length, RESERVED_UPCOMING_SLOTS);
    const releasedLimit = Math.max(0, LISTENBRAINZ_FRESH_RELEASES_ITEMS - upcomingCap);
    const pickedReleased = released.slice(0, releasedLimit);
    const remainingSlots = Math.max(0, LISTENBRAINZ_FRESH_RELEASES_ITEMS - pickedReleased.length);
    const pickedUpcoming = upcoming.slice(0, remainingSlots);

    const ordered: Array<{ release: NormalizedFreshRelease; status: 'past' | 'today' | 'upcoming' }> = [
      ...pickedReleased,
      ...pickedUpcoming.map((release) => ({ release, status: 'upcoming' as const })),
    ];

    return ordered.map(({ release, status }, index) => {
      const guid = `lb-rg-${release.releaseGroupMbid}`;
      const reason = formatReason(status, release.primaryType);
      const media: MusicMedia = {
        kind: 'music',
        releaseGroupMbid: release.releaseGroupMbid,
        artistMbid: release.artistMbid,
        releaseDate: release.releaseDate,
        coverUrl: coverArtUrl({
          mbid: release.releaseGroupMbid,
          caaId: release.caaId,
          caaReleaseMbid: release.caaReleaseMbid,
        }),
        reason,
        source: 'fresh_release',
        tags: release.tags,
      };

      let publishedAt: Date;
      if (status === 'upcoming') {
        const priorMs = existingPublishedAt.get(guid);
        publishedAt = priorMs !== undefined ? new Date(Math.min(priorMs, nowMs)) : context.now;
      } else if (release.releaseTimestampMs !== null) {
        publishedAt = new Date(Math.min(release.releaseTimestampMs, nowMs));
      } else {
        publishedAt = context.now;
      }

      return {
        guid,
        title: release.title,
        link: releaseGroupUrl(release.releaseGroupMbid),
        summary: formatSummary(release, reason),
        author: release.artistName,
        publishedAt,
        sourceRank: index,
        media: JSON.stringify(media),
      };
    });
  };
}

export const listenbrainzFreshReleasesProvider = createListenBrainzFreshReleasesProvider();
