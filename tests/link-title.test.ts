import { describe, expect, it, vi } from 'vitest';
import { cleanLinkTitle, lookupLinkTitle, parseTitleUrl, readPageTitle } from '../src/lib/link-title';

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
const html = (body: string) => ({ status: 200, type: 'text/html', body });

describe('link title lookup', () => {
  it('prefers social metadata and handles reversed attributes, quotes and entities', () => {
    expect(readPageTitle(`<head><title>Fallback</title><meta content="Rock &amp; Roll's best" property='og:title'></head>`)).toBe("Rock & Roll's best");
    expect(readPageTitle('<head><meta name="twitter:title" content="Article title"><title>Fallback</title></head>')).toBe('Article title');
    expect(readPageTitle('<title> A\n  page &mdash; a blog </title>')).toBe('A page — a blog');
    expect(readPageTitle('<head><script>const s = `<meta property="og:title" content="fake">`</script><title>Real title</title></head>')).toBe('Real title');
    expect(readPageTitle('<html><body>No title</body></html>')).toBeNull();
    expect(cleanLinkTitle('a'.repeat(300))).toHaveLength(200);
  });

  it('looks up an ordinary page title without any music metadata', async () => {
    const request = vi.fn(async () => html('<title>Example article</title>'));
    expect(await lookupLinkTitle('https://example.com/article', { resolve: publicDns, request })).toBe('Example article');
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ href: 'https://example.com/article' }), { address: '93.184.216.34', family: 4 }, expect.any(AbortSignal));
  });

  it('uses YouTube oEmbed for the original video title, including Shorts', async () => {
    const request = vi.fn(async () => ({ status: 200, type: 'application/json', body: JSON.stringify({ title: 'An ordinary video essay' }) }));
    expect(await lookupLinkTitle('https://www.youtube.com/shorts/abcdefghijk', { resolve: publicDns, request })).toBe('An ordinary video essay');
    const target = request.mock.calls[0] as unknown as [URL];
    expect(target[0].hostname).toBe('www.youtube.com');
    expect(target[0].pathname).toBe('/oembed');
    expect(target[0].searchParams.get('url')).toBe('https://www.youtube.com/watch?v=abcdefghijk');
  });

  it.each(['http://localhost/', 'http://127.0.0.1/', 'http://2130706433/', 'http://169.254.169.254/', 'http://10.0.0.1/', 'http://100.100.100.200/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[fdaa::1]/', 'http://[fe80::1]/', 'http://public.example:8080/', 'file:///etc/passwd', 'https://name:password@example.com/'])('does not request unsafe URL %s', async (url) => {
    const request = vi.fn(async () => html('<title>Not safe</title>'));
    expect(await lookupLinkTitle(url, { resolve: publicDns, request })).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects private DNS responses, even alongside a public record', async () => {
    const request = vi.fn(async () => html('<title>Not safe</title>'));
    expect(await lookupLinkTitle('https://public.example/', {
      resolve: async () => [{ address: '93.184.216.34', family: 4 }, { address: '192.168.0.10', family: 4 }], request,
    })).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('checks every redirect before connecting and never follows redirects to private hosts', async () => {
    const request = vi.fn(async () => ({ status: 302, type: 'text/html', body: '', location: 'http://169.254.169.254/' }));
    expect(await lookupLinkTitle('https://example.com/', { resolve: publicDns, request })).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('returns no title for a failed URL or a page without metadata', async () => {
    const request = vi.fn(async () => ({ status: 403, type: 'text/html', body: '<title>Access denied</title>' }));
    expect(await lookupLinkTitle('https://example.com/', { resolve: publicDns, request })).toBeNull();
    expect(await lookupLinkTitle('https://example.com/', { resolve: publicDns, request: async () => html('<body>no title</body>') })).toBeNull();
    expect(parseTitleUrl('https://example.com/article#section')?.href).toBe('https://example.com/article');
  });
});
