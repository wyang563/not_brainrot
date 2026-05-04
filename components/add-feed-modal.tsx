'use client';

import { useState } from 'react';
import { FEED_TYPES, FEED_TYPE_LABELS } from '@/lib/constants';
import { useTopics } from '@/hooks/use-topics';
import type { FeedType } from '@/lib/types';
import { TopicCheckboxList } from './topic-checkbox-list';

export function AddFeedModal({
  open,
  onClose,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (data: { name: string; url: string; type: FeedType; topics: string[] }) => Promise<void>;
}) {
  const { data: topics = [] } = useTopics();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [type, setType] = useState<FeedType>('FORUM');
  const [selectedTopics, setSelectedTopics] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const reset = () => {
    setName('');
    setUrl('');
    setType('FORUM');
    setSelectedTopics([]);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedTopics.length === 0) {
      setError('Pick at least one topic');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({ name, url, type, topics: selectedTopics });
      reset();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add feed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      data-testid="add-feed-modal"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-3"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-lg bg-card border border-border p-4 flex flex-col gap-3"
      >
        <h2 className="text-base font-semibold">Add a feed</h2>
        <input
          type="text"
          required
          placeholder="Feed name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="h-10 px-3 rounded-md bg-background border border-border text-sm"
        />
        <input
          type="text"
          required
          placeholder="https://example.com/rss.xml or local/rym_music_recs"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="h-10 px-3 rounded-md bg-background border border-border text-sm"
        />
        <select
          value={type}
          onChange={(e) => setType(e.target.value as FeedType)}
          className="h-10 px-3 rounded-md bg-background border border-border text-sm"
        >
          {FEED_TYPES.map((t) => (
            <option key={t} value={t}>{FEED_TYPE_LABELS[t]}</option>
          ))}
        </select>
        <TopicCheckboxList
          topics={topics}
          selected={selectedTopics}
          onChange={setSelectedTopics}
        />
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onClose} className="h-10 px-4 rounded-md border border-border text-sm">Cancel</button>
          <button
            type="submit"
            disabled={submitting || topics.length === 0 || selectedTopics.length === 0}
            className="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm disabled:opacity-50"
          >
            {submitting ? 'Adding…' : 'Add feed'}
          </button>
        </div>
      </form>
    </div>
  );
}
