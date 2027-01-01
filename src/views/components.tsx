import type { Child } from 'hono/jsx';
import {
  LISTENBRAINZ_FEED_URL,
  LISTENBRAINZ_FRESH_RELEASES_URL,
  RYM_FEED_URL,
  SAVED_MUSIC_FEED_URL,
} from '../lib/constants';
import { detectEmbedKind, extractInstagramReel, extractRedditPost, extractYouTubeId } from '../lib/embed';
import { computeContentKey } from '../lib/content-key';
import { instagramEmbedUrl, instagramPosterSrc, instagramVideoSrc } from '../lib/instagram-feeds';
import { youtubeMusicSearchUrl } from '../lib/music-resolver';
import type { FeedItemDTO, SavedLinkDTO } from '../lib/queries';
import { redlibThreadPath } from '../lib/reddit-feeds';
import { cachedCoverSrc, shrunkImageSrc } from '../image-cache';
import { redlibUrl } from '../redlib';
import {
  isInstagramMedia,
  isMusicMedia,
  isRedditMedia,
  isSavedLinkMedia,
  isSavedMusicMedia,
  type InstagramMedia,
  type SavedMusicSource,
  type TopicRecord,
} from '../lib/types';
import { decodeEntities, formatRelativeTime, formatUploadDate, reflowText, topicColor } from '../lib/utils';

export function EmptyState({ message }: { message: string }) {
  return (
    <div data-testid="empty-state" class="flex flex-col items-center justify-center py-16 text-center text-muted-foreground">
      <p class="text-sm">{message}</p>
    </div>
  );
}

export function TopicBadge({ topic }: { topic: string }) {
  return (
    <span class="tb" style={`background:${topicColor(topic)}`}>
      {topic}
    </span>
  );
}

/** Shared bottom-sheet / centered modal shell (spec §8.8). Hidden until the client opens it. */
export function Modal({ name, testId, title, children }: { name: string; testId: string; title: string; children: Child }) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
      data-modal={name}
      hidden
      class="modal fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 sm:p-3"
    >
      <form data-form={name} class="sheet w-full max-w-md bg-card border-t-2 border-primary p-4 flex flex-col gap-3">
        <h2 class="font-display text-[26px] leading-none">{title}</h2>
        {children}
        <p class="form-error text-xs text-destructive" hidden></p>
        <div class="flex gap-3 justify-end font-pixel text-lg">
          <button type="button" data-close class="h-10 px-4 border border-border">
            Cancel
          </button>
          <button type="submit" class="h-10 px-4 bg-primary text-primary-foreground disabled:opacity-50">
            {name === 'add-feed' ? 'Add feed' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}

const inputClass = 'h-10 px-3 bg-background border border-border text-base sm:text-sm w-full';
export { inputClass };

export function TopicCheckboxList({ topics, selected = [] }: { topics: TopicRecord[]; selected?: string[] }) {
  if (topics.length === 0) {
    return (
      <div class="rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
        No topics — add one in Manage
      </div>
    );
  }
  return (
    <div class="topic-list rounded-md border border-border bg-background max-h-40 overflow-y-auto">
      {topics.map((t) => (
        <label class="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer active:bg-accent">
          <input
            type="checkbox"
            name="topics"
            value={t.slug}
            checked={selected.includes(t.slug)}
            data-testid={`topic-checkbox-${t.slug}`}
            class="h-4 w-4 accent-primary"
          />
          <span>{t.label}</span>
        </label>
      ))}
    </div>
  );
}

// ---------- feed card ----------

/** Only http(s) links become clickable; a feed could otherwise ship `javascript:` URLs. */
function safeHref(url: string): string | undefined {
  return /^https?:\/\//i.test(url) ? url : undefined;
}

/**
 * Summaries can be whole articles (some are hundreds of KB), so a card carries only an excerpt. A cut one gets a
 * "More" button, which fetches the whole text from /_f/summary/:id.
 */
const SUMMARY_WORDS = 60;

function summaryExcerpt(summary: string): { text: string; cut: boolean } {
  const words = summary.trim().split(/\s+/);
  if (words.length <= SUMMARY_WORDS) return { text: reflowText(summary), cut: false };
  return { text: `${words.slice(0, SUMMARY_WORDS).join(' ')}…`, cut: true };
}

