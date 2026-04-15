import { FeedPage } from '@/components/feed-page';
import type { FilterTopic, FilterType } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default function Home({
  searchParams,
}: {
  searchParams: { type?: string; topic?: string };
}) {
  const type = (searchParams.type as FilterType) || 'FORUM';
  const topic = (searchParams.topic as FilterTopic) || 'ALL';
  return <FeedPage type={type} topic={topic} />;
}
