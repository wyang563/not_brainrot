/** REDDIT: a subreddit read through Redlib (src/redlib.ts). YOUTUBE: a channel read through the YouTube Data API. INSTAGRAM: a creator's Reels read with INSTAGRAM_COOKIE. */
export type FeedSourceKind = 'RSS' | 'LOCAL' | 'REDDIT' | 'YOUTUBE' | 'INSTAGRAM';
export type FeedEffort = 'low' | 'medium' | 'high';
export type EffortFilter = 'all' | 'quick' | 'high';

export type Topic = string;

/** Which nav pill is active; derived from the path, never a URL param. */
export type FilterType = 'FEED' | 'SAVED';
export type SortOrder = 'recommended' | 'new' | 'random';

export interface TopicRecord {
  slug: string;
  label: string;
  createdAt: string;
}

/** SQLite Feed row, before converting timestamps, flags and YouTube settings for the API. */
export interface FeedRow {
  id: string;
  name: string;
  url: string;
  sourceKind: string;
  effort: string;
  isActive: number;
  fetchErrorCount: number;
  lastFetched: number | null;
  createdAt: number;
  updatedAt: number;
  discovery: number;
  subscribers: number | null;
  relatedScannedAt: number | null;
  emptyStreak: number;
  lastSoloAttempt: number | null;
  publishedAfter: number | null;
  publishedBefore: number | null;
  includeShorts: number | null;
  showRecent: number | null;
  showArchive: number | null;
}

export interface Feed {
  id: string;
  name: string;
  url: string;
  sourceKind: FeedSourceKind;
  effort: FeedEffort;
  topics: Topic[];
  isActive: boolean;
  fetchErrorCount: number;
  lastFetched: string | null;
  createdAt: string;
  /** Set only when sourceKind is YOUTUBE. */
  youtube: YouTubeFeedInfo | null;
}

/** A YOUTUBE feed's settings as the API takes them. */
export interface YouTubeSettings {
  /** Show the channel's newest RSS videos. */
  recent: boolean;
  /** Pick videos from the channel's archive on each refresh. */
  archive: boolean;
  includeShorts: boolean;
  /** 'YYYY-MM-DD' UTC day, or null for no lower bound; filters archive picks only. */
  startDate: string | null;
  /** 'YYYY-MM-DD' UTC day (inclusive), or null for no upper bound; filters archive picks only. */
  endDate: string | null;
}

/** A YOUTUBE feed's settings as the API returns them: the settings plus the channel's archive. */
export interface YouTubeFeedInfo extends YouTubeSettings {
  /** Videos in YouTubeVideo for this channel. */
  archiveSize: number;
  /** The back catalog fill finished. */
  archiveFilled: boolean;
  /** The last fill's failure reason, or null. */
  archiveError: string | null;
}

/** A YOUTUBE feed's settings as stored on Feed: ms, publishedBefore exclusive. */
export interface YouTubeFeedOptions {
  recent: boolean;
  archive: boolean;
  includeShorts: boolean;
  publishedAfter: number | null;
  publishedBefore: number | null;
}

/** What a Reddit post shows besides its text. Stored as JSON in FeedItem.media; paths are same-origin Redlib paths. */
export interface RedditMedia {
  /** Every image, in order (one, or a gallery), e.g. /preview/pre/abc.jpeg?width=1080&… */
  images: string[];
  video: { src: string; poster: string | null } | null;
  /** A link post's target (a YouTube URL, an article), absolute http(s). */
  url: string | null;
  /** The net score as Redlib gives it ("18"), or null when the subreddit hides it. */
  score: string | null;
  comments: number | null;
}

export type MusicRecSource = 'weekly_exploration' | 'bridge' | 'similar' | 'deep_cut' | 'fresh_release';

