import { SavedLinksPage } from '@/components/saved-links-page';
import type { FilterTopic } from '@/lib/types';

export const dynamic = 'force-dynamic';

export default function SavedPage({
  searchParams,
}: {
  searchParams: { topic?: string };
}) {
  const topic = (searchParams.topic as FilterTopic) || 'ALL';
  return <SavedLinksPage topic={topic} />;
}
