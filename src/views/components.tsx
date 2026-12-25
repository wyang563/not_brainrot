import type { Child } from 'hono/jsx';
import { LISTENBRAINZ_FEED_URL, LISTENBRAINZ_FRESH_RELEASES_URL, RYM_FEED_URL } from '../lib/constants';
import { detectEmbedKind, extractRedditPost, extractYouTubeId } from '../lib/embed';
import type { FeedItemDTO, SavedLinkDTO } from '../lib/queries';
import { redlibThreadPath } from '../lib/reddit-feeds';
import { shrunkImageSrc } from '../image-cache';
import { redlibUrl } from '../redlib';
import { isMusicMedia, isRedditMedia, type TopicRecord } from '../lib/types';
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

function youtubeMusicSearchUrl(query: string): string {
  return `https://music.youtube.com/search?q=${query.trim().split(/\s+/).map(encodeURIComponent).join('+')}`;
}

function formatMusicDate(source: string, releaseDate: string | null): string | null {
  if (source === 'fresh_release' && releaseDate && /^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) {
    return formatUploadDate(`${releaseDate}T00:00:00Z`);
  }
  return releaseDate?.match(/\b(1[89]\d{2}|20\d{2})\b/)?.[1] ?? releaseDate ?? null;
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

/** A post's images as on Reddit: one full width, or a gallery strip that swipes, with an "i / n" counter below it. */
function RedditImages({ images }: { images: string[] }) {
  if (images.length === 1) return <img class="rimg" src={shrunkImageSrc(images[0])} loading="lazy" decoding="async" alt="" />;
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
  const isMusicCard =
    isRym || Boolean(music) || item.feedUrl === LISTENBRAINZ_FEED_URL || item.feedUrl === LISTENBRAINZ_FRESH_RELEASES_URL;
  const kind = isMusicCard ? null : detectEmbedKind(item.link);
  // A reddit.com thread opens in the Redlib sheet (needs Redlib); a subreddit feed's post also carries its media.
  const reddit = kind === 'reddit' && redlibUrl() ? extractRedditPost(item.link) : null;
  const thread = reddit && redlibThreadPath(reddit);
  const media = reddit && isRedditMedia(item.media) ? item.media : null;
  const youTubeId = kind === 'youtube' ? extractYouTubeId(item.link) : media?.url ? extractYouTubeId(media.url) : null;
  const rym = isRym ? parseRymMusicRec(item) : null;
  const shownTitle = rym ? rym.albumTitle : item.title;
  // For direct YouTube links the summary is a video description. A Reddit embed has its own post text.
  const text = isMusicCard ? null : item.summary?.trim();
  const videoDescription = kind === 'youtube' && !!youTubeId && !!text;
  const summary = text && !videoDescription ? summaryExcerpt(text) : null;
  const name = item.feedName || (isRym ? 'Rate Your Music' : music ? 'ListenBrainz' : 'Unknown');
  const savedTitle = music && item.author ? `${item.author} - ${shownTitle}` : raw.title !== shownTitle ? raw.title : undefined;
  const meta = (sourceName: Child) => (
    <div class="meta">
      {sourceName}
      {topic && <span class="tag">{topicLabel ?? topic}</span>}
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

  // The client reads the link from the first <a href> and the title from the <h3>
  // unless data-title says otherwise. On a subreddit post the meta row sits
  // outside the link, so its subreddit button is not inside an <a>.
  return (
    <article
      data-testid="feed-card"
      data-topic={topic}
      data-title={savedTitle}
      data-href={safeHref(item.link) ? undefined : item.link}
      data-trial={item.discovery ? item.feedId : undefined}
      class={`card fc${youTubeId || media?.images.length || media?.video ? ' embed' : ''}${item.discovery ? ' dc' : ''}`}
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
          {music ? (
            <div class="mcard">
              {music.coverUrl && safeHref(music.coverUrl) && (
                <img
                  class="mcover"
                  src={safeHref(music.coverUrl)}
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
        {summary?.cut && (
          <button data-act="more" data-id={item.id} aria-expanded="false" class="more">
            More
          </button>
        )}
        {media?.video ? (
          <video
            class="rvid"
            controls
            playsinline
            preload="none"
            poster={media.video.poster ? shrunkImageSrc(media.video.poster) : undefined}
            src={media.video.src}
          ></video>
        ) : media?.images.length ? (
          <RedditImages images={media.images} />
        ) : (
          youTubeId && <YouTubeFacade id={youTubeId} title={item.title} descriptionId={videoDescription ? item.id : undefined} />
        )}
        {media?.url && !youTubeId && <LinkOut url={media.url} />}
        <div class="acts">
          {item.discovery && (
            <>
              {replies}
              <div class="trial-actions">
                <button data-act="follow">{item.discovery.saves >= 2 ? `Follow ${name}?` : 'Follow'}</button>
                <button data-act="dismiss">Not for me</button>
              </div>
            </>
          )}
          {topic && <button data-act="save" data-testid="save-feed-item-btn">Save</button>}
          <button data-act="hide" data-testid="hide-feed-item-btn">Hide</button>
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
