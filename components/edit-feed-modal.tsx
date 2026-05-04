'use client';

import { useEffect, useState } from 'react';
import { useTopics } from '@/hooks/use-topics';
import type { Feed } from '@/lib/types';
import { TopicCheckboxList } from './topic-checkbox-list';

export function EditFeedModal({
  open,
  feed,
  onClose,
  onSubmit,
}: {
  open: boolean;
  feed: Feed | null;
  onClose: () => void;
  onSubmit: (data: { id: string; topics: string[] }) => Promise<void>;
}) {
  const { data: topics = [] } = useTopics();
  const [selectedTopics, setSelectedTopics] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (feed) {
      setSelectedTopics(feed.topics);
      setError(null);
    }
  }, [feed]);

  if (!open || !feed) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedTopics.length === 0) {
      setError('Pick at least one topic');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({ id: feed.id, topics: selectedTopics });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update feed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      data-testid="edit-feed-modal"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-3"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-lg bg-card border border-border p-4 flex flex-col gap-3"
      >
        <h2 className="text-base font-semibold">Edit topics</h2>
        <p className="text-xs text-muted-foreground break-all">{feed.name}</p>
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
            disabled={submitting || selectedTopics.length === 0}
            className="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm disabled:opacity-50"
          >
            {submitting ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
