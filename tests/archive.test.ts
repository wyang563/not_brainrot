import { describe, it, expect } from 'vitest';
import {
  cleanUrl,
  findArchiveSnapshot,
  isArchiveBlockedPage,
  resolveArchiveUrl,
} from '@/lib/archive';

describe('cleanUrl', () => {
  it('strips query string', () => {
    expect(cleanUrl('https://example.com/a?utm=1&x=2')).toBe('https://example.com/a');
  });

  it('strips fragment', () => {
    expect(cleanUrl('https://example.com/a#section')).toBe('https://example.com/a');
  });

  it('strips query and fragment together', () => {
    expect(cleanUrl('https://example.com/a/b?x=1#y')).toBe('https://example.com/a/b');
  });

  it('preserves path', () => {
    expect(cleanUrl('https://example.com/one/two/three')).toBe(
      'https://example.com/one/two/three',
    );
  });
});

describe('findArchiveSnapshot', () => {
  it('returns first matching snapshot URL', () => {
    const html = '<a href="https://archive.is/aB3xY">snap</a>';
    expect(findArchiveSnapshot(html)).toBe('https://archive.is/aB3xY');
  });

  it('matches archive.ph and archive.today domains', () => {
    expect(findArchiveSnapshot('x https://archive.ph/q7k2m y')).toBe(
      'https://archive.ph/q7k2m',
    );
    expect(findArchiveSnapshot('x https://archive.today/abc12 y')).toBe(
      'https://archive.today/abc12',
    );
  });

  it('skips reserved paths (submit, newest, latest, etc.)', () => {
    const html = `
      <a href="https://archive.is/submit">submit</a>
      <a href="https://archive.is/newest">newest</a>
      <a href="https://archive.is/aB3xY">real snapshot</a>
    `;
    expect(findArchiveSnapshot(html)).toBe('https://archive.is/aB3xY');
  });

  it('skips the search nav link that appears before snapshots', () => {
    const html = `
      <nav>
        <a href="https://archive.is/submit">Submit</a>
        <a href="https://archive.is/search">Search</a>
        <a href="https://archive.is/about">About</a>
      </nav>
      <div class="results">
        <a href="https://archive.ph/Wn9X1">snapshot</a>
      </div>
    `;
    expect(findArchiveSnapshot(html)).toBe('https://archive.ph/Wn9X1');
  });

  it('rejects all-lowercase English-word codes even if not in blocklist', () => {
    expect(findArchiveSnapshot('https://archive.is/simple')).toBeNull();
    expect(findArchiveSnapshot('https://archive.is/foobar')).toBeNull();
  });

  it('accepts snapshots with mixed case but no digits', () => {
    expect(findArchiveSnapshot('https://archive.is/aBcDe')).toBe(
      'https://archive.is/aBcDe',
    );
  });

  it('accepts snapshots with digits', () => {
    expect(findArchiveSnapshot('https://archive.is/ab12c')).toBe(
      'https://archive.is/ab12c',
    );
  });

  it('returns null when no valid snapshot exists', () => {
    expect(findArchiveSnapshot('<p>nothing here</p>')).toBeNull();
  });

  it('ignores codes longer than 6 chars', () => {
    expect(findArchiveSnapshot('https://archive.is/abcdefghi')).toBeNull();
  });

  it('picks the first of multiple snapshots', () => {
    const html =
      'https://archive.is/first1 and https://archive.is/secnd2';
    expect(findArchiveSnapshot(html)).toBe('https://archive.is/first1');
  });
});

