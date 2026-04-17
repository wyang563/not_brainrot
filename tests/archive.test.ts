import { describe, it, expect } from 'vitest';
import { cleanUrl, findArchiveSnapshot, resolveArchiveUrl } from '@/lib/archive';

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
        expect(url).toBe('https://archive.is/https://news.example.com/story');
        return '<a href="https://archive.is/aB3xY">snap</a>';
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
});
