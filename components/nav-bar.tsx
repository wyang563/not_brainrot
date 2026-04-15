'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback } from 'react';
import { useTopics } from '@/hooks/use-topics';
import type { FilterTopic, FilterType } from '@/lib/types';
import { cn } from '@/lib/utils';

const TYPE_OPTIONS: { value: FilterType; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'FORUM', label: 'Forums' },
  { value: 'BLOG', label: 'Blogs' },
  { value: 'SAVED', label: 'Saved' },
];

export function NavBar() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { data: topics = [] } = useTopics();

  const currentType: FilterType = pathname === '/saved'
    ? 'SAVED'
    : (params.get('type') ?? 'ALL') as FilterType;
  const currentTopic = (params.get('topic') ?? 'ALL') as FilterTopic;
  const onFeedRoute = pathname === '/' || pathname === '/saved';

  const navigate = useCallback(
    (next: { type?: FilterType; topic?: FilterTopic }) => {
      const type = next.type ?? currentType;
      const topic = next.topic ?? currentTopic;
      const path = type === 'SAVED' ? '/saved' : '/';
      const sp = new URLSearchParams();
      if (type !== 'ALL' && type !== 'SAVED') sp.set('type', type);
      if (topic !== 'ALL') sp.set('topic', topic);
      const query = sp.toString();
      router.push(query ? `${path}?${query}` : path);
    },
    [currentType, currentTopic, router],
  );

  return (
    <header
      data-testid="nav-bar"
      className="sticky top-0 z-40 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 border-b border-border"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <div className="mx-auto max-w-2xl px-3 pt-3 pb-2 flex items-center justify-between gap-2">
        <Link href="/" className="font-semibold text-2xl">Not Brain Rot</Link>
        <Link
          href="/manage"
          className="text-sm text-muted-foreground hover:text-foreground"
          data-testid="nav-manage-link"
        >
          Manage
        </Link>
      </div>
      {onFeedRoute && (
        <div className="mx-auto max-w-2xl">
          <div
            className="flex gap-2 overflow-x-auto scrollbar-hide px-3 pb-2"
            data-testid="type-filter-row"
          >
            {TYPE_OPTIONS.map((opt) => {
              const active = currentType === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => navigate({ type: opt.value })}
                  data-testid={`type-pill-${opt.value}`}
                  className={cn(
                    'shrink-0 h-9 min-w-[64px] px-3 rounded-full text-sm border transition',
                    active
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-transparent text-foreground border-border',
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <div
            className="flex gap-2 overflow-x-auto scrollbar-hide px-3 pb-3"
            data-testid="topic-filter-row"
          >
            {[{ slug: 'ALL', label: 'All' }, ...topics].map((t) => {
              const active = currentTopic === t.slug;
              return (
                <button
                  key={t.slug}
                  type="button"
                  onClick={() => navigate({ topic: t.slug as FilterTopic })}
                  data-testid={`topic-pill-${t.slug}`}
                  className={cn(
                    'shrink-0 h-8 px-3 rounded-full text-xs border transition',
                    active
                      ? 'bg-accent text-foreground border-accent'
                      : 'bg-transparent text-muted-foreground border-border',
                  )}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </header>
  );
}
