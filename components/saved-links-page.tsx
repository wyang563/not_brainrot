'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { SavedLink, FilterTopic, Topic } from '@/lib/types';
import { SavedLinkCard } from './saved-link-card';
import { EmptyState } from './empty-state';
import { AddSavedLinkModal } from './add-saved-link-modal';

interface SavedLinksResp { data: SavedLink[] }

async function fetchLinks(topic: FilterTopic): Promise<SavedLink[]> {
  const sp = new URLSearchParams();
  if (topic !== 'ALL') sp.set('topic', topic);
  const res = await fetch(`/api/saved-links?${sp.toString()}`);
  if (!res.ok) throw new Error('Failed to load saved links');
  const json = (await res.json()) as SavedLinksResp;
  return json.data;
}

async function createLink(input: { url: string; title: string; topic: Topic; notes?: string }): Promise<SavedLink> {
  const res = await fetch('/api/saved-links', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error?.message ?? 'Failed to save');
  return json.data as SavedLink;
}

async function deleteLink(id: string): Promise<void> {
  const res = await fetch(`/api/saved-links/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete');
}

export function SavedLinksPage({ topic }: { topic: FilterTopic }) {
  const qc = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);

  const { data: links = [], isLoading } = useQuery({
    queryKey: ['saved-links', topic],
    queryFn: () => fetchLinks(topic),
  });

  const createMut = useMutation({
    mutationFn: createLink,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['saved-links'] }),
  });

  const deleteMut = useMutation({
    mutationFn: deleteLink,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['saved-links'] }),
  });

  return (
    <div className="pt-3 flex flex-col gap-3">
      <button
        type="button"
        onClick={() => setModalOpen(true)}
        data-testid="add-saved-link-btn"
        className="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm self-start"
      >
        + Save link
      </button>
      {isLoading ? (
        <EmptyState message="Loading…" />
      ) : links.length === 0 ? (
        <EmptyState message="No saved links yet." />
      ) : (
        links.map((link) => (
          <SavedLinkCard key={link.id} link={link} onDelete={(id) => deleteMut.mutate(id)} />
        ))
      )}
      <AddSavedLinkModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSubmit={async (data) => {
          await createMut.mutateAsync(data);
        }}
      />
    </div>
  );
}
