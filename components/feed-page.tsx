'use client';

import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { FeedItem, FilterTopic, FilterType, SortOrder } from '@/lib/types';
import { FeedCard } from './feed-card';
import { EmptyState } from './empty-state';

interface FeedItemsResponse {
  data: { items: FeedItem[]; nextCursor: string | null };
}

interface RefreshResponse {
  data: { refreshed: number; newItems: number; failed: number };
}

async function fetchPage({
  type,
  topic,
  sort,
  cursor,
}: {
  type: FilterType;
  topic: FilterTopic;
  sort: SortOrder;
  cursor?: string;
}): Promise<{ items: FeedItem[]; nextCursor: string | null }> {
  const sp = new URLSearchParams();
  if (type !== 'SAVED') sp.set('type', type);
  if (topic !== 'ALL') sp.set('topic', topic);
  sp.set('sort', sort);
  if (cursor) sp.set('cursor', cursor);
  const res = await fetch(`/api/feed-items?${sp.toString()}`);
  if (!res.ok) throw new Error('Failed to load feed');
  const json = (await res.json()) as FeedItemsResponse;
  return json.data;
}

async function refreshAll(): Promise<RefreshResponse['data']> {
  const res = await fetch('/api/feed-items/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!res.ok) throw new Error('Refresh failed');
  const json = (await res.json()) as RefreshResponse;
  return json.data;
}

export function FeedPage({ type, topic }: { type: FilterType; topic: FilterTopic }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<string | null>(null);
  const [sort, setSort] = useState<SortOrder>('recommended');
  const sortLabels: Record<SortOrder, string> = {
    recommended: 'Hot',
    new: 'New',
    random: 'Random',
  };

  const { data, fetchNextPage, hasNextPage, isFetching, isLoading, isError } =
    useInfiniteQuery({
      queryKey: ['feed-items', type, topic, sort],
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) => fetchPage({ type, topic, sort, cursor: pageParam }),
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    });

  const refresh = useMutation({
    mutationFn: refreshAll,
    onSuccess: (r) => {
      setStatus(
        r.failed > 0
          ? `Refreshed ${r.refreshed}, ${r.newItems} new, ${r.failed} failed`
          : `Refreshed ${r.refreshed} · ${r.newItems} new`,
      );
      void queryClient.invalidateQueries({ queryKey: ['feed-items'] });
    },
    onError: () => setStatus('Refresh failed'),
  });

  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const obs = new IntersectionObserver((entries) => {
      const e = entries[0];
      if (e.isIntersecting && hasNextPage && !isFetching) {
        void fetchNextPage();
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [fetchNextPage, hasNextPage, isFetching]);

  const items = data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="flex flex-col gap-3 pt-3" data-testid="feed-list">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => {
            setStatus(null);
            refresh.mutate();
          }}
          disabled={refresh.isPending}
          data-testid="refresh-button"
          className="h-9 px-4 rounded-full text-sm border border-border bg-transparent hover:bg-accent disabled:opacity-50"
        >
          {refresh.isPending ? 'Refreshing…' : 'Refresh feeds'}
        </button>
        {type !== 'SAVED' && (
          <div className="flex rounded-full border border-border overflow-hidden text-sm">
            {(['recommended', 'new', 'random'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSort(s)}
                data-testid={`sort-${s}`}
                className={`h-9 px-4 transition ${
                  sort === s
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-transparent hover:bg-accent'
                }`}
              >
                {sortLabels[s]}
              </button>
            ))}
          </div>
        )}
        {status && (
          <span className="text-xs text-muted-foreground ml-auto" data-testid="refresh-status">
            {status}
          </span>
        )}
      </div>

      {isError ? (
        <EmptyState message="Failed to load feed." />
      ) : isLoading ? (
        <EmptyState message="Loading…" />
      ) : items.length === 0 ? (
        <EmptyState message="No items match these filters yet." />
      ) : (
        <>
          {items.map((item) => (
            <FeedCard key={item.id} item={item} />
          ))}
          <div ref={sentinelRef} className="h-8" data-testid="sentinel" />
          {isFetching && (
            <div className="text-center text-xs text-muted-foreground py-2">Loading more…</div>
          )}
        </>
      )}
    </div>
  );
}