/** Metadata for a ListenBrainz album recommendation card. Stored as JSON in FeedItem.media. */
export interface MusicMedia {
  kind: 'music';
  releaseGroupMbid: string;
  artistMbid: string;
  releaseDate: string | null;
  coverUrl: string | null;
  reason: string;
  source: MusicRecSource;
  tags?: string[];
}

export type SavedMusicKind = 'track' | 'album' | 'artist' | 'playlist';
export type SavedMusicSource = 'spotify' | 'youtube_music' | 'listenbrainz' | 'rym' | 'shazam' | 'manual';

/** Metadata for a compiled Saved Music feed card. Stored as JSON in FeedItem.media. */
export interface SavedMusicMedia {
  kind: 'saved_music';
  savedMusicId: string;
  savedLinkId: string;
  musicKind: SavedMusicKind;
  source: SavedMusicSource;
  album: string | null;
  coverUrl: string | null;
  spotifyUrl: string | null;
  youtubeMusicUrl: string | null;
  musicbrainzUrl: string | null;
  releaseGroupMbid: string | null;
  artistMbid: string | null;
  releaseDate: string | null;
  tags: string[];
  notes: string | null;
}

/** Metadata for an Instagram Reel card. Stored as JSON in FeedItem.media. */
export interface InstagramMedia {
  kind: 'instagram';
  shortcode: string;
  mediaId: string | null;
  username: string;
  posterUrl: string | null;
  videoUrl: string | null;
  videoExpiresAt: number | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  likeCount: number | null;
  commentCount: number | null;
  playCount: number | null;
}

/** Metadata for a saved link card rendered in the feed stream. Stored as JSON in FeedItem.media. */
export interface SavedLinkMedia {
  kind: 'saved_link';
  savedLinkId: string;
  notes: string | null;
}

export type FeedItemMedia = RedditMedia | MusicMedia | SavedMusicMedia | SavedLinkMedia | InstagramMedia;

export function isMusicMedia(media: FeedItemMedia | null | undefined): media is MusicMedia {
  return Boolean(media && 'kind' in media && media.kind === 'music');
}

export function isSavedMusicMedia(media: FeedItemMedia | null | undefined): media is SavedMusicMedia {
  return Boolean(media && 'kind' in media && media.kind === 'saved_music');
}

export function isSavedLinkMedia(media: FeedItemMedia | null | undefined): media is SavedLinkMedia {
  return Boolean(media && 'kind' in media && media.kind === 'saved_link');
}

export function isInstagramMedia(media: FeedItemMedia | null | undefined): media is InstagramMedia {
  return Boolean(media && 'kind' in media && media.kind === 'instagram');
}

export function isRedditMedia(media: FeedItemMedia | null | undefined): media is RedditMedia {
  return Boolean(media && !('kind' in media));
}

export interface FeedItem {
  id: string;
  feedId: string;
  guid: string;
  title: string;
  link: string;
  summary: string | null;
  author: string | null;
  publishedAt: string;
  feedName?: string;
  feedUrl?: string;
  feedTopics?: Topic[];
  effort?: FeedEffort;
  media?: FeedItemMedia | null;
  /** A YouTube video's upload date (ISO), shown beside the card's time; null otherwise. */
  uploadedAt?: string | null;
}

export interface SavedMusic {
  id: string;
  savedLinkId: string;
  title: string;
  artist: string;
  album: string | null;
  kind: SavedMusicKind;
  source: SavedMusicSource;
  sourceUrl: string;
  spotifyUrl: string | null;
  youtubeMusicUrl: string | null;
  musicbrainzUrl: string | null;
  releaseGroupMbid: string | null;
  artistMbid: string | null;
  coverUrl: string | null;
  releaseDate: string | null;
  tags: string[];
  notes: string | null;
  topic: Topic;
  savedAt: string;
  updatedAt: string;
}

export interface SavedLink {
  id: string;
  url: string;
  title: string;
  topic: Topic;
  notes: string | null;
  savedAt: string;
  music?: SavedMusic | null;
}
