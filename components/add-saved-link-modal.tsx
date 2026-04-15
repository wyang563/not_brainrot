'use client';

import { useEffect, useState } from 'react';
import { useTopics } from '@/hooks/use-topics';

export function AddSavedLinkModal({
  open,
  onClose,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (data: { url: string; title: string; topic: string; notes?: string }) => Promise<void>;
}) {
  const { data: topics = [] } = useTopics();
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState<string>('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!topic && topics.length > 0) setTopic(topics[0].slug);
  }, [topic, topics]);

  if (!open) return null;

  const reset = () => {
    setUrl('');
    setTitle('');
    setTopic(topics[0]?.slug ?? '');
    setNotes('');
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!topic) {
      setError('Create a topic first');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit({ url, title, topic, notes: notes || undefined });
      reset();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      data-testid="add-saved-link-modal"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-3"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-lg bg-card border border-border p-4 flex flex-col gap-3"
      >
        <h2 className="text-base font-semibold">Save a link</h2>
        <input
          type="url"
          required
          placeholder="https://..."
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          className="h-10 px-3 rounded-md bg-background border border-border text-sm"
        />
        <input
          type="text"
          required
          placeholder="Title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="h-10 px-3 rounded-md bg-background border border-border text-sm"
        />
        <select
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          disabled={topics.length === 0}
          className="h-10 px-3 rounded-md bg-background border border-border text-sm"
        >
          {topics.length === 0 && <option value="">No topics — add one in Manage</option>}
          {topics.map((t) => (
            <option key={t.slug} value={t.slug}>{t.label}</option>
          ))}
        </select>
        <textarea
          placeholder="Notes (optional)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          className="px-3 py-2 rounded-md bg-background border border-border text-sm"
        />
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex gap-2 justify-end">
          <button
            type="button"
            onClick={onClose}
            className="h-10 px-4 rounded-md border border-border text-sm"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || topics.length === 0}
            className="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm disabled:opacity-50"
          >
            {submitting ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
