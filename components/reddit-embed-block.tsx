'use client';

type Props = { subreddit: string; postId: string; slug: string; title?: string };

export function RedditEmbedBlock({ subreddit, postId, slug, title }: Props) {
  const src = `https://www.redditmedia.com/r/${subreddit}/comments/${postId}/${slug}/?ref_source=embed&ref=share&embed=true`;
  return (
    <div className="mt-3 w-full overflow-hidden rounded-md border border-border bg-muted">
      <iframe
        src={src}
        title={title ?? `Reddit thread in r/${subreddit}`}
        loading="lazy"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        className="block h-[500px] w-full"
      />
    </div>
  );
}
