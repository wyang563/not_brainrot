'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Feed, FeedType } from '@/lib/types';
import { TopicBadge, TypeBadge } from './topic-badge';
import { EmptyState } from './empty-state';
import { AddFeedModal } from './add-feed-modal';
import { EditFeedModal } from './edit-feed-modal';
import { TopicsManager } from './topics-manager';

interface FeedsResp { data: Feed[] }

async function fetchFeeds(): Promise<Feed[]> {
  const res = await fetch('/api/feeds');
  if (!res.ok) throw new Error('Failed to load feeds');
  const json = (await res.json()) as FeedsResp;
  return json.data;
}

async function createFeed(input: { name: string; url: string; type: FeedType; topics: string[] }): Promise<Feed> {
  const res = await fetch('/api/feeds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error?.message ?? 'Failed');
  return json.data as Feed;
}

async function updateFeedTopics(input: { id: string; topics: string[] }): Promise<Feed> {
  const res = await fetch(`/api/feeds/${input.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topics: input.topics }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error?.message ?? 'Failed');
  return json.data as Feed;
}

async function setFeedActive(input: { id: string; isActive: boolean }): Promise<Feed> {
  const res = await fetch(`/api/feeds/${input.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ isActive: input.isActive }),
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
  const [addOpen, setAddOpen] = useState(false);
  const [editingFeed, setEditingFeed] = useState<Feed | null>(null);

  const { data: feeds = [], isLoading } = useQuery({
    queryKey: ['feeds'],
    queryFn: fetchFeeds,
  });

  const createMut = useMutation({
    mutationFn: createFeed,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['feeds'] }),
  });
  const editMut = useMutation({
    mutationFn: updateFeedTopics,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['feeds'] });
      qc.invalidateQueries({ queryKey: ['feed-items'] });
    },
  });
  const deleteMut = useMutation({
    mutationFn: deleteFeed,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['feeds'] }),
  });
  const pauseMut = useMutation({
    mutationFn: setFeedActive,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['feeds'] });
      qc.invalidateQueries({ queryKey: ['feed-items'] });
    },
  });
  const refreshMut = useMutation({ mutationFn: refreshFeed });

  return (
    <div className="pt-3 flex flex-col gap-3">
      <TopicsManager />
      <button
        type="button"
        onClick={() => setAddOpen(true)}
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
            <div className="flex items-center gap-2 flex-wrap">
              <TypeBadge type={feed.type} />
              {feed.topics.map((t) => (
                <TopicBadge key={t} topic={t} />
              ))}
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
                disabled={!feed.isActive}
                className="text-xs px-2 h-7 rounded border border-border disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Refresh
              </button>
              <button
                type="button"
                onClick={() => pauseMut.mutate({ id: feed.id, isActive: !feed.isActive })}
                data-testid="feed-pause-btn"
                className="text-xs px-2 h-7 rounded border border-border"
              >
                {feed.isActive ? 'Pause' : 'Resume'}
              </button>
              <button
                type="button"
                onClick={() => setEditingFeed(feed)}
                data-testid="feed-edit-btn"
                className="text-xs px-2 h-7 rounded border border-border"
              >
                Edit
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
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onSubmit={async (data) => {
          await createMut.mutateAsync(data);
        }}
      />
      <EditFeedModal
        open={editingFeed !== null}
        feed={editingFeed}
        onClose={() => setEditingFeed(null)}
        onSubmit={async (data) => {
          await editMut.mutateAsync(data);
        }}
      />
    </div>
  );
}
