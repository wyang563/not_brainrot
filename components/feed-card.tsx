'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FeedItem } from '@/lib/types';
import { TopicBadge, TypeBadge } from './topic-badge';
import { YouTubeEmbedBlock } from './youtube-embed-block';
import { RedditEmbedBlock } from './reddit-embed-block';
import { formatRelativeTime } from '@/lib/utils';
import { detectEmbedKind, extractYouTubeId, extractRedditPost } from '@/lib/embed';

async function saveItem(item: FeedItem): Promise<void> {
  const res = await fetch('/api/saved-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: item.link, title: item.title, topic: item.feedTopic }),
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

async function fetchArchiveUrl(item: FeedItem): Promise<string> {
  const res = await fetch(`/api/archive?url=${encodeURIComponent(item.link)}`);
  if (!res.ok) {
    const json = await res.json();
    throw new Error(
      (json as { error?: { message?: string } })?.error?.message ?? 'Failed to find archive',
    );
  }
  const json = (await res.json()) as { data: { archiveUrl: string; source: 'archive' | 'original' } };
  return json.data.archiveUrl;
}

export function FeedCard({ item }: { item: FeedItem }) {
  const qc = useQueryClient();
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

  const archiveMut = useMutation({
    mutationFn: () => fetchArchiveUrl(item),
    onSuccess: (archiveUrl) => {
      window.open(archiveUrl, '_blank', 'noopener,noreferrer');
    },
  });

  return (
    <div
      data-testid="feed-card"
      className="rounded-lg border border-border bg-card p-4 shadow-sm"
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
            {item.summary.split(/\s+/).slice(0, 20).join(' ')}
            {item.summary.split(/\s+/).length > 20 ? '…' : ''}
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
        {item.feedTopic && <TopicBadge topic={item.feedTopic} />}
        {item.feedType && <TypeBadge type={item.feedType} />}
      </div>
      <div className="mt-3 flex items-center gap-3">
        {item.feedTopic && (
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
        {item.feedTopic === 'NEWS' && (
          <button
            type="button"
            onClick={() => archiveMut.mutate()}
            disabled={archiveMut.isPending}
            data-testid="archive-feed-item-btn"
            className="text-xs text-primary hover:underline disabled:opacity-50"
          >
            {archiveMut.isPending ? 'Finding…' : archiveMut.isSuccess ? 'Opened' : 'archive.*'}
          </button>
        )}
        {item.feedTopic === 'NEWS' && (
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
        )}
        {saveMut.isError && (
          <span className="text-xs text-destructive">{saveMut.error?.message}</span>
        )}
        {hideMut.isError && (
          <span className="text-xs text-destructive">{hideMut.error?.message}</span>
        )}
        {archiveMut.isError && (
          <span className="text-xs text-destructive">{archiveMut.error?.message}</span>
        )}
      </div>
    </div>
  );
}
