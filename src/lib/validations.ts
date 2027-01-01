import { z } from 'zod';
import { FEED_EFFORTS, LOCAL_FEED_PREFIX, TELEMETRY_MAX_BATCH } from './constants';
import { detectEmbedKind } from './embed';
import { instagramFeedUrl, parseInstagramProfileUrl } from './instagram-feeds';
import { hasLocalFeedProvider, parseLocalFeedUrl } from './local-feeds/registry';
import { parseSubredditFeedUrl, subredditFeedUrl } from './reddit-feeds';
import { parseYouTubeChannelUrl } from './youtube-api';

function isYouTubeRssUrl(value: string): boolean {
  return new URL(value).pathname === '/feeds/videos.xml';
}

const FeedUrlSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((value, ctx) => {
    if (value.startsWith(LOCAL_FEED_PREFIX)) {
      const providerId = parseLocalFeedUrl(value);
      if (!providerId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Local feed URL must use local/<provider_id>',
        });
        return;
      }
      if (!hasLocalFeedProvider(providerId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Unknown local feed provider',
        });
      }
      return;
    }

    if (!z.string().url().safeParse(value).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Invalid feed URL',
      });
      return;
    }

    // Reddit is read through Redlib windows: only a subreddit page works (its RSS feeds were shut down).
    if (detectEmbedKind(value) === 'reddit' && !parseSubredditFeedUrl(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Reddit feeds must be a subreddit URL, like https://www.reddit.com/r/listentothis/',
      });
    }

    // YouTube is read through the Data API: only a channel works. Its playlist and user RSS feeds stay plain RSS.
    if (detectEmbedKind(value) === 'youtube' && !isYouTubeRssUrl(value) && !parseYouTubeChannelUrl(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'YouTube feeds must be a channel URL, like https://www.youtube.com/@name',
      });
    }

    // Instagram creator feeds must point to a profile (or its /reels/ tab), not an individual Reel or post.
    if (detectEmbedKind(value) === 'instagram' && !parseInstagramProfileUrl(value)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Instagram feeds must be a profile URL, like https://www.instagram.com/username/',
      });
    }
  })
  // One stored form per subreddit or Instagram creator, so duplicate checks catch URL variants.
  .transform((value) => {
    const sub = parseSubredditFeedUrl(value);
    if (sub) return subredditFeedUrl(sub);
    const ig = parseInstagramProfileUrl(value);
    if (ig) return instagramFeedUrl(ig);
    return value;
  });
export const TopicSchema = z
  .string()
  .min(1)
  .max(50)
  .regex(/^[A-Z0-9_]+$/, 'Topic slug must be uppercase letters, digits, or underscores');
const TopicLabelSchema = z.string().min(1).max(50);

export function isValidTopicFilter(topic: string | undefined): boolean {
  return !topic || topic === 'ALL' || TopicSchema.safeParse(topic).success;
}

export const CreateTopicSchema = z.object({
  slug: TopicSchema,
  label: TopicLabelSchema,
});

export const ReorderTopicsSchema = z.object({
  slugs: z.array(TopicSchema).min(1),
});

/** 'YYYY-MM-DD' that is a real calendar day (a UTC day), or null for no bound. */
const YouTubeDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates must be YYYY-MM-DD')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  }, 'Invalid date')
  .nullable();

/** endDate before startDate is rejected; either may be missing or null. */
const youTubeRangeOk = (v: { startDate?: string | null; endDate?: string | null }) =>
  !v.startDate || !v.endDate || v.startDate <= v.endDate;

const RANGE_ERROR = { message: 'End date is before start date', path: ['endDate'] };
const TOGGLES_ERROR = { message: 'Turn on Recent or Archive', path: ['recent'] };

export const FeedEffortSchema = z.enum(FEED_EFFORTS);

export const CreateFeedSchema = z
  .object({
    name: z.string().min(1).max(100),
    url: FeedUrlSchema,
    topics: z.array(TopicSchema).min(1).max(10),
    effort: FeedEffortSchema.optional(),
    startDate: YouTubeDateSchema.optional(),
    endDate: YouTubeDateSchema.optional(),
    includeShorts: z.boolean().optional(),
    recent: z.boolean().optional(),
    archive: z.boolean().optional(),
  })
  .refine(youTubeRangeOk, RANGE_ERROR)
  .refine((v) => v.recent !== false || v.archive !== false, TOGGLES_ERROR);