function parseRymMusicRec(item: FeedItemDTO) {
  const prefix = item.author ? `${item.author} - ` : '';
  const albumTitle = item.title.startsWith(prefix) ? item.title.slice(prefix.length) : item.title;
  const parts = (item.summary ?? '')
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean);
  const ratingIndex = parts.findIndex((p) => /^RYM\b/i.test(p));
  if (ratingIndex === 0) {
    return { albumTitle, artistName: item.author, rating: parts[0] ?? null, releaseDate: parts[1] ?? null, genres: parts[2] ?? null };
  }
  return {
    albumTitle,
    artistName: item.author,
    genres: parts[0] ?? null,
    releaseDate: parts[1] ?? null,
    rating: ratingIndex >= 0 ? parts[ratingIndex] : (parts[2] ?? null),
  };
}

const MUSIC_SOURCE_LABELS: Record<SavedMusicSource, string> = {
  spotify: 'Spotify',
  youtube_music: 'YouTube Music',
  listenbrainz: 'ListenBrainz',
  rym: 'RYM',
  shazam: 'Shazam',
  manual: 'Music',
};

function formatMusicYear(releaseDate: string | null): string | null {
  return releaseDate?.match(/\b(1[89]\d{2}|20\d{2})\b/)?.[1] ?? releaseDate ?? null;
}

function formatMusicDate(source: string, releaseDate: string | null): string | null {
  if (source === 'fresh_release' && releaseDate && /^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) {
    return formatUploadDate(`${releaseDate}T00:00:00Z`);
  }
  return formatMusicYear(releaseDate);
}

function MusicCover({ coverUrl }: { coverUrl: string | null }) {
  const safe = coverUrl ? safeHref(coverUrl) : undefined;
  const src = safe ? (cachedCoverSrc(safe) ?? safe) : undefined;
  if (src) {
    return <img class="mcover" src={src} alt="" loading="lazy" decoding="async" width="68" height="68" />;
  }
  return (
    <div class="mcover mcover-empty" aria-hidden="true">
      ♪
    </div>
  );
}

function MusicActionLinks({
  title,
  artist,
  spotifyUrl,
  youtubeMusicUrl,
}: {
  title: string;
  artist: string;
  spotifyUrl: string | null;
  youtubeMusicUrl: string | null;
}) {
  const spHref = spotifyUrl ? safeHref(spotifyUrl) : undefined;
  const ytmHref = (youtubeMusicUrl ? safeHref(youtubeMusicUrl) : undefined) ?? youtubeMusicSearchUrl(`${artist} ${title}`);
  return (
    <div class="music-links">
      {spHref && (
        <a href={spHref} target="_blank" rel="noopener noreferrer" data-testid="spotify-music-link" class="spl">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm4.6 14.4a.75.75 0 0 1-1.03.25c-2.83-1.73-6.39-2.12-10.59-1.16a.75.75 0 1 1-.33-1.46c4.59-1.05 8.53-.6 11.7 1.34.35.22.46.68.25 1.03zm1.23-2.73a.94.94 0 0 1-1.29.31c-3.24-1.99-8.17-2.57-12-1.4a.94.94 0 1 1-.55-1.8c4.37-1.33 9.8-.69 13.53 1.6.44.27.58.85.31 1.29zm.11-2.85c-3.88-2.3-10.28-2.52-13.99-1.39a1.12 1.12 0 1 1-.65-2.15c4.26-1.29 11.33-1.04 15.8 1.61a1.12 1.12 0 0 1-1.16 1.93z" />
          </svg>
          Spotify
        </a>
      )}
      <a
        href={ytmHref}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="youtube-music-feed-item-link"
        class="ytm"
      >
        <img src="/youtube_music_icon.png" alt="" aria-hidden="true" width="16" height="16" />
        YouTube Music
      </a>
    </div>
  );
}

