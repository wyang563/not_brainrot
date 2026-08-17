'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FeedItem } from '@/lib/types';
import { TopicBadge, TypeBadge } from './topic-badge';
import { YouTubeEmbedBlock } from './youtube-embed-block';
import { RedditEmbedBlock } from './reddit-embed-block';
import { formatRelativeTime } from '@/lib/utils';
import { detectEmbedKind, extractYouTubeId, extractRedditPost } from '@/lib/embed';
import { cleanUrl } from '@/lib/archive';

const RYM_MUSIC_RECS_URL = 'local/rym_music_recs';

function topicBorderColor(topics: string[] | undefined): string {
  const slug = topics?.[0];
  if (!slug) return 'hsl(220, 10%, 40%)';
  let h = 5381;
  for (let i = 0; i < slug.length; i++) { h = ((h << 5) + h) ^ slug.charCodeAt(i); }
  return `hsl(${Math.abs(h) % 360}, 70%, 60%)`;
}

async function saveItem(item: FeedItem): Promise<void> {
  const res = await fetch('/api/saved-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: item.link, title: item.title, topic: item.feedTopics?.[0] }),
  });
  if (!res.ok) {
    const json = await res.json();
    throw new Error((json as { error?: { message?: string } })?.error?.message ?? 'Failed to save');
  }
}

async function hideItem(item: FeedItem): Promise<void> {
  const res = await fetch('/api/hidden-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: item.link }),
  });
  if (!res.ok) {
    const json = await res.json();
    throw new Error((json as { error?: { message?: string } })?.error?.message ?? 'Failed to hide');
  }
}

function truncateSummary(summary: string): string {
  const words = summary.split(/\s+/);
  return `${words.slice(0, 20).join(' ')}${words.length > 20 ? '…' : ''}`;
}

function parseRymMusicRec(item: FeedItem): {
  albumTitle: string;
  artistName: string | null;
  genres: string | null;
  releaseDate: string | null;
  rating: string | null;
} {
  const artistTitlePrefix = item.author ? `${item.author} - ` : '';
  const albumTitle = item.title.startsWith(artistTitlePrefix)
    ? item.title.slice(artistTitlePrefix.length)
    : item.title;
  const parts = (item.summary ?? '')
    .split('|')
    .map((part) => part.trim())
    .filter(Boolean);
  const ratingIndex = parts.findIndex((part) => /^RYM\b/i.test(part));

  if (ratingIndex === 0) {
    return {
      albumTitle,
      artistName: item.author,
      rating: parts[0] ?? null,
      releaseDate: parts[1] ?? null,
      genres: parts[2] ?? null,
    };
  }

  return {
    albumTitle,
    artistName: item.author,
    genres: parts[0] ?? null,
    releaseDate: parts[1] ?? null,
    rating: ratingIndex >= 0 ? parts[ratingIndex] : (parts[2] ?? null),
  };
}

function youtubeMusicSearchUrl(albumTitle: string): string {
  const query = albumTitle.trim().split(/\s+/).map(encodeURIComponent).join('+');
  return `https://music.youtube.com/search?q=${query}`;
}

