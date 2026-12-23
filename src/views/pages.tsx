import type { Child } from 'hono/jsx';
import { TRIAL_GROUP_SIZE } from '../lib/constants';
import type { Candidate, Trial } from '../lib/discovery';
import type { DiscoverySettings } from '../lib/validations';
import type { FeedDTO, FeedItemDTO, FeedOption, SavedLinkDTO } from '../lib/queries';
import type { FilterType, SortOrder, TopicRecord, YouTubeFeedInfo } from '../lib/types';
import { PageDocument } from './document';
import {
  EmptyState,
  FeedCard,
  Modal,
  RedlibViewer,
  SavedLinkCard,
  TopicBadge,
  TopicCheckboxList,
  inputClass,
} from './components';

const TYPE_OPTIONS: { value: FilterType; label: string }[] = [
  { value: 'FEED', label: 'Feed' },
  { value: 'SAVED', label: 'Saved' },
];

const SORT_LABELS = { recommended: 'Hot', new: 'New' } as const;

/** URL for a topic view, optionally narrowed to a single feed on the Feed page. */
function viewHref(type: FilterType, topic: string, feedId?: string): string {
  const path = type === 'SAVED' ? '/saved' : '/';
  const sp = new URLSearchParams();
  if (topic !== 'ALL') sp.set('topic', topic);
  if (feedId) sp.set('feedId', feedId);
  const q = sp.toString();
  return q ? `${path}?${q}` : path;
}

export function Document({ children }: { children: Child }) {
  return (
    <PageDocument includeAppScript>
      <div id="app" data-rendered={Date.now()}>
        {children}
      </div>
      {/* Outside #app, so view swaps keep it (client/app.ts openViewer). */}
      <RedlibViewer />
    </PageDocument>
  );
}

export function NavBar({ path, topic, topics, discover }: { path: string; topic: string; topics: TopicRecord[]; discover: boolean }) {
  const onFeedRoute = path === '/' || path === '/saved';
  const showTypeRow = onFeedRoute || path === '/led';
  const type: FilterType | 'LED' = path === '/saved' ? 'SAVED' : path === '/led' ? 'LED' : 'FEED';
  return (
    <header
      data-testid="nav-bar"
      class="nav sticky top-0 z-40 border-b border-border"
      style="padding-top:env(safe-area-inset-top)"
    >
      <div class="mx-auto max-w-2xl px-3 pt-2.5 pb-2 flex items-center justify-between gap-2">
        <a href="/" data-nav class="font-bold text-2xl tracking-tight">
          Not Brain Rot
        </a>
        <div class="flex items-center gap-3">
          {/* Rendered on; the client sets aria-pressed from localStorage on every render (client/youtube.ts watchVideos). */}
          <button type="button" data-act="autoplay" data-testid="autoplay-toggle" aria-pressed="true" class="autoplay text-sm px-1 py-1">
            Autoplay
          </button>
          <a
            href="/manage"
            data-nav
            data-testid="nav-manage-link"
            class={`text-sm px-1 py-1 ${path.startsWith('/manage') ? 'text-foreground' : 'text-muted-foreground'}`}
          >
            Manage
          </a>
        </div>
      </div>
      {showTypeRow && (
        <div class="mx-auto max-w-2xl">
          <div class="pill-row flex gap-2 overflow-x-auto scrollbar-hide px-3 pb-2" data-testid="type-filter-row">
            {TYPE_OPTIONS.map((opt) => (
              <a
                href={viewHref(opt.value, topic)}
                data-nav
                data-testid={`type-pill-${opt.value}`}
                aria-current={type === opt.value ? 'true' : undefined}
                class="pill type-pill shrink-0 inline-flex items-center justify-center h-9 min-w-[64px] px-3.5 rounded-full text-sm border"
              >
                {opt.label}
              </a>
            ))}
            <a
              href="/led"
              data-nav
              data-testid="type-pill-LED"
              aria-current={type === 'LED' ? 'true' : undefined}
              class="pill type-pill shrink-0 inline-flex items-center justify-center h-9 min-w-[64px] px-3.5 rounded-full text-sm border"
            >
              LED
            </a>
          </div>
          {onFeedRoute && (
            <div class="pill-row flex gap-2 overflow-x-auto scrollbar-hide px-3 pb-2.5" data-testid="topic-filter-row">
              {[{ slug: 'ALL', label: 'All' }, ...topics].map((t) => (
                <a
                  href={viewHref(type as FilterType, t.slug)}
                  data-nav
                  data-testid={`topic-pill-${t.slug}`}
                  aria-current={!discover && topic === t.slug ? 'true' : undefined}
                  class="pill topic-pill shrink-0 inline-flex items-center h-8 px-3 rounded-full text-xs border"
                >
                  {t.label}
                </a>
              ))}
              {path === '/' && (
                <a href="/?discover=1" data-nav data-testid="discover-pill" aria-current={discover ? 'true' : undefined}
                  class="pill topic-pill shrink-0 inline-flex items-center h-8 px-3 rounded-full text-xs border border-dashed">
                  Discover
                </a>
              )}
            </div>
          )}
        </div>
      )}
    </header>
  );
}

