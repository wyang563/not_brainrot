import type { FeedType } from '@/lib/types';
import { FEED_TYPE_LABELS } from '@/lib/constants';

function slugToColor(slug: string): string {
  let h = 5381;
  for (let i = 0; i < slug.length; i++) { h = ((h << 5) + h) ^ slug.charCodeAt(i); }
  return `hsl(${Math.abs(h) % 360}, 70%, 60%)`;
}

export function TopicBadge({ topic, label }: { topic: string; label?: string }) {
  return (
    <span
      className="inline-flex items-center h-5 px-2 rounded-full text-[10px] uppercase tracking-wide text-black"
      style={{ backgroundColor: slugToColor(topic) }}
    >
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
