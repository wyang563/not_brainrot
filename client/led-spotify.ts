export interface SpotifyTrackPayload {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumArtUrl: string | null;
  durationMs: number;
  progressMs: number;
  isPlaying: boolean;
  fetchedAtMs: number;
  bpm: number;
  energy: number;
  loudness: number;
  profileSource: 'reccobeats' | 'fallback';
  waveformSource?: 'soundcloud' | 'synth';
}

export interface SpotifyStatusPayload {
  configured: boolean;
  connected: boolean;
  layout: 'album-bars' | 'full-bars' | 'wave' | 'ring';
  theme: 'album' | 'neon' | 'fire';
  track: SpotifyTrackPayload | null;
  error: string | null;
}

function formatTrackMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export interface LedSpotifyController {
  sync(sp: SpotifyStatusPayload): void;
  applyVisibility(powerOn: boolean, activeProgramId: string): void;
  dispose(): void;
}

export function mountLedSpotify(root: HTMLElement, signal: AbortSignal): LedSpotifyController {
  const spotifyCard = root.querySelector<HTMLElement>('[data-led-program-card="spotify"]');
  const spotifyPanel = root.querySelector<HTMLElement>('[data-led-spotify-panel]');
  const spotifyNoticeEl = root.querySelector<HTMLElement>('[data-spotify-notice]');
  const spotifyStatusBadge = root.querySelector<HTMLElement>('[data-spotify-status-badge]');
  const spotifyDisconnectBtn = root.querySelector<HTMLButtonElement>('[data-spotify-disconnect]');
  const spotifyUnlinkedEl = root.querySelector<HTMLElement>('[data-spotify-unlinked]');
  const spotifyLinkedEl = root.querySelector<HTMLElement>('[data-spotify-linked]');
  const spotifyNowPlayingEl = root.querySelector<HTMLElement>('[data-spotify-now-playing]');
  const spotifyIdleEl = root.querySelector<HTMLElement>('[data-spotify-idle]');
  const spotifyArtEl = root.querySelector<HTMLImageElement>('[data-spotify-art]');
  const spotifyTitleEl = root.querySelector<HTMLElement>('[data-spotify-title]');
  const spotifyArtistEl = root.querySelector<HTMLElement>('[data-spotify-artist]');
  const spotifyBpmEl = root.querySelector<HTMLElement>('[data-spotify-bpm]');
  const spotifyEnergyEl = root.querySelector<HTMLElement>('[data-spotify-energy]');
  const spotifyLoudnessEl = root.querySelector<HTMLElement>('[data-spotify-loudness]');
  const spotifyWaveformBadge = root.querySelector<HTMLElement>('[data-spotify-waveform-badge]');
  const spotifyProgressWrap = root.querySelector<HTMLElement>('[data-spotify-progress-wrap]');
  const spotifyProgressFill = root.querySelector<HTMLElement>('[data-spotify-progress-fill]');
  const spotifyTimeCur = root.querySelector<HTMLElement>('[data-spotify-time-cur]');
  const spotifyTimeTot = root.querySelector<HTMLElement>('[data-spotify-time-tot]');
  const spotifyErrorEl = root.querySelector<HTMLElement>('[data-spotify-error]');
  const spotifyLayoutBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-spotify-layout]'));
  const spotifyThemeBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-spotify-theme]'));
  const spotifyTileBadge = root.querySelector<HTMLElement>('[data-led-program-badge="spotify"]');
  const spotifyTileDesc = root.querySelector<HTMLElement>('[data-led-program-desc="spotify"]');

  let latestSpotify: SpotifyStatusPayload | null = null;

  function updateProgressBar() {
    const track = latestSpotify?.connected ? latestSpotify.track : null;
    if (!track || !spotifyProgressFill || !spotifyTimeCur || !spotifyTimeTot) return;
    const elapsed = track.isPlaying ? Math.max(0, Date.now() - track.fetchedAtMs) : 0;
    const liveMs = Math.min(track.durationMs, track.progressMs + elapsed);
    const pct = track.durationMs > 0 ? Math.max(0, Math.min(100, (liveMs / track.durationMs) * 100)) : 0;
    spotifyProgressFill.style.width = `${pct.toFixed(1)}%`;
    spotifyTimeCur.textContent = formatTrackMs(liveMs);
    spotifyTimeTot.textContent = formatTrackMs(track.durationMs);
  }

  function syncOptionButtons(btns: HTMLButtonElement[], selectedVal: string, attr: 'spotifyLayout' | 'spotifyTheme') {
    for (const btn of btns) {
      const selected = btn.dataset[attr] === selectedVal;
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
      btn.className = `h-8 px-2 rounded-md text-xs font-semibold border transition-colors ${
        selected
          ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-300'
          : 'border-border bg-background text-muted-foreground hover:text-foreground'
      }`;
    }
  }

  function sync(sp: SpotifyStatusPayload) {
    latestSpotify = sp;
    if (!spotifyPanel) return;

    const track = sp.connected ? sp.track : null;
    if (spotifyUnlinkedEl) spotifyUnlinkedEl.hidden = sp.connected;
    if (spotifyLinkedEl) spotifyLinkedEl.hidden = !sp.connected;
    if (spotifyDisconnectBtn) spotifyDisconnectBtn.hidden = !sp.connected;

    if (spotifyStatusBadge) {
      if (!sp.connected) {
        spotifyStatusBadge.textContent = 'Not Linked';
        spotifyStatusBadge.className =
          'text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border font-semibold border-border bg-background text-muted-foreground';
      } else if (track?.isPlaying) {
        spotifyStatusBadge.textContent = '● Playing';
        spotifyStatusBadge.className =
          'text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border font-semibold border-emerald-500/40 bg-emerald-500/10 text-emerald-400';
      } else if (track) {
        spotifyStatusBadge.textContent = '⏸ Paused';
        spotifyStatusBadge.className =
          'text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border font-semibold border-amber-500/40 bg-amber-500/10 text-amber-300';
      } else {
        spotifyStatusBadge.textContent = '○ Idle';
        spotifyStatusBadge.className =
          'text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full border font-semibold border-border bg-background text-muted-foreground';
      }
    }

    if (spotifyTileBadge) {
      spotifyTileBadge.textContent = sp.connected && track?.isPlaying ? 'LIVE' : 'MUSIC';
    }
    if (spotifyTileDesc) {
      spotifyTileDesc.textContent = track
        ? `${track.title} · ${track.bpm} BPM`
        : 'Live Spotify sync with BPM & energy visualizer bars.';
    }

    if (spotifyNowPlayingEl) spotifyNowPlayingEl.hidden = !track;
    if (spotifyProgressWrap) spotifyProgressWrap.hidden = !track;
    if (spotifyIdleEl) spotifyIdleEl.hidden = Boolean(track);

    if (track) {
      if (spotifyTitleEl) spotifyTitleEl.textContent = track.title;
      if (spotifyArtistEl) spotifyArtistEl.textContent = track.artist;
      if (spotifyBpmEl) spotifyBpmEl.textContent = `${track.bpm} BPM`;
      if (spotifyEnergyEl) spotifyEnergyEl.textContent = `ENERGY ${track.energy}%`;
      if (spotifyLoudnessEl) spotifyLoudnessEl.textContent = `${track.loudness.toFixed(1)} dB`;
      if (spotifyWaveformBadge) {
        const isWf = track.waveformSource === 'soundcloud';
        spotifyWaveformBadge.textContent = isWf ? 'WAVEFORM' : 'SYNTH';
        spotifyWaveformBadge.className = `px-1.5 py-0.5 rounded border ${
          isWf
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
            : 'border-border bg-background text-muted-foreground'
        }`;
      }
      if (spotifyArtEl) {
        if (track.albumArtUrl && track.albumArtUrl.startsWith('https://')) {
          if (spotifyArtEl.getAttribute('src') !== track.albumArtUrl) {
            spotifyArtEl.src = track.albumArtUrl;
          }
          spotifyArtEl.hidden = false;
        } else {
          spotifyArtEl.hidden = true;
        }
      }
      updateProgressBar();
    }

    syncOptionButtons(spotifyLayoutBtns, sp.layout, 'spotifyLayout');
    syncOptionButtons(spotifyThemeBtns, sp.theme, 'spotifyTheme');

    if (spotifyErrorEl) {
      spotifyErrorEl.hidden = !sp.error;
      spotifyErrorEl.textContent = sp.error ?? '';
    }
  }

  async function updateConfig(patch: { layout?: string; theme?: string }) {
    try {
      const res = await fetch('/api/led/spotify/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const body = (await res.json().catch(() => null)) as { data?: SpotifyStatusPayload } | null;
      if (res.ok && body?.data) sync(body.data);
    } catch {
      // ignore transient network errors
    }
  }

  for (const btn of spotifyLayoutBtns) {
    btn.addEventListener(
      'click',
      () => {
        const layout = btn.dataset.spotifyLayout;
        if (layout) void updateConfig({ layout });
      },
      { signal },
    );
  }

  for (const btn of spotifyThemeBtns) {
    btn.addEventListener(
      'click',
      () => {
        const theme = btn.dataset.spotifyTheme;
        if (theme) void updateConfig({ theme });
      },
      { signal },
    );
  }

  spotifyDisconnectBtn?.addEventListener(
    'click',
    async () => {
      spotifyDisconnectBtn.disabled = true;
      try {
        const res = await fetch('/api/led/spotify/disconnect', { method: 'POST' });
        const body = (await res.json().catch(() => null)) as { data?: SpotifyStatusPayload } | null;
        if (res.ok && body?.data) sync(body.data);
      } finally {
        spotifyDisconnectBtn.disabled = false;
      }
    },
    { signal },
  );

  // Clean one-time OAuth query params from the URL bar after rendering the banner
  if (location.search.includes('spotify=') || location.search.includes('spotify_error=')) {
    const cleanUrl = new URL(location.href);
    cleanUrl.searchParams.delete('spotify');
    cleanUrl.searchParams.delete('spotify_error');
    history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
  }

  const tickTimer = window.setInterval(updateProgressBar, 1000);

  return {
    sync,
    applyVisibility(powerOn: boolean, activeProgramId: string) {
      if (spotifyNoticeEl && activeProgramId !== 'spotify' && powerOn) {
        spotifyNoticeEl.hidden = true;
      }
      const showEmbedded =
        (powerOn && activeProgramId === 'spotify') || Boolean(spotifyNoticeEl && !spotifyNoticeEl.hidden);
      if (spotifyPanel) spotifyPanel.hidden = !showEmbedded;
      if (spotifyCard) spotifyCard.classList.toggle('sm:col-span-2', showEmbedded);
    },
    dispose() {
      clearInterval(tickTimer);
    },
  };
}
