import type { FeedType } from '@/lib/types';
import { FEED_TYPE_LABELS } from '@/lib/constants';

export function TopicBadge({ topic, label }: { topic: string; label?: string }) {
  return (
    <span className="inline-flex items-center h-5 px-2 rounded-full text-[10px] uppercase tracking-wide bg-accent text-foreground border border-border">
      {label ?? topic}
    </span>
  );
}

export function TypeBadge({ type }: { type: FeedType }) {
  return (
    <span className="inline-flex items-center h-5 px-2 rounded-full text-[10px] uppercase tracking-wide bg-muted text-muted-foreground border border-border">
      {FEED_TYPE_LABELS[type]}
    </span>
  );
}
