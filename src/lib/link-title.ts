import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { extractYouTubeId } from './embed';
import { decodeEntities } from './utils';

const MAX_BYTES = 256 * 1024;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 6000;

// Never let a user-supplied URL reach local services, private networks, or metadata endpoints.
const blocked = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(ip, bits, 'ipv4');
// Allow only global-unicast IPv6; exclude special-purpose, documentation and 6to4 ranges.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [ip, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  blocked.addSubnet(ip, bits, 'ipv6');
}

export function parseTitleUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

type Address = { address: string; family: number };
function isPublicAddress({ address, family }: Address): boolean {
  if (family === 4) return isIP(address) === 4 && !blocked.check(address, 'ipv4');
  return family === 6 && isIP(address) === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

type Page = { status: number; location?: string; type: string; body: string };
type LookupDeps = {
  resolve?: (hostname: string) => Promise<Address[]>;
  request?: (url: URL, address: Address, signal: AbortSignal) => Promise<Page>;
};

async function publicAddress(url: URL, resolve: NonNullable<LookupDeps['resolve']>, signal: AbortSignal): Promise<Address> {
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const family = isIP(host);
  if (!family && (!host.includes('.') || /(?:^|\.)(?:localhost|local|internal)$/i.test(host))) throw new Error('Local host');
  const addresses = family ? [{ address: host, family }] : await Promise.race([
    resolve(host),
    new Promise<never>((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  ]);
  if (!addresses.length || addresses.some((address) => !isPublicAddress(address))) throw new Error('Not a public address');
  return addresses.find((address) => address.family === 4) ?? addresses[0];
}

/** Pin the connection to the checked IP (including on redirects) to prevent DNS rebinding. */
function requestPage(url: URL, address: Address, signal: AbortSignal): Promise<Page> {
  return new Promise((resolve, reject) => {
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = request(url, {
      agent: false,
      family: address.family,
      lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
      signal,
      headers: { Accept: 'text/html, application/xhtml+xml, application/json', 'Accept-Encoding': 'identity', 'User-Agent': 'not-brainrot/1.0' },
    }, (res) => {
      const status = res.statusCode ?? 0;
      const type = res.headers['content-type'] ?? '';
      const location = res.headers.location;
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => {
        const bytes = Buffer.concat(chunks, size);
        const charset = /charset\s*=\s*["']?([^;\s"']+)/i.exec(type)?.[1];
        let body: string;
        try { body = new TextDecoder(charset || 'utf-8').decode(bytes); }
        catch { body = bytes.toString('utf8'); }
        resolve({ status, location, type, body });
      };
      res.on('error', reject);
      if (status < 200 || status >= 300 || (type && !/^(?:text\/html|application\/(?:xhtml\+xml|json))\b/i.test(type))) {
        finish();
        res.destroy();
        return;
      }
      res.on('data', (chunk: Buffer) => {
        const part = chunk.subarray(0, MAX_BYTES - size);
        chunks.push(part);
        size += part.length;
        if (size >= MAX_BYTES) {
          finish();
          res.destroy();
        }
      });
      res.on('end', finish);
    });
    req.on('error', reject);
    req.end();
  });
}

async function fetchPage(raw: string, signal: AbortSignal, deps: LookupDeps): Promise<Page | null> {
  let url = parseTitleUrl(raw);
  for (let i = 0; url && i <= MAX_REDIRECTS; i++) {
    signal.throwIfAborted();
    const address = await publicAddress(url, deps.resolve ?? ((host) => lookup(host, { all: true })), signal);
    const page = await (deps.request ?? requestPage)(url, address, signal);
    if ([301, 302, 303, 307, 308].includes(page.status) && page.location) {
      url = parseTitleUrl(new URL(page.location, url).href);
      continue;
    }
    return page.status >= 200 && page.status < 300 ? page : null;
  }
  return null;
}

export function cleanLinkTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  // Leave a title as plain text; cap it to the existing saved-link schema limit.
  return decodeEntities(raw).replace(/\s+/g, ' ').trim().slice(0, 200).trim() || null;
}

export function readPageTitle(html: string): string | null {
  const head = html.split(/<\/head\s*>|<body\b/i, 1)[0].replace(/<!--[\s\S]*?(?:-->|$)|<script\b[^>]*>[\s\S]*?(?:<\/script\s*>|$)/gi, '');
  const meta = new Map<string, string>();
  for (const tag of head.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = new Map<string, string>();
    for (const m of tag[0].matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attrs.set(m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '');
    }
    const key = (attrs.get('property') ?? attrs.get('name'))?.toLowerCase();
    const value = attrs.get('content');
    if (key && value && !meta.has(key)) meta.set(key, value);
  }
  return cleanLinkTitle(meta.get('og:title')) ?? cleanLinkTitle(meta.get('twitter:title')) ??
    cleanLinkTitle(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1]);
}

/** Metadata lookup only: never create a SavedLink or SavedMusic record. */
export async function lookupLinkTitle(raw: string, deps: LookupDeps = {}): Promise<string | null> {
  const url = parseTitleUrl(raw);
  if (!url) return null;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const videoId = extractYouTubeId(url.href);
  if (videoId) {
    try {
      const video = `https://www.youtube.com/watch?v=${videoId}`;
      const page = await fetchPage(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(video)}`, signal, deps);
      const title = page && cleanLinkTitle(JSON.parse(page.body)?.title);
      if (title) return title;
    } catch { /* Fall back to the linked page, within the same timeout. */ }
  }
  try {
    const page = await fetchPage(url.href, signal, deps);
    return page && readPageTitle(page.body);
  } catch {
    return null;
  }
}