export function Main({ children }: { children: Child }) {
  return <main class="mx-auto max-w-2xl px-3 pb-10">{children}</main>;
}

/** Cards plus the infinite-scroll sentinel. Also returned on its own by /_f/items. */
export function FeedItemsChunk({
  items,
  nextCursor,
  query,
  now,
}: {
  items: FeedItemDTO[];
  nextCursor: string | null;
  query: string;
  now: Date;
}) {
  return (
    <>
      {items.map((item) => (
        <FeedCard item={item} now={now} />
      ))}
      <div data-testid="sentinel" class="sentinel h-8" data-cursor={nextCursor ?? undefined} data-q={query}></div>
    </>
  );
}

export function FeedPage({
  topic,
  feedId,
  feeds = [],
  sort,
  data,
  discover,
}: {
  discover: boolean;
  topic: string;
  feedId?: string;
  feeds?: FeedOption[];
  sort: SortOrder;
  data: { items: FeedItemDTO[]; nextCursor: string | null } | { error: string };
}) {
  const now = new Date();
  const sp = new URLSearchParams({ sort });
  if (topic !== 'ALL') sp.set('topic', topic);
  if (feedId) sp.set('feedId', feedId);
  const showFeedsMenu = topic !== 'ALL' && feeds.length > 0;
  const selectedFeed = showFeedsMenu && feedId ? feeds.find((f) => f.id === feedId) : undefined;
  return (
    <div class="flex flex-col gap-3 pt-3" data-testid="feed-list" data-view="feed" data-current-sort={sort}>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-act="refresh"
          data-testid="refresh-button"
          data-feed-id={selectedFeed?.id}
          class="shrink-0 h-9 px-3.5 rounded-full text-sm border border-border bg-transparent active:bg-accent disabled:opacity-50"
        >
          {selectedFeed ? 'Refresh feed' : 'Refresh feeds'}
        </button>
        {!discover && (
          <>
            <button
              type="button"
              data-act="shuffle"
              data-testid="shuffle-button"
              aria-pressed={sort === 'random' ? 'true' : 'false'}
              class="shuffle shrink-0 h-9 px-3.5 rounded-full text-sm border border-border bg-transparent"
            >
              Shuffle
            </button>
            <div class="seg flex shrink-0 rounded-full border border-border overflow-hidden text-sm" role="tablist">
              {(['recommended', 'new'] as const).map((s) => (
                <button
                  type="button"
                  role="tab"
                  data-sort={s}
                  data-testid={`sort-${s}`}
                  aria-selected={sort === s ? 'true' : 'false'}
                  class="h-9 px-3.5"
                >
                  {SORT_LABELS[s]}
                </button>
              ))}
            </div>
          </>
        )}
        {showFeedsMenu && (
          <button
            type="button"
            data-act="toggle-feeds"
            data-testid="feeds-menu-button"
            data-active={selectedFeed ? 'true' : undefined}
            aria-expanded="false"
            aria-controls="feed-picker-menu"
            class="feeds-btn shrink-0 inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-sm border border-border bg-transparent max-w-[180px]"
          >
            <span class="truncate">{selectedFeed ? selectedFeed.name : 'Feeds'}</span>
            <span class="chev" aria-hidden="true">▾</span>
          </button>
        )}
        <span class="text-xs text-muted-foreground ml-auto whitespace-nowrap" data-testid="refresh-status" hidden></span>
      </div>
      {showFeedsMenu && (
        <div
          id="feed-picker-menu"
          data-testid="feed-picker-menu"
          hidden
          class="feed-menu rounded-lg border border-border bg-card p-2.5 flex flex-wrap gap-2 max-h-56 overflow-y-auto"
        >
          <a
            href={viewHref('FEED', topic)}
            data-nav
            data-testid="feed-pill-ALL"
            aria-current={!selectedFeed ? 'true' : undefined}
            class="pill topic-pill inline-flex items-center h-8 px-3 rounded-full text-xs border"
          >
            All
          </a>
          {feeds.map((f) => (
            <a
              href={viewHref('FEED', topic, f.id)}
              data-nav
              data-testid={`feed-pill-${f.id}`}
              aria-current={selectedFeed?.id === f.id ? 'true' : undefined}
              class="pill topic-pill inline-flex items-center h-8 px-3 rounded-full text-xs border max-w-full"
            >
              <span class="truncate">{f.name}</span>
            </a>
          ))}
        </div>
      )}
      <div class="feed-items flex flex-col gap-3">
        {'error' in data ? (
          <EmptyState message="Failed to load feed." />
        ) : data.items.length === 0 ? (
          discover ? (
            <div class="text-center text-sm py-12 text-muted-foreground" data-testid="empty-state">
              No trial posts yet. <a href="/manage" data-nav class="text-primary">Manage recommendations</a>
            </div>
          ) : <EmptyState message="No items match these filters yet." />
        ) : (
          <FeedItemsChunk items={data.items} nextCursor={data.nextCursor} query={sp.toString()} now={now} />
        )}
      </div>
    </div>
  );
}

