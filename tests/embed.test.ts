import { describe, it, expect } from 'vitest';
import { detectEmbedKind, extractYouTubeId } from '@/lib/embed';

describe('detectEmbedKind', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube'],
    ['https://youtube.com/watch?v=dQw4w9WgXcQ', 'youtube'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube'],
    ['https://music.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube'],
    ['https://youtu.be/dQw4w9WgXcQ', 'youtube'],
    ['https://www.youtube.com/shorts/abc12345678', 'youtube'],
    ['https://news.ycombinator.com/item?id=1', null],
    ['https://reddit.com/r/typescript/', null],
    ['https://example.com/video?v=dQw4w9WgXcQ', null],
    ['not a url', null],
    ['', null],
  ])('detects %s as %s', (link, expected) => {
    expect(detectEmbedKind(link)).toBe(expected);
  });
});

describe('extractYouTubeId', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtube.com/watch?v=dQw4w9WgXcQ&t=30s', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?t=10', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/live/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
  ])('extracts id from %s', (link, expected) => {
    expect(extractYouTubeId(link)).toBe(expected);
  });

  it.each([
    ['https://www.youtube.com/'],
    ['https://www.youtube.com/watch'],
    ['https://www.youtube.com/watch?v=tooshort'],
    ['https://www.youtube.com/watch?v=way_too_long_id_here'],
    ['https://youtu.be/'],
    ['https://example.com/watch?v=dQw4w9WgXcQ'],
    ['not a url'],
    [''],
  ])('returns null for %s', (link) => {
    expect(extractYouTubeId(link)).toBeNull();
  });
});