export const UpdateFeedSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    topics: z.array(TopicSchema).min(1).max(10).optional(),
    effort: FeedEffortSchema.optional(),
    isActive: z.boolean().optional(),
    /** YOUTUBE feeds only. */
    url: FeedUrlSchema.optional(),
    startDate: YouTubeDateSchema.optional(),
    endDate: YouTubeDateSchema.optional(),
    includeShorts: z.boolean().optional(),
    recent: z.boolean().optional(),
    archive: z.boolean().optional(),
  })
  // Both toggles off is checked against the stored settings in the PATCH handler.
  .refine(youTubeRangeOk, RANGE_ERROR);

export const CreateSavedLinkSchema = z.object({
  url: z.string().url(),
  title: z.string().min(1).max(200),
  topic: TopicSchema,
  notes: z.string().max(1000).optional(),
  saveAsMusic: z.boolean().optional(),
});

export const LookupLinkTitleSchema = z.object({ url: z.string().trim().max(4096).url() });

export const UpdateSavedLinkSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  topic: TopicSchema.optional(),
  notes: z.string().max(1000).optional(),
});

const OptionalHttpUrlSchema = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'URL must use http or https')
  .nullable()
  .optional();

export const SavedMusicKindSchema = z.enum(['track', 'album', 'artist', 'playlist']);
export const SavedMusicSourceSchema = z.enum(['spotify', 'youtube_music', 'listenbrainz', 'rym', 'shazam', 'manual']);

export const LookupSavedMusicSchema = z
  .object({
    input: z.string().trim().max(500).optional(),
    title: z.string().trim().max(200).optional(),
    artist: z.string().trim().max(200).optional(),
    kind: z.enum(['track', 'album']).optional(),
  })
  .refine((v) => Boolean(v.input || v.title || v.artist), {
    message: 'Enter a link, song title, or artist to look up',
  });

export const CreateSavedMusicSchema = z
  .object({
    input: z.string().trim().max(500).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    artist: z.string().trim().min(1).max(200).optional(),
    album: z.string().trim().max(200).nullable().optional(),
    kind: SavedMusicKindSchema.optional(),
    source: SavedMusicSourceSchema.optional(),
    sourceUrl: OptionalHttpUrlSchema,
    spotifyUrl: OptionalHttpUrlSchema,
    youtubeMusicUrl: OptionalHttpUrlSchema,
    musicbrainzUrl: OptionalHttpUrlSchema,
    releaseGroupMbid: z.string().trim().max(100).nullable().optional(),
    artistMbid: z.string().trim().max(100).nullable().optional(),
    coverUrl: OptionalHttpUrlSchema,
    releaseDate: z.string().trim().max(50).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(50)).max(10).optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    topic: TopicSchema.optional(),
    enrich: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.input || (v.title && v.artist)), {
    message: 'Provide either a music link/query or both title and artist',
  });

export const UpdateSavedMusicSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  artist: z.string().trim().min(1).max(200).optional(),
  album: z.string().trim().max(200).nullable().optional(),
  kind: SavedMusicKindSchema.optional(),
  spotifyUrl: OptionalHttpUrlSchema,
  youtubeMusicUrl: OptionalHttpUrlSchema,
  notes: z.string().trim().max(1000).nullable().optional(),
  topic: TopicSchema.optional(),
});

export const DiscoverySettingsSchema = z.object({
  enabled: z.boolean(),
  share: z.number().int().min(0).max(100),
  breadth: z.number().int().min(1).max(20),
}).strict();
export type DiscoverySettings = z.infer<typeof DiscoverySettingsSchema>;

export const DiscoveryActionSchema = z.union([
  z.object({ action: z.enum(['follow', 'dismiss']), feedId: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.enum(['try', 'block']), sub: z.string().regex(/^[a-z0-9_]{2,21}$/) }).strict(),
]);

export const RefreshBodySchema = z.object({
  feedId: z.string().optional(),
});

export const TelemetryEventTypeSchema = z.enum(['pass', 'view', 'open', 'play', 'save', 'hide']);
export type TelemetryEventType = z.infer<typeof TelemetryEventTypeSchema>;

export const TelemetryEventSchema = z.object({
  eventType: TelemetryEventTypeSchema,
  contentKey: z.string().trim().min(1).max(512),
  feedId: z.string().trim().min(1).max(100).nullable().optional(),
  topic: TopicSchema.nullable().optional(),
  effort: FeedEffortSchema.nullable().optional(),
  sessionId: z.string().trim().min(1).max(100).nullable().optional(),
  ts: z.number().int().positive().optional(),
}).strict();
export type TelemetryEventInput = z.infer<typeof TelemetryEventSchema>;

export const TelemetryBatchSchema = z.object({
  events: z.array(TelemetryEventSchema).min(1).max(TELEMETRY_MAX_BATCH),
}).strict();

export const TelemetrySettingsSchema = z.object({
  enabled: z.boolean(),
}).strict();
export type TelemetrySettings = z.infer<typeof TelemetrySettingsSchema>;