export function SavedPage({ links, topics }: { links: SavedLinkDTO[]; topics: TopicRecord[] }) {
  const now = new Date();
  return (
    <div class="pt-3 flex flex-col gap-3" data-view="saved">
      <button
        type="button"
        data-open="add-saved-link"
        data-testid="add-saved-link-btn"
        class="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm self-start"
      >
        + Save link
      </button>
      {links.length === 0 ? <EmptyState message="No saved links yet." /> : links.map((l) => <SavedLinkCard link={l} now={now} />)}
      <Modal name="add-saved-link" testId="add-saved-link-modal" title="Save a link">
        <input type="url" name="url" required placeholder="https://..." class={inputClass} />
        <input type="text" name="title" required placeholder="Title" class={inputClass} />
        <select name="topic" disabled={topics.length === 0} class={inputClass}>
          {topics.length === 0 && <option value="">No topics — add one in Manage</option>}
          {topics.map((t) => (
            <option value={t.slug}>{t.label}</option>
          ))}
        </select>
        <textarea
          name="notes"
          placeholder="Notes (optional)"
          rows={2}
          class="px-3 py-2 rounded-md bg-background border border-border text-base sm:text-sm"
        ></textarea>
      </Modal>
    </div>
  );
}

/**
 * Recent / Archive toggles, the archive's date range and the Shorts toggle for a YouTube feed. Hidden and disabled until the client turns them on, so a disabled
 * fieldset adds nothing to the form data and its required URL input does not block submit. `withUrl` adds the
 * channel URL input (Edit modal only).
 */
function YouTubeFields({ withUrl = false }: { withUrl?: boolean }) {
  return (
    <fieldset class="yt-fields flex flex-col gap-2" data-testid="youtube-fields" hidden disabled>
      {withUrl && (
        <input
          type="text"
          name="url"
          required
          autocapitalize="off"
          autocorrect="off"
          spellcheck={false}
          placeholder="https://www.youtube.com/@channel"
          class={inputClass}
        />
      )}
      <label class="flex items-center gap-2 text-sm">
        <input type="checkbox" name="recent" checked data-testid="recent-checkbox" />
        Recent videos (RSS)
      </label>
      <label class="flex items-center gap-2 text-sm">
        <input type="checkbox" name="archive" checked data-testid="archive-checkbox" />
        From the archive
      </label>
      <div class="flex gap-2">
        <label class="flex-1 flex flex-col gap-1 text-xs text-muted-foreground">
          Archive from
          <input type="date" name="startDate" class={inputClass} />
        </label>
        <label class="flex-1 flex flex-col gap-1 text-xs text-muted-foreground">
          to
          <input type="date" name="endDate" class={inputClass} />
        </label>
      </div>
      <label class="flex items-center gap-2 text-sm">
        <input type="checkbox" name="includeShorts" data-testid="include-shorts-checkbox" />
        Include Shorts
      </label>
    </fieldset>
  );
}

/**
 * A YouTube row's settings line: "Recent + archive (1,240 videos) · 2015-01-01 – 2017-12-31 · no Shorts",
 * "Recent only · Shorts", "Archive only (not filled yet) · All dates · no Shorts".
 */
