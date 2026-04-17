'use client';

import { YouTubeEmbed } from '@next/third-parties/google';

export function YouTubeEmbedBlock({ id, title }: { id: string; title?: string }) {
  return (
    <div className="mt-3 aspect-video w-full overflow-hidden rounded-md bg-muted [&_lite-youtube]:!max-w-none [&_lite-youtube]:!w-full [&_lite-youtube]:!h-full">
      <YouTubeEmbed videoid={id} params="rel=0" playlabel={title ? `Play: ${title}` : 'Play video'} />
    </div>
  );
}
