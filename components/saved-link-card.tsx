'use client';

import type { SavedLink } from '@/lib/types';
import { TopicBadge } from './topic-badge';
import { formatRelativeTime } from '@/lib/utils';
import { cleanUrl } from '@/lib/archive';

export function SavedLinkCard({
  link,
  onDelete,
}: {
  link: SavedLink;
  onDelete: (id: string) => void;
}) {
  return (
    <div
      data-testid="saved-link-card"
      className="rounded-lg border border-border bg-card p-4 shadow-sm"
    >
      <div className="flex items-center gap-2 mb-2">
        <TopicBadge topic={link.topic} />
        <span className="text-xs text-muted-foreground ml-auto">
          {formatRelativeTime(link.savedAt)}
        </span>
      </div>
      <a
        href={link.url}
        target="_blank"
        rel="noopener noreferrer"
        className="block text-base font-medium leading-snug text-foreground hover:underline"
      >
        {link.title}
      </a>
      {link.notes && (
        <p className="mt-2 text-sm text-muted-foreground">{link.notes}</p>
      )}
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={() => onDelete(link.id)}
          className="text-xs text-destructive hover:underline"
          data-testid="saved-link-delete"
        >
          Delete
        </button>
        <button
          type="button"
          onClick={() => window.open(`https://archive.is/${encodeURIComponent(cleanUrl(link.url))}`, '_blank', 'noopener,noreferrer')}
          className="text-xs text-primary hover:underline"
        >
          archive.*
        </button>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(link.url);
            window.open('https://pressreleased.alwaysdata.net/', '_blank', 'noopener,noreferrer');
          }}
          className="text-xs text-primary hover:underline"
        >
          press released
        </button>
      </div>
    </div>
  );
}