function youTubeSettingsLabel(s: YouTubeFeedInfo): string {
  const sources = s.recent && s.archive ? 'Recent + archive' : s.recent ? 'Recent only' : 'Archive only';
  const parts = [sources];
  if (s.archive) {
    const state = s.archiveFilled
      ? `${s.archiveSize.toLocaleString('en-US')} videos`
      : s.archiveError
        ? 'fill failed'
        : 'not filled yet';
    parts[0] = `${sources} (${state})`;
    parts.push(
      s.startDate && s.endDate
        ? `${s.startDate} – ${s.endDate}`
        : s.startDate
          ? `Since ${s.startDate}`
          : s.endDate
            ? `Until ${s.endDate}`
            : 'All dates',
    );
  }
  parts.push(s.includeShorts ? 'Shorts' : 'no Shorts');
  return parts.join(' · ');
}

const moveBtnClass = 'w-6 h-6 rounded-full text-muted-foreground active:bg-accent disabled:opacity-30 text-base leading-none';

export function DiscoverySettingsPage({ settings }: { settings: DiscoverySettings }) {
  const { enabled, share, breadth } = settings;
  return (
    <div class="pt-3 flex flex-col gap-4" data-view="settings">
      <a href="/manage" data-nav class="text-primary text-sm self-start py-1">‹ Manage</a>
      <h1 class="font-bold text-xl">Settings</h1>
      <form data-form="discovery" class="flex flex-col gap-4">
        <section class="rounded-lg border border-border bg-card p-4 flex flex-col gap-4">
          <h2 class="font-bold">Reddit recommendations</h2>
          <label class="flex items-center justify-between gap-2 text-sm">
            Discover new subreddits
            <input type="checkbox" role="switch" name="enabled" checked={enabled} class="discovery-switch" />
          </label>
          <fieldset disabled={!enabled} class="flex flex-col gap-3 disabled:opacity-60">
            <legend class="text-sm text-muted-foreground mb-3">How many Reddit posts in Hot should come from new communities?</legend>
            <div class="flex justify-between text-sm font-bold">
              <span>Following <output data-following>{100 - share}%</output></span>
              <span>Discover <output data-share>{share}%</output></span>
            </div>
            <input type="range" name="share" min="0" max="100" step="1" value={share} aria-label="Discover percentage" class="h-8 w-full" />
            <div class="grid grid-cols-4 gap-2">
              {[25, 50, 75, 100].map((n) => (
                <button type="button" data-act="share" data-value={n} aria-pressed={share === n ? 'true' : 'false'} class="preset">{n}%</button>
              ))}
            </div>
            <div class="border-t border-border mt-2 pt-4 flex items-center justify-between gap-3 text-sm">
              <label for="breadth">Subreddits to try at once</label>
              <div class="flex items-center gap-1">
                <button type="button" data-act="breadth" data-step="-1" aria-label="Fewer trials" class="preset w-9">−</button>
                <input id="breadth" name="breadth" type="number" min="1" max="20" required inputmode="numeric" value={breadth}
                  class="bg-transparent text-center text-base w-10" />
                <button type="button" data-act="breadth" data-step="1" aria-label="More trials" class="preset w-9">+</button>
              </div>
            </div>
          </fieldset>
          <p class="text-xs text-muted-foreground">
            Estimated extra listings per refresh at capacity: <output data-listings>{enabled ? Math.ceil(breadth / TRIAL_GROUP_SIZE) : 0}</output>.
            {' '}Lowering the limit ends excess trials, keeping the most saved first.
          </p>
        </section>
        <div class="flex items-center gap-3">
          <button type="submit" class="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm disabled:opacity-50">Save settings</button>
          <span role="status" class="text-sm text-muted-foreground"></span>
        </div>
      </form>
    </div>
  );
}

interface DiscoveryView {
  settings: DiscoverySettings;
  trials: Trial[];
  candidates: Candidate[];
}

