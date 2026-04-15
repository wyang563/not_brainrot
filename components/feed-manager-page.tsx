'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Feed, FeedType, Topic } from '@/lib/types';
import { TopicBadge, TypeBadge } from './topic-badge';
import { EmptyState } from './empty-state';
import { AddFeedModal } from './add-feed-modal';
import { TopicsManager } from './topics-manager';

interface FeedsResp { data: Feed[] }

async function fetchFeeds(): Promise<Feed[]> {
  const res = await fetch('/api/feeds');
  if (!res.ok) throw new Error('Failed to load feeds');
  const json = (await res.json()) as FeedsResp;
  return json.data;
}

async function createFeed(input: { name: string; url: string; type: FeedType; topic: Topic }): Promise<Feed> {
  const res = await fetch('/api/feeds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error?.message ?? 'Failed');
  return json.data as Feed;
}

async function deleteFeed(id: string): Promise<void> {
  const res = await fetch(`/api/feeds/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete');
}

async function refreshFeed(id: string): Promise<void> {
  const res = await fetch('/api/feed-items/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ feedId: id }),
  });
  if (!res.ok) throw new Error('Failed to refresh');
}

export function FeedManagerPage() {
  const qc = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);

  const { data: feeds = [], isLoading } = useQuery({
    queryKey: ['feeds'],
    queryFn: fetchFeeds,
  });

  const createMut = useMutation({
    mutationFn: createFeed,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['feeds'] }),
  });
  const deleteMut = useMutation({
    mutationFn: deleteFeed,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['feeds'] }),
  });
  const refreshMut = useMutation({ mutationFn: refreshFeed });

  return (
    <div className="pt-3 flex flex-col gap-3">
      <TopicsManager />
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        data-testid="add-feed-btn"
        className="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm self-start"
      >
        + Add feed
      </button>
      {isLoading ? (
        <EmptyState message="Loading…" />
      ) : feeds.length === 0 ? (
        <EmptyState message="No feeds yet. Add your first one above." />
      ) : (
        feeds.map((feed) => (
          <div
            key={feed.id}
            data-testid="feed-row"
            className="rounded-lg border border-border bg-card p-3 flex flex-col gap-2"
          >
            <div className="flex items-center gap-2">
              <TypeBadge type={feed.type} />
              <TopicBadge topic={feed.topic} />
              {!feed.isActive && (
                <span className="text-[10px] uppercase text-destructive">paused</span>
              )}
            </div>
            <div className="text-sm font-medium">{feed.name}</div>
            <div className="text-xs text-muted-foreground break-all">{feed.url}</div>
            <div className="flex gap-2 mt-1">
              <button
                type="button"
                onClick={() => refreshMut.mutate(feed.id)}
                className="text-xs px-2 h-7 rounded border border-border"
              >
                Refresh
              </button>
              <button
                type="button"
                onClick={() => deleteMut.mutate(feed.id)}
                data-testid="feed-delete-btn"
                className="text-xs px-2 h-7 rounded border border-border text-destructive"
              >
                Delete
              </button>
            </div>
          </div>
        ))
      )}
      <AddFeedModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSubmit={async (data) => {
          await createMut.mutateAsync(data);
        }}
      />
    </div>
  );
}
