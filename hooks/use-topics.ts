'use client';

import { useQuery } from '@tanstack/react-query';
import type { TopicRecord } from '@/lib/types';

async function fetchTopics(): Promise<TopicRecord[]> {
  const res = await fetch('/api/topics');
  if (!res.ok) throw new Error('Failed to load topics');
  const json = (await res.json()) as { data: TopicRecord[] };
  return json.data;
}

export function useTopics() {
  return useQuery({
    queryKey: ['topics'],
    queryFn: fetchTopics,
    staleTime: 60_000,
  });
}
