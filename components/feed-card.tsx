'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FeedItem } from '@/lib/types';
import { TopicBadge, TypeBadge } from './topic-badge';
import { formatRelativeTime } from '@/lib/utils';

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

export function FeedCard({ item }: { item: FeedItem }) {
  const qc = useQueryClient();

  const saveMut = useMutation({
    mutationFn: () => saveItem(item),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['feed-items'] });
      void qc.invalidateQueries({ queryKey: ['saved-links'] });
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
        <div className="mt-2 flex items-center gap-2">
          {item.feedTopic && <TopicBadge topic={item.feedTopic} />}
          {item.feedType && <TypeBadge type={item.feedType} />}
        </div>
      </a>
      {item.feedTopic && (
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={() => saveMut.mutate()}
            disabled={saveMut.isPending || saveMut.isSuccess}
            data-testid="save-feed-item-btn"
            className="text-xs text-primary hover:underline disabled:opacity-50"
          >
            {saveMut.isPending ? 'Saving…' : saveMut.isSuccess ? 'Saved!' : 'Save'}
          </button>
          {saveMut.isError && (
            <span className="text-xs text-destructive">{saveMut.error?.message}</span>
          )}
        </div>
      )}
    </div>
  );
}