export function SaveMusicModal({ topics }: { topics: TopicRecord[] }) {
  const defaultTopic = topics.some((t) => t.slug === 'MUSIC') ? 'MUSIC' : (topics[0]?.slug ?? '');
  return (
    <Modal name="add-saved-music" testId="add-saved-music-modal" title="Save music">
      <label class="field">
        Paste link or Shazam text
        <div class="flex gap-2">
          <input
            type="text"
            name="input"
            autocomplete="off"
            data-testid="music-lookup-input"
            placeholder="Spotify, YouTube Music, Shazam link, or 'Song by Artist'"
            class={`${inputClass} flex-1 min-w-0`}
          />
          <button
            type="button"
            data-act="lookup-music"
            data-testid="music-lookup-btn"
            class="h-10 px-3 shrink-0 border border-primary text-primary font-pixel text-lg disabled:opacity-50"
          >
            Find
          </button>
        </div>
      </label>
      <p class="text-xs text-muted-foreground" data-music-status hidden></p>
      <div class="mpreview" data-music-preview hidden></div>
      <div class="malts" data-music-alts hidden></div>
      <label class="field">
        Song or album
        <input type="text" name="title" required placeholder="Track or album title" class={inputClass} />
      </label>
      <label class="field">
        Artist
        <input type="text" name="artist" required placeholder="Artist name" class={inputClass} />
      </label>
      <div class="flex gap-2">
        <label class="field flex-1 min-w-0">
          Album
          <input type="text" name="album" placeholder="Optional" class={inputClass} />
        </label>
        <label class="field w-28 shrink-0">
          Type
          <select name="kind" class={inputClass}>
            <option value="track">Song</option>
            <option value="album">Album</option>
            <option value="artist">Artist</option>
            <option value="playlist">Playlist</option>
          </select>
        </label>
      </div>
      <label class="field">
        Topic
        <select name="topic" disabled={topics.length === 0} class={inputClass}>
          {topics.length === 0 && <option value="">No topics — add one in Manage</option>}
          {topics.map((t) => (
            <option value={t.slug} selected={t.slug === defaultTopic}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <label class="field">
        Notes
        <textarea name="notes" placeholder="Optional" rows={2} class="px-3 py-2 bg-background border border-border text-base"></textarea>
      </label>
      <input type="hidden" name="source" value="manual" />
      <input type="hidden" name="sourceUrl" value="" />
      <input type="hidden" name="spotifyUrl" value="" />
      <input type="hidden" name="youtubeMusicUrl" value="" />
      <input type="hidden" name="musicbrainzUrl" value="" />
      <input type="hidden" name="coverUrl" value="" />
      <input type="hidden" name="releaseDate" value="" />
      <input type="hidden" name="tags" value="[]" />
      <input type="hidden" name="enriched" value="0" />
    </Modal>
  );
}

function YouTubeFacade({ id, title, descriptionId }: { id: string; title: string; descriptionId?: string }) {
  return (
    <>
      <div class="yt-box mt-2 aspect-video w-full overflow-hidden bg-muted relative">
        <button
          type="button"
          data-act="yt"
          data-id={id}
          aria-label={`Play: ${title}`}
          class="yt absolute inset-0 w-full h-full"
        >
          <img
            src={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`}
            alt=""
            loading="lazy"
            decoding="async"
            class="absolute inset-0 w-full h-full object-cover"
          />
          <span class="yt-play" aria-hidden="true"></span>
        </button>
      </div>
      <div class="yt-actions">
        {descriptionId && (
          <button data-act="more" data-id={descriptionId} aria-expanded="false" class="more">
            Show description
          </button>
        )}
        <button data-act="landscape" aria-haspopup="dialog">Landscape</button>
      </div>
    </>
  );
}

function formatReelDuration(seconds: number | null): string | null {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function InstagramReelFacade({ media, title }: { media: InstagramMedia; title: string }) {
  const poster = instagramPosterSrc(media.shortcode);
  const video = instagramVideoSrc(media.shortcode);
  const embed = instagramEmbedUrl(media.shortcode);
  const duration = formatReelDuration(media.duration);
  return (
    <div class="ig-stage">
      <div
        class="ig-box relative overflow-hidden bg-black"
        data-testid="instagram-reel-box"
        data-ig-shortcode={media.shortcode}
        data-ig-video={video}
        data-ig-poster={poster}
        data-ig-embed={embed}
      >
        <img class="ig-poster" src={poster} alt="" loading="lazy" decoding="async" />
        <button
          type="button"
          data-act="ig-toggle"
          aria-label={`Play or unmute: ${title}`}
          class="ig-overlay"
        >
          <span class="ig-play" aria-hidden="true"></span>
        </button>
        {duration && <span class="ig-dur" aria-hidden="true">{duration}</span>}
        <button
          type="button"
          data-act="ig-mute"
          aria-label="Unmute Reel"
          aria-pressed="true"
          class="ig-mute"
          hidden
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" class="ig-icon-muted">
            <path d="M11 5L6 9H2v6h4l5 4V5zM22 9l-6 6M16 9l6 6" />
          </svg>
          <svg viewBox="0 0 24 24" aria-hidden="true" class="ig-icon-unmuted">
            <path d="M11 5L6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
          </svg>
        </button>
        <button
          type="button"
          data-act="ig-embed"
          data-ig-embed={embed}
          class="ig-fallback-btn"
        >
          Load Instagram embed
        </button>
      </div>
    </div>
  );
}

function InstagramEmbedPrompt({ shortcode }: { shortcode: string }) {
  const embed = instagramEmbedUrl(shortcode);
  return (
    <div class="ig-embed-wrap mt-2" data-ig-shortcode={shortcode} data-ig-embed={embed}>
      <button type="button" data-act="ig-embed" data-ig-embed={embed} class="ig-embed-btn">
        Load Instagram Reel
      </button>
    </div>
  );
}

/** A post's images as on Reddit: one full width, or a gallery strip that swipes, with an "i / n" counter below it. */
function RedditImages({ images }: { images: string[] }) {
  if (images.length === 1) {
    return (
      <div class="rmedia">
        <img class="rimg" src={shrunkImageSrc(images[0])} loading="lazy" decoding="async" alt="" />
      </div>
    );
  }
  return (
    <>
      <div class="gal">
        {images.map((src) => (
          <img class="rimg" src={shrunkImageSrc(src)} loading="lazy" decoding="async" alt="" />
        ))}
      </div>
      <span class="gal-n">1 / {images.length}</span>
    </>
  );
}

/** A link post's target, shown under the text: "youtube.com ↗". Only http(s) URLs (safeHref) get one. */
function LinkOut({ url }: { url: string }) {
  const href = safeHref(url);
  if (!href) return null;
  return (
    <a class="ext" href={href} target="_blank" rel="noopener noreferrer">
      {new URL(href).host.replace(/^www\./, '')} ↗
    </a>
  );
}

export function FeedCard({ item: raw, now, topicLabel }: { item: FeedItemDTO; now: Date; topicLabel?: string }) {
  const item = { ...raw, title: decodeEntities(raw.title), summary: raw.summary && decodeEntities(raw.summary) };
  const topic = item.feedTopics[0];
  const isRym = item.feedUrl === RYM_FEED_URL || item.guid.startsWith('rym-album-');
  const music = isMusicMedia(item.media) ? item.media : null;
  const savedMusic = isSavedMusicMedia(item.media) ? item.media : null;
  const savedLink = isSavedLinkMedia(item.media) ? item.media : null;
  const isMusicCard =
    isRym ||
    Boolean(music) ||
    Boolean(savedMusic) ||
    item.feedUrl === LISTENBRAINZ_FEED_URL ||
    item.feedUrl === LISTENBRAINZ_FRESH_RELEASES_URL ||
    item.feedUrl === SAVED_MUSIC_FEED_URL;
  const kind = isMusicCard ? null : detectEmbedKind(item.link);
  // A reddit.com thread opens in the Redlib sheet (needs Redlib); a subreddit feed's post also carries its media.
  const reddit = kind === 'reddit' && redlibUrl() ? extractRedditPost(item.link) : null;
  const thread = reddit && redlibThreadPath(reddit);
  const media = reddit && isRedditMedia(item.media) ? item.media : null;
  const instagram = isInstagramMedia(item.media) ? item.media : null;
  const igLinkRef = !instagram && kind === 'instagram' ? extractInstagramReel(item.link) : null;
  const isInstagramCard = Boolean(instagram || igLinkRef);
  const youTubeId = kind === 'youtube' ? extractYouTubeId(item.link) : media?.url ? extractYouTubeId(media.url) : null;
  const rym = isRym ? parseRymMusicRec(item) : null;
  const shownTitle = rym ? rym.albumTitle : item.title;
  // For direct YouTube links the summary is a video description. Instagram Reels show title + maximized video only.
  const text = isMusicCard || isInstagramCard ? null : item.summary?.trim();
  const videoDescription = kind === 'youtube' && !!youTubeId && !!text;
  const summary = text && !videoDescription ? summaryExcerpt(text) : null;
  const name = item.feedName || (isRym ? 'Rate Your Music' : music ? 'ListenBrainz' : savedMusic ? 'Saved Music' : savedLink ? 'Saved' : 'Unknown');
  const savedTitle = music && item.author ? `${item.author} - ${shownTitle}` : raw.title !== shownTitle ? raw.title : undefined;
  const savedMusicSubtitle = savedMusic
    ? [
        savedMusic.album && savedMusic.album.toLowerCase() !== shownTitle.toLowerCase() ? savedMusic.album : null,
        savedMusic.tags.length ? savedMusic.tags.join(', ') : null,
        formatMusicYear(savedMusic.releaseDate),
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  const meta = (sourceName: Child) => (
    <div class="meta">
      {sourceName}
      {topic && <span class="tag">{topicLabel ?? topic}</span>}
      {savedMusic && <span class="msrc">{MUSIC_SOURCE_LABELS[savedMusic.source]}</span>}
      <time datetime={item.publishedAt}>
        {formatRelativeTime(item.publishedAt, now)}
        {item.uploadedAt && ` · uploaded ${formatUploadDate(item.uploadedAt)}`}
      </time>
      {!!item.discovery?.via.length && (
        <span class="via">via r/{item.discovery.via[0]}{item.discovery.via.length > 1 && ` (+${item.discovery.via.length - 1})`}</span>
      )}
    </div>
  );

  const replies = thread && (
    <div class="replies">
      {media?.score && <span>↑ {media.score}</span>}
      <button data-sheet={thread} data-testid="comments-btn">
        {media?.comments == null ? 'Comments' : `${media.comments} ${media.comments === 1 ? 'comment' : 'comments'}`}
      </button>
    </div>
  );

  const contentKey = computeContentKey({
    link: item.link,
    feedId: item.feedId,
    feedUrl: item.feedUrl,
    guid: item.guid,
  });

  // The client reads the link from the first <a href> and the title from the <h3>
  // unless data-title says otherwise. On a subreddit post the meta row sits
  // outside the link, so its subreddit button is not inside an <a>.
  return (
    <article
      data-testid="feed-card"
      data-content-key={contentKey}
      data-source-feed={item.feedId}
      data-topic={topic}
      data-effort={item.effort}
      data-title={savedTitle}
      data-href={safeHref(item.link) ? undefined : item.link}
      data-trial={item.discovery ? item.feedId : undefined}
      data-saved-music-card={savedMusic ? '1' : undefined}
      data-saved-link-card={savedLink ? '1' : undefined}
      data-id={savedLink?.savedLinkId}
      data-music-id={savedMusic?.savedMusicId}
      class={`card fc${savedMusic ? ' smc' : ''}${instagram ? ' ig-card' : ''}${youTubeId || media?.images.length || media?.video || instagram ? ' embed' : ''}${item.discovery ? ' dc' : ''}`}
      aria-label={item.discovery ? 'Recommended post' : undefined}
      style={`--topic:${topicColor(topic)}`}
    >
      <div class="tile">
        {media &&
          meta(
            <button data-sheet={`/r/${reddit!.subreddit}`} class="sub">
              {name}
            </button>,
          )}
        <a href={safeHref(item.link)} target="_blank" rel="noopener noreferrer" data-sheet={media ? thread : undefined} class="cl">
          {!media && meta(<b>{name}</b>)}
          {savedMusic ? (
            <div class="mcard">
              <MusicCover coverUrl={savedMusic.coverUrl} />
              <div class="minfo">
                <h3>{shownTitle}</h3>
                {item.author && <p class="artist">{item.author}</p>}
                {savedMusicSubtitle && <p class="mmeta">{savedMusicSubtitle}</p>}
              </div>
            </div>
          ) : music ? (
            <div class="mcard">
              {music.coverUrl && safeHref(music.coverUrl) && (
                <img
                  class="mcover"
                  src={cachedCoverSrc(music.coverUrl) ?? safeHref(music.coverUrl)}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  width="68"
                  height="68"
                />
              )}
              <div class="minfo">
                <h3>{shownTitle}</h3>
                {item.author && <p class="artist">{item.author}</p>}
                <p class="mreason">{music.reason}</p>
                {(music.tags?.length || music.releaseDate) && (
                  <p class="mmeta">
                    {[music.tags?.join(', ') || null, formatMusicDate(music.source, music.releaseDate)].filter(Boolean).join(' · ')}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <>
              <h3>{shownTitle}</h3>
              {rym ? (
                <>
                  {rym.artistName && <p class="artist">{rym.artistName}</p>}
                  <div class="rym">
                    {rym.genres && <p>{rym.genres}</p>}
                    {rym.releaseDate && <p class="m">{rym.releaseDate}</p>}
                    {rym.rating && <p class="m">{rym.rating}</p>}
                  </div>
                </>
              ) : (
                summary && <p class="sum">{summary.text}</p>
              )}
            </>
          )}
        </a>
        {(savedMusic?.notes || savedLink?.notes) && <p class="notes">{savedMusic?.notes ?? savedLink?.notes}</p>}
        {summary?.cut && (
          <button data-act="more" data-id={item.id} aria-expanded="false" class="more">
            More
          </button>
        )}
        {media?.video ? (
          <div class="rmedia">
            <video
              class="rvid"
              controls
              playsinline
              preload="none"
              poster={media.video.poster ? shrunkImageSrc(media.video.poster) : undefined}
              src={media.video.src}
            ></video>
          </div>
        ) : media?.images.length ? (
          <RedditImages images={media.images} />
        ) : instagram ? (
          <InstagramReelFacade media={instagram} title={item.title} />
        ) : igLinkRef ? (
          <InstagramEmbedPrompt shortcode={igLinkRef.shortcode} />
        ) : (
          youTubeId && <YouTubeFacade id={youTubeId} title={item.title} descriptionId={videoDescription ? item.id : undefined} />
        )}
        {media?.url && !youTubeId && <LinkOut url={media.url} />}
        <div class="acts">
          {savedMusic ? (
            <>
              <button
                data-act="delete-saved-music"
                data-music-id={savedMusic.savedMusicId}
                data-testid="saved-music-delete"
                class="d"
              >
                Delete
              </button>
              <MusicActionLinks
                title={shownTitle}
                artist={item.author ?? ''}
                spotifyUrl={savedMusic.spotifyUrl}
                youtubeMusicUrl={savedMusic.youtubeMusicUrl}
              />
            </>
          ) : savedLink ? (
            <>
              <button
                data-act="delete-saved"
                data-testid="saved-link-delete"
                class="d"
              >
                Delete
              </button>
              {replies}
              <div class="tools">
                <button data-act="archive" data-testid="archive-feed-item-btn">archive.*</button>
                <button data-act="press">press released</button>
              </div>
            </>
          ) : (
            <>
              {item.discovery && (
                <>
                  {replies}
                  <div class="trial-actions">
                    <button data-act="follow">{item.discovery.saves >= 2 ? `Follow ${name}?` : 'Follow'}</button>
                    <button data-act="dismiss">Not for me</button>
                  </div>
                </>
              )}
              {topic && (
                <button data-act="save" data-save-music={rym || music ? '1' : undefined} data-testid="save-feed-item-btn">
                  {rym || music ? 'Save music' : 'Save'}
                </button>
              )}
              <button data-act="hide" data-testid="hide-feed-item-btn">Hide</button>
              {(rym || music) && shownTitle && (
                <button
                  type="button"
                  data-act="preview"
                  data-artist={rym ? (rym.artistName ?? '') : (item.author ?? '')}
                  data-album={shownTitle}
                  data-testid="preview-music-btn"
                  aria-expanded="false"
                >
                  Preview
                </button>
              )}
              {!item.discovery && replies}
              {rym ? (
                <a
                  href={youtubeMusicSearchUrl(rym.albumTitle)}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="youtube-music-feed-item-link"
                  class="ytm"
                >
                  <img src="/youtube_music_icon.png" alt="" aria-hidden="true" width="16" height="16" />
                  YouTube Music
                </a>
              ) : music ? (
                <a
                  href={youtubeMusicSearchUrl(`${item.author ?? ''} ${shownTitle}`)}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="youtube-music-feed-item-link"
                  class="ytm"
                >
                  <img src="/youtube_music_icon.png" alt="" aria-hidden="true" width="16" height="16" />
                  YouTube Music
                </a>
              ) : (
                <div class="tools">
                  <button data-act="archive" data-testid="archive-feed-item-btn">archive.*</button>
                  <button data-act="press">press released</button>
                </div>
              )}
            </>
          )}
          <span class="err" hidden></span>
        </div>
      </div>
    </article>
  );
}

/** The one full-screen Redlib sheet: a bar and an empty body; the client adds a fresh frame each time it opens. */
export function RedlibViewer() {
  if (!redlibUrl()) return null;
  return (
    <div data-testid="redlib-viewer" class="viewer" hidden role="dialog" aria-modal="true" aria-label="Reddit">
      <div class="viewer-bar">
        <b class="viewer-title"></b>
        <button data-act="close-viewer">Close</button>
      </div>
      <div class="viewer-body"></div>
    </div>
  );
}

export function SavedLinkCard({ link, now, topicLabel }: { link: SavedLinkDTO; now: Date; topicLabel?: string }) {
  const music = link.music ?? null;
  if (music) {
    const subtitle = [
      music.album && music.album.toLowerCase() !== music.title.toLowerCase() ? music.album : null,
      music.tags.length ? music.tags.join(', ') : null,
      formatMusicYear(music.releaseDate),
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <article
        data-testid="saved-link-card"
        data-saved-music-card="1"
        data-id={link.id}
        data-music-id={music.id}
        data-href={safeHref(link.url) ? undefined : link.url}
        class="card sc smc"
        style={`--topic:${topicColor(link.topic)}`}
      >
        <div class="tile">
          <div class="meta">
            <span class="tag">{topicLabel ?? link.topic}</span>
            <span class="msrc">{MUSIC_SOURCE_LABELS[music.source]}</span>
            <time datetime={link.savedAt}>{formatRelativeTime(link.savedAt, now)}</time>
          </div>
          <a href={safeHref(link.url)} target="_blank" rel="noopener noreferrer" class="cl">
            <div class="mcard">
              <MusicCover coverUrl={music.coverUrl} />
              <div class="minfo">
                <h3>{decodeEntities(music.title)}</h3>
                <p class="artist">{decodeEntities(music.artist)}</p>
                {subtitle && <p class="mmeta">{subtitle}</p>}
              </div>
            </div>
          </a>
          {link.notes && <p class="notes">{link.notes}</p>}
          <div class="acts">
            <button data-act="delete-saved" data-testid="saved-link-delete" class="d">Delete</button>
            <MusicActionLinks
              title={music.title}
              artist={music.artist}
              spotifyUrl={music.spotifyUrl}
              youtubeMusicUrl={music.youtubeMusicUrl}
            />
          </div>
        </div>
      </article>
    );
  }
  return (
    <article
      data-testid="saved-link-card"
      data-id={link.id}
      data-href={safeHref(link.url) ? undefined : link.url}
      class="card sc"
      style={`--topic:${topicColor(link.topic)}`}
    >
      <div class="tile">
        <div class="meta">
          <span class="tag">{topicLabel ?? link.topic}</span>
          <time datetime={link.savedAt}>{formatRelativeTime(link.savedAt, now)}</time>
        </div>
        <a href={safeHref(link.url)} target="_blank" rel="noopener noreferrer" class="cl">
          <h3>{decodeEntities(link.title)}</h3>
        </a>
        {link.notes && <p class="notes">{link.notes}</p>}
        <div class="acts">
          <button data-act="delete-saved" data-testid="saved-link-delete" class="d">Delete</button>
          <div class="tools">
            <button data-act="archive">archive.*</button>
            <button data-act="press">press released</button>
          </div>
        </div>
      </div>
    </article>
  );
}