export function FeedCard({ item }: { item: FeedItem }) {
  const qc = useQueryClient();
  const isRymMusicRec = item.feedUrl === RYM_MUSIC_RECS_URL || item.guid.startsWith('rym-album-');
  const kind = detectEmbedKind(item.link);
  const youTubeId = kind === 'youtube' ? extractYouTubeId(item.link) : null;
  const redditPost = kind === 'reddit' ? extractRedditPost(item.link) : null;

  const saveMut = useMutation({
    mutationFn: () => saveItem(item),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['feed-items'] });
      void qc.invalidateQueries({ queryKey: ['saved-links'] });
    },
  });

  const hideMut = useMutation({
    mutationFn: () => hideItem(item),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['feed-items'] });
    },
  });

  if (isRymMusicRec) {
    const album = parseRymMusicRec(item);
    const borderColor = topicBorderColor(item.feedTopics);

    return (
      <div
        data-testid="feed-card"
        className="rounded-lg border-2 bg-card p-4 shadow-sm"
        style={{ borderColor }}
      >
        <a
          href={item.link}
          target="_blank"
          rel="noopener noreferrer"
          className="block active:bg-muted transition"
        >
          <div className="flex items-center justify-between gap-2 mb-2 text-xs text-muted-foreground">
            <span className="font-medium truncate">{item.feedName ?? 'Rate Your Music'}</span>
            <span className="shrink-0">{formatRelativeTime(item.publishedAt)}</span>
          </div>
          <h3 className="text-base font-medium leading-snug text-foreground">
            {album.albumTitle}
          </h3>
          {album.artistName && (
            <p className="mt-0.5 text-sm text-muted-foreground leading-snug">
              {album.artistName}
            </p>
          )}
          <div className="mt-3 space-y-1 text-sm text-foreground">
            {album.genres && <p className="leading-snug">{album.genres}</p>}
            {album.releaseDate && (
              <p className="text-muted-foreground leading-snug">{album.releaseDate}</p>
            )}
            {album.rating && (
              <p className="text-muted-foreground leading-snug">{album.rating}</p>
            )}
          </div>
        </a>
        <div className="mt-2 flex items-center gap-2">
          {item.feedTopics?.[0] && <TopicBadge topic={item.feedTopics[0]} />}
          {item.feedType && <TypeBadge type={item.feedType} />}
        </div>
        <div className="mt-3 flex items-center gap-3">
          {item.feedTopics?.[0] && (
            <button
              type="button"
              onClick={() => saveMut.mutate()}
              disabled={saveMut.isPending || saveMut.isSuccess}
              data-testid="save-feed-item-btn"
              className="text-xs text-primary hover:underline disabled:opacity-50"
            >
              {saveMut.isPending ? 'Saving…' : saveMut.isSuccess ? 'Saved!' : 'Save'}
            </button>
          )}
          <button
            type="button"
            onClick={() => hideMut.mutate()}
            disabled={hideMut.isPending || hideMut.isSuccess}
            data-testid="hide-feed-item-btn"
            className="text-xs text-muted-foreground hover:underline disabled:opacity-50"
          >
            {hideMut.isPending ? 'Hiding…' : hideMut.isSuccess ? 'Hidden' : 'Hide'}
          </button>
          <a
            href={youtubeMusicSearchUrl(album.albumTitle)}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="youtube-music-feed-item-link"
            className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
          >
            <img
              src="/youtube_music_icon.png"
              alt=""
              aria-hidden="true"
              className="h-4 w-4 shrink-0"
            />
            YouTube Music
          </a>
          {saveMut.isError && (
            <span className="text-xs text-destructive">{saveMut.error?.message}</span>
          )}
          {hideMut.isError && (
            <span className="text-xs text-destructive">{hideMut.error?.message}</span>
          )}
        </div>
      </div>
    );
  }

  const borderColor = topicBorderColor(item.feedTopics);

  return (
    <div
      data-testid="feed-card"
      className="rounded-lg border-2 bg-card p-4 shadow-sm"
      style={{ borderColor }}
    >
      <a
        href={item.link}
        target="_blank"
        rel="noopener noreferrer"
        className="block active:bg-muted transition"
      >
        <div className="flex items-center justify-between gap-2 mb-2 text-xs text-muted-foreground">
          <span className="font-medium truncate">{item.feedName ?? 'Unknown'}</span>
          <span className="shrink-0">{formatRelativeTime(item.publishedAt)}</span>
        </div>
        <h3 className="text-base font-medium leading-snug text-foreground">
          {item.title}
        </h3>
        {item.summary && (
          <p className="mt-1 text-sm text-muted-foreground leading-snug line-clamp-2">
            {truncateSummary(item.summary)}
          </p>
        )}
      </a>
      {youTubeId && <YouTubeEmbedBlock id={youTubeId} title={item.title} />}
      {redditPost && (
        <RedditEmbedBlock
          subreddit={redditPost.subreddit}
          postId={redditPost.postId}
          slug={redditPost.slug}
          title={item.title}
        />
      )}
      <div className="mt-2 flex items-center gap-2">
        {item.feedTopics?.[0] && <TopicBadge topic={item.feedTopics[0]} />}
        {item.feedType && <TypeBadge type={item.feedType} />}
      </div>
      <div className="mt-3 flex items-center gap-3">
        {item.feedTopics?.[0] && (
          <button
            type="button"
            onClick={() => saveMut.mutate()}
            disabled={saveMut.isPending || saveMut.isSuccess}
            data-testid="save-feed-item-btn"
            className="text-xs text-primary hover:underline disabled:opacity-50"
          >
            {saveMut.isPending ? 'Saving…' : saveMut.isSuccess ? 'Saved!' : 'Save'}
          </button>
        )}
        <button
          type="button"
          onClick={() => hideMut.mutate()}
          disabled={hideMut.isPending || hideMut.isSuccess}
          data-testid="hide-feed-item-btn"
          className="text-xs text-muted-foreground hover:underline disabled:opacity-50"
        >
          {hideMut.isPending ? 'Hiding…' : hideMut.isSuccess ? 'Hidden' : 'Hide'}
        </button>
        <button
          type="button"
          onClick={() => window.open(`https://archive.is/${encodeURIComponent(cleanUrl(item.link))}`, '_blank', 'noopener,noreferrer')}
          data-testid="archive-feed-item-btn"
          className="text-xs text-primary hover:underline"
        >
          archive.*
        </button>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(item.link);
            window.open('https://pressreleased.alwaysdata.net/', '_blank', 'noopener,noreferrer');
          }}
          className="text-xs text-primary hover:underline"
        >
          press released
        </button>
        {saveMut.isError && (
          <span className="text-xs text-destructive">{saveMut.error?.message}</span>
        )}
        {hideMut.isError && (
          <span className="text-xs text-destructive">{hideMut.error?.message}</span>
        )}
      </div>
    </div>
  );
}
