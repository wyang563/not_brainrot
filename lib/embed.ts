export type EmbedKind = 'youtube' | null;

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);

function parseUrl(link: string): URL | null {
  try {
    return new URL(link);
  } catch {
    return null;
  }
}

export function detectEmbedKind(link: string): EmbedKind {
  const url = parseUrl(link);
  if (!url) return null;
  if (YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return 'youtube';
  return null;
}

const VALID_ID = /^[A-Za-z0-9_-]{11}$/;

export function extractYouTubeId(link: string): string | null {
  const url = parseUrl(link);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;

  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0] ?? '';
    return VALID_ID.test(id) ? id : null;
  }

  const v = url.searchParams.get('v');
  if (v && VALID_ID.test(v)) return v;

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length >= 2 && (segments[0] === 'shorts' || segments[0] === 'embed' || segments[0] === 'live')) {
    const id = segments[1];
    if (VALID_ID.test(id)) return id;
  }

  return null;
}
