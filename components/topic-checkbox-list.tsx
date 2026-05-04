'use client';

import type { TopicRecord } from '@/lib/types';

export function TopicCheckboxList({
  topics,
  selected,
  onChange,
}: {
  topics: TopicRecord[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const toggle = (slug: string) => {
    if (selected.includes(slug)) {
      onChange(selected.filter((s) => s !== slug));
    } else {
      onChange([...selected, slug]);
    }
  };

  if (topics.length === 0) {
    return (
      <div className="rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
        No topics — add one in Manage
      </div>
    );
  }

  return (
    <div className="rounded-md border border-border bg-background max-h-40 overflow-y-auto">
      {topics.map((t) => {
        const checked = selected.includes(t.slug);
        return (
          <label
            key={t.slug}
            className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-accent"
          >
            <input
              type="checkbox"
              checked={checked}
              onChange={() => toggle(t.slug)}
              data-testid={`topic-checkbox-${t.slug}`}
            />
            <span>{t.label}</span>
          </label>
        );
      })}
    </div>
  );
}
