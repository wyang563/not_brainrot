import type { FeedItem } from '@/lib/types';
import { TopicBadge, TypeBadge } from './topic-badge';
import { formatRelativeTime } from '@/lib/utils';

export function FeedCard({ item }: { item: FeedItem }) {
  return (
    <a
      href={item.link}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="feed-card"
      className="block rounded-lg border border-border bg-card p-4 shadow-sm active:bg-muted transition"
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
  );
}