describe('resolveArchiveUrl', () => {
  it('returns archive URL when snapshot is found', async () => {
    const res = await resolveArchiveUrl('https://news.example.com/story?utm=x', {
      fetcher: async (url) => {
        if (url === 'https://archive.is/https://news.example.com/story') {
          return '<a href="https://archive.is/aB3xY">snap</a>';
        }
        if (url === 'https://archive.is/aB3xY') {
          return '<article>Real archived content goes here.</article>';
        }
        throw new Error(`unexpected url: ${url}`);
      },
    });
    expect(res).toEqual({
      archiveUrl: 'https://archive.is/aB3xY',
      source: 'archive',
    });
  });

  it('falls back to the original URL when no snapshot is found', async () => {
    const res = await resolveArchiveUrl('https://news.example.com/story', {
      fetcher: async () => '<p>no snapshots</p>',
    });
    expect(res).toEqual({
      archiveUrl: 'https://news.example.com/story',
      source: 'original',
    });
  });

  it('falls back to the original URL when the fetcher throws', async () => {
    const res = await resolveArchiveUrl('https://news.example.com/story', {
      fetcher: async () => {
        throw new Error('network down');
      },
    });
    expect(res).toEqual({
      archiveUrl: 'https://news.example.com/story',
      source: 'original',
    });
  });

  it('preserves the original URL (with query) in the fallback response', async () => {
    const original = 'https://news.example.com/story?utm=x';
    const res = await resolveArchiveUrl(original, {
      fetcher: async () => '<p>no snapshots</p>',
    });
    expect(res.archiveUrl).toBe(original);
  });

  it('falls back to archive.ph when archive.is has no snapshot', async () => {
    const res = await resolveArchiveUrl('https://news.example.com/story', {
      fetcher: async (url) => {
        if (url.startsWith('https://archive.is/')) return '<p>no snapshots</p>';
        if (url.startsWith('https://archive.ph/')) {
          return '<a href="https://archive.ph/q7k2m">snap</a>';
        }
        throw new Error(`unexpected host: ${url}`);
      },
    });
    expect(res).toEqual({
      archiveUrl: 'https://archive.ph/q7k2m',
      source: 'archive',
    });
  });

  it('falls back to archive.ph when archive.is throws', async () => {
    const res = await resolveArchiveUrl('https://news.example.com/story', {
      fetcher: async (url) => {
        if (url.startsWith('https://archive.is/')) throw new Error('network down');
        if (url.startsWith('https://archive.ph/')) {
          return '<a href="https://archive.ph/q7k2m">snap</a>';
        }
        throw new Error(`unexpected host: ${url}`);
      },
    });
    expect(res).toEqual({
      archiveUrl: 'https://archive.ph/q7k2m',
      source: 'archive',
    });
  });

  it('falls back to archive.ph when archive.is snapshot is a blocked page', async () => {
    const res = await resolveArchiveUrl('https://news.example.com/story', {
      fetcher: async (url) => {
        if (url === 'https://archive.is/https://news.example.com/story') {
          return '<a href="https://archive.is/aB3xY">snap</a>';
        }
        if (url === 'https://archive.is/aB3xY') {
          return '<html><body>Please enable JavaScript and disable your ad blocker.</body></html>';
        }
        if (url === 'https://archive.ph/https://news.example.com/story') {
          return '<a href="https://archive.ph/q7k2m">snap</a>';
        }
        if (url === 'https://archive.ph/q7k2m') {
          return '<article>Real archived content goes here.</article>';
        }
        throw new Error(`unexpected url: ${url}`);
      },
    });
    expect(res).toEqual({
      archiveUrl: 'https://archive.ph/q7k2m',
      source: 'archive',
    });
  });

  it('falls back to original URL when both archive snapshots are blocked pages', async () => {
    const blocked = '<html><body>Please enable JS and disable any ad blocker.</body></html>';
    const res = await resolveArchiveUrl('https://news.example.com/story', {
      fetcher: async (url) => {
        if (url.endsWith('/https://news.example.com/story')) {
          if (url.startsWith('https://archive.is/')) {
            return '<a href="https://archive.is/aB3xY">snap</a>';
          }
          return '<a href="https://archive.ph/q7k2m">snap</a>';
        }
        return blocked;
      },
    });
    expect(res).toEqual({
      archiveUrl: 'https://news.example.com/story',
      source: 'original',
    });
  });
});

describe('isArchiveBlockedPage', () => {
  it('detects the JS + ad-blocker placeholder page', () => {
    expect(
      isArchiveBlockedPage(
        '<html><body>Please enable JavaScript and disable your ad blocker.</body></html>',
      ),
    ).toBe(true);
  });

  it('detects the short "enable JS" variant', () => {
    expect(
      isArchiveBlockedPage('Please enable JS and disable any ad blocker.'),
    ).toBe(true);
  });

  it('is case insensitive', () => {
    expect(
      isArchiveBlockedPage('PLEASE ENABLE JAVASCRIPT. DISABLE ANY ADBLOCKER.'),
    ).toBe(true);
  });

  it('returns false when only the JS prompt is present', () => {
    expect(isArchiveBlockedPage('Please enable JavaScript to continue.')).toBe(
      false,
    );
  });

  it('returns false when only the ad blocker prompt is present', () => {
    expect(isArchiveBlockedPage('Please disable your ad blocker.')).toBe(false);
  });

  it('returns false for long archived content even if it mentions the markers', () => {
    const long = `<article>${'real article body. '.repeat(500)} enable javascript ad blocker</article>`;
    expect(isArchiveBlockedPage(long)).toBe(false);
  });

  it('returns false for normal archived content', () => {
    expect(isArchiveBlockedPage('<article>Breaking news story</article>')).toBe(
      false,
    );
  });
});
