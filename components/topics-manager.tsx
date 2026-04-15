'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { TopicRecord } from '@/lib/types';
import { useTopics } from '@/hooks/use-topics';

async function createTopic(input: { slug: string; label: string }): Promise<TopicRecord> {
  const res = await fetch('/api/topics', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error?.message ?? 'Failed');
  return json.data as TopicRecord;
}

async function deleteTopic(slug: string): Promise<{ deletedFeeds: number; deletedSavedLinks: number }> {
  const res = await fetch(`/api/topics/${encodeURIComponent(slug)}`, { method: 'DELETE' });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error?.message ?? 'Failed');
  return json.data;
}

export function TopicsManager() {
  const qc = useQueryClient();
  const { data: topics = [], isLoading } = useTopics();
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);

  const createMut = useMutation({
    mutationFn: createTopic,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['topics'] });
      setLabel('');
      setError(null);
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Failed'),
  });

  const deleteMut = useMutation({
    mutationFn: deleteTopic,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['topics'] });
      qc.invalidateQueries({ queryKey: ['feeds'] });
      qc.invalidateQueries({ queryKey: ['feed-items'] });
      qc.invalidateQueries({ queryKey: ['saved-links'] });
    },
  });

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = label.trim();
    if (!trimmed) return;
    const slug = trimmed.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!slug) {
      setError('Label must contain letters or digits');
      return;
    }
    createMut.mutate({ slug, label: trimmed });
  };

  const handleDelete = (t: TopicRecord) => {
    const ok = window.confirm(
      `Delete topic "${t.label}"? This will also delete all feeds and saved links under this topic.`,
    );
    if (ok) deleteMut.mutate(t.slug);
  };

  return (
    <section
      data-testid="topics-manager"
      className="rounded-lg border border-border bg-card p-3 flex flex-col gap-3"
    >
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Topics</h2>
        <span className="text-xs text-muted-foreground">{topics.length}</span>
      </div>
      <form onSubmit={handleAdd} className="flex gap-2">
        <input
          type="text"
          placeholder="New topic (e.g. Gaming)"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          data-testid="topic-input"
          className="flex-1 h-9 px-3 rounded-md bg-background border border-border text-sm"
        />
        <button
          type="submit"
          disabled={createMut.isPending}
          data-testid="add-topic-btn"
          className="h-9 px-3 rounded-md bg-primary text-primary-foreground text-xs disabled:opacity-50"
        >
          Add
        </button>
      </form>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {isLoading ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : topics.length === 0 ? (
        <p className="text-xs text-muted-foreground">No topics yet.</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {topics.map((t) => (
            <li
              key={t.slug}
              data-testid="topic-chip"
              className="inline-flex items-center gap-2 h-8 pl-3 pr-1 rounded-full border border-border bg-background text-xs"
            >
              <span>{t.label}</span>
              <button
                type="button"
                onClick={() => handleDelete(t)}
                aria-label={`Delete topic ${t.label}`}
                data-testid={`delete-topic-${t.slug}`}
                className="w-6 h-6 rounded-full text-destructive hover:bg-destructive/10 text-base leading-none"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