function DiscoveryManager({ settings, trials, candidates }: DiscoveryView) {
  const full = trials.length >= settings.breadth;
  return (
    <div class="text-sm" data-testid="discovery-manager">
      <p class="text-muted-foreground">
        {settings.enabled
          ? 'Preview posts from related subreddits in Hot and Discover before you follow them.'
          : 'Discovery is off. Turn it on in Settings to see recommended posts.'}
      </p>
      <a href="/manage/settings" data-nav class="inline-block text-primary pt-3 pb-1">Recommendation settings ›</a>
      <p role="status" class="text-xs text-muted-foreground" data-trial-status></p>
      {trials.length > 0 && (
        <h3 class="mt-3 font-bold">
          {settings.enabled ? 'Previewing' : 'Paused:'} {trials.length} {trials.length === 1 ? 'subreddit' : 'subreddits'}
        </h3>
      )}
      {trials.map((t) => (
        <div data-trial={t.feedId} class="trial-row">
          <b>{t.name}</b>
          {!!t.via.length && <p>via {t.via.map((s) => `r/${s}`).join(', ')}</p>}
          <p>{t.daysLeft ? `${t.daysLeft} days left` : t.saves ? 'Awaiting decision' : 'Ends on refresh'} · {t.saves} saves · {t.hides} hides</p>
          <button data-act="follow">{t.saves >= 2 ? `Follow ${t.name}?` : 'Follow'}</button>
          <button data-act="dismiss">Not for me</button>
          <p class="err" hidden></p>
        </div>
      ))}
      {candidates.length > 0 && (
        <details class="mt-3">
          <summary class="font-bold py-2 cursor-pointer">Suggested subreddits ({candidates.length})</summary>
          {full && settings.enabled && (
            <p class="text-muted-foreground">To preview another subreddit, follow or dismiss one above, or raise the limit in Settings.</p>
          )}
          {candidates.map((c) => (
            <div data-sub={c.sub} class="trial-row">
              <b>r/{c.displayName}</b>
              <p>via {c.via.map((s) => `r/${s}`).join(', ')} · {c.members.toLocaleString('en-US')} members</p>
              <button data-act="try" disabled={full || !settings.enabled}>Try now</button>
              <button data-act="block">Block</button>
              <p class="err" hidden></p>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

function ManageSection({ id, title, description, children }: {
  id: 'feeds' | 'topics' | 'reddit'; title: string; description: string; children: Child;
}) {
  return (
    <details data-manage-section={id} class="rounded-lg border border-border bg-card">
      <summary class="flex items-center justify-between gap-3 p-4 cursor-pointer">
        <span>
          <span class="block font-bold">{title}</span>
          <span class="block mt-1 text-sm text-muted-foreground">{description}</span>
        </span>
        <svg class="chev shrink-0 text-muted-foreground" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="m9 6 6 6-6 6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </summary>
      <div class="mx-4 border-t border-border py-4">{children}</div>
    </details>
  );
}

function TopicsManager({ topics }: { topics: TopicRecord[] }) {
  return (
    <ManageSection id="topics" title="Topics" description="Add, reorder, or delete topics">
      <div data-testid="topics-manager" class="flex flex-col gap-3">
        <form data-form="add-topic" class="flex gap-2">
          <input
            type="text"
            name="label"
            placeholder="New topic (e.g. Gaming)"
            data-testid="topic-input"
            class="flex-1 min-w-0 h-9 px-3 rounded-md bg-background border border-border text-base sm:text-sm"
          />
          <button
            type="submit"
            data-testid="add-topic-btn"
            class="h-9 px-3 rounded-md bg-primary text-primary-foreground text-xs disabled:opacity-50"
          >
            Add
          </button>
        </form>
        <p class="form-error text-xs text-destructive" hidden></p>
        {topics.length === 0 ? (
          <p class="text-xs text-muted-foreground">No topics yet.</p>
        ) : (
          <ul class="flex flex-wrap gap-2">
            {topics.map((t, i) => (
              <li
                data-testid="topic-chip"
                data-slug={t.slug}
                class="inline-flex items-center gap-1 h-8 px-1 rounded-full border border-border bg-background text-xs"
              >
                <button
                  type="button"
                  data-act="move-topic"
                  data-dir="-1"
                  disabled={i === 0}
                  aria-label={`Move ${t.label} left`}
                  data-testid={`move-topic-left-${t.slug}`}
                  class={moveBtnClass}
                >
                  ‹
                </button>
                <span>{t.label}</span>
                <button
                  type="button"
                  data-act="move-topic"
                  data-dir="1"
                  disabled={i === topics.length - 1}
                  aria-label={`Move ${t.label} right`}
                  data-testid={`move-topic-right-${t.slug}`}
                  class={moveBtnClass}
                >
                  ›
                </button>
                <button
                  type="button"
                  data-act="delete-topic"
                  data-slug={t.slug}
                  data-label={t.label}
                  aria-label={`Delete topic ${t.label}`}
                  data-testid={`delete-topic-${t.slug}`}
                  class="w-6 h-6 rounded-full text-destructive active:bg-destructive/10 text-base leading-none"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ManageSection>
  );
}

function FeedsManager({ feeds }: { feeds: FeedDTO[] }) {
  return (
    <ManageSection id="feeds" title="Feeds" description="Add feeds and manage subscriptions">
      <button
        type="button"
        data-open="add-feed"
        data-testid="add-feed-btn"
        class="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm"
      >
        + Add feed
      </button>
      {feeds.length === 0 ? (
        <EmptyState message="No feeds yet. Add your first one above." />
      ) : (
        feeds.map((feed) => (
          <div
            data-testid="feed-row"
            data-id={feed.id}
            data-name={feed.name}
            data-topics={feed.topics.join(',')}
            data-kind={feed.sourceKind}
            data-url={feed.url}
            data-start={feed.youtube?.startDate ?? undefined}
            data-end={feed.youtube?.endDate ?? undefined}
            data-shorts={feed.youtube ? (feed.youtube.includeShorts ? '1' : '0') : undefined}
            data-recent={feed.youtube ? (feed.youtube.recent ? '1' : '0') : undefined}
            data-archive={feed.youtube ? (feed.youtube.archive ? '1' : '0') : undefined}
            class="mt-4 pt-4 border-t border-border flex flex-col gap-2"
          >
            <div class="flex items-center gap-2 flex-wrap">
              {feed.topics.map((t) => (
                <TopicBadge topic={t} />
              ))}
              {!feed.isActive && <span class="text-[10px] font-bold uppercase text-destructive">paused</span>}
            </div>
            <div class="text-sm font-bold">{feed.name}</div>
            <div class="text-xs text-muted-foreground break-all">{feed.url}</div>
            {feed.youtube && (
              <div class="text-xs text-muted-foreground" data-testid="youtube-settings">
                {youTubeSettingsLabel(feed.youtube)}
              </div>
            )}
            <div class="flex flex-wrap gap-2 mt-1">
              <button type="button" data-act="refresh-feed" disabled={!feed.isActive} class="row-btn">
                Refresh
              </button>
              <button
                type="button"
                data-act="pause-feed"
                data-active={feed.isActive ? '1' : '0'}
                data-testid="feed-pause-btn"
                class="row-btn"
              >
                {feed.isActive ? 'Pause' : 'Resume'}
              </button>
              <button type="button" data-act="edit-feed" data-testid="feed-edit-btn" class="row-btn">
                Edit
              </button>
              <button type="button" data-act="delete-feed" data-testid="feed-delete-btn" class="row-btn text-destructive">
                Delete
              </button>
            </div>
          </div>
        ))
      )}
    </ManageSection>
  );
}

export function ManagePage({ topics, feeds, authEnabled = false, ...discovery }: DiscoveryView & {
  topics: TopicRecord[]; feeds: FeedDTO[]; authEnabled?: boolean;
}) {
  return (
    <div class="pt-3 flex flex-col gap-3" data-view="manage">
      <FeedsManager feeds={feeds} />
      <TopicsManager topics={topics} />
      <ManageSection id="reddit" title="Reddit recommendations" description="Choose how often new subreddits appear in Hot">
        <DiscoveryManager {...discovery} />
      </ManageSection>
      {authEnabled && (
        <form method="post" action="/logout" data-logout-form>
          <button
            type="submit"
            data-testid="logout-btn"
            class="h-10 px-4 rounded-md border border-border text-sm text-muted-foreground hover:text-foreground"
          >
            Sign out
          </button>
        </form>
      )}
      <Modal name="add-feed" testId="add-feed-modal" title="Add a feed">
        <input type="text" name="name" required placeholder="Feed name" class={inputClass} />
        <input
          type="text"
          name="url"
          required
          autocapitalize="off"
          autocorrect="off"
          spellcheck={false}
          placeholder="https://example.com/rss.xml, https://www.youtube.com/@channel, https://www.reddit.com/r/sub or local/rym_music_recs"
          class={inputClass}
        />
        <YouTubeFields />
        <TopicCheckboxList topics={topics} />
      </Modal>
      <Modal name="edit-feed" testId="edit-feed-modal" title="Edit feed">
        <input type="hidden" name="id" />
        <p class="feed-name text-xs text-muted-foreground break-all"></p>
        <YouTubeFields withUrl />
        <TopicCheckboxList topics={topics} />
      </Modal>
    </div>
  );
}
