const ARCHIVE_URL_RE =
  /https?:\/\/archive\.(?:is|ph|today|li|vn|fo|md|ec|hn)\/([a-zA-Z0-9]{5,6})(?![a-zA-Z0-9])/g;

const RESERVED_CODES = new Set([
  'submit',
  'search',
  'newest',
  'oldest',
  'latest',
  'today',
  'lately',
  'random',
  'offset',
  'signup',
  'login',
  'logout',
  'about',
  'terms',
  'legal',
  'abuse',
  'index',
  'report',
  'browse',
  'source',
  'status',
  'donate',
  'prices',
  'forgot',
  'reset',
]);

function looksLikeSnapshotCode(code: string): boolean {
  const hasDigit = /\d/.test(code);
  const hasUpper = /[A-Z]/.test(code);
  const hasLower = /[a-z]/.test(code);
  return hasDigit || (hasUpper && hasLower);
}

const ARCHIVE_FETCH_TIMEOUT_MS = 10_000;
const ARCHIVE_FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml',
};

export function cleanUrl(input: string): string {
  const u = new URL(input);
  u.search = '';
  u.hash = '';
  return u.toString();
}

export function findArchiveSnapshot(html: string): string | null {
  for (const match of html.matchAll(ARCHIVE_URL_RE)) {
    const code = match[1];
    if (RESERVED_CODES.has(code.toLowerCase())) continue;
    if (!looksLikeSnapshotCode(code)) continue;
    return match[0];
  }
  return null;
}

const BLOCKED_PAGE_MAX_LENGTH = 5000;

export function isArchiveBlockedPage(html: string): boolean {
  if (html.length > BLOCKED_PAGE_MAX_LENGTH) return false;
  const lower = html.toLowerCase();
  const hasJsPrompt =
    lower.includes('enable javascript') || lower.includes('enable js');
  const hasAdBlockerPrompt =
    lower.includes('ad blocker') || lower.includes('adblocker');
  return hasJsPrompt && hasAdBlockerPrompt;
}

export type ArchiveFetcher = (url: string) => Promise<string>;

export const defaultArchiveFetcher: ArchiveFetcher = async (url) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ARCHIVE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: ARCHIVE_FETCH_HEADERS,
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Status code ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
};

export type ResolvedArchive = {
  archiveUrl: string;
  source: 'archive' | 'original';
};

const ARCHIVE_HOSTS = ['archive.is', 'archive.ph'] as const;

export async function resolveArchiveUrl(
  originalUrl: string,
  opts: { fetcher?: ArchiveFetcher } = {},
): Promise<ResolvedArchive> {
  const fetcher = opts.fetcher ?? defaultArchiveFetcher;
  const cleaned = cleanUrl(originalUrl);
  for (const host of ARCHIVE_HOSTS) {
    try {
      const html = await fetcher(`https://${host}/${cleaned}`);
      const found = findArchiveSnapshot(html);
      if (!found) continue;
      const snapshotHtml = await fetcher(found);
      if (isArchiveBlockedPage(snapshotHtml)) continue;
      return { archiveUrl: found, source: 'archive' };
    } catch {
      // try next host
    }
  }
  return { archiveUrl: originalUrl, source: 'original' };
}
