#!/usr/bin/env node
/**
 * Import YouTube Music listening history from Google Takeout into ListenBrainz.
 *
 * Usage:
 *   LISTENBRAINZ_TOKEN=<token> node scripts/import-takeout-listenbrainz.mjs <takeout-dir-or-history-file> [--dry-run] [--batch-size 500]
 *
 * Supports both watch-history.html (default Takeout format) and watch-history.json,
 * and enriches plays with exact Album Title / Artist Name from "music library songs.csv" when present.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const API_BASE = 'https://api.listenbrainz.org/1';
const MB_API_BASE = 'https://musicbrainz.org/ws/2';
const SUBMISSION_CLIENT = 'not-brainrot-takeout-import';
const SUBMISSION_CLIENT_VERSION = '1.0.0';
const DEFAULT_SEEDS_OUT = path.resolve(process.cwd(), 'data/listenbrainz_seeds.json');

const TZ_OFFSETS_HOURS = {
  UTC: 0,
  GMT: 0,
  EST: -5,
  EDT: -4,
  CST: -6,
  CDT: -5,
  MST: -7,
  MDT: -6,
  PST: -8,
  PDT: -7,
  AKST: -9,
  AKDT: -8,
  HST: -10,
};

const MONTHS = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

function decodeHtml(str) {
  return str.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X'
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    switch (entity) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'nbsp': return ' ';
      case 'emsp': return ' ';
      default: return full;
    }
  });
}

/** Minimal RFC 4180 CSV parser (handles quoted commas and escaped double quotes). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function loadMusicLibrary(csvPath) {
  const map = new Map();
  if (!csvPath || !existsSync(csvPath)) return map;
  const rows = parseCsv(readFileSync(csvPath, 'utf8'));
  if (rows.length < 2) return map;
  const header = rows[0].map((h) => h.trim());
  const idxVid = header.indexOf('Video ID');
  const idxSong = header.indexOf('Song Title');
  const idxAlbum = header.indexOf('Album Title');
  const idxArtist1 = header.indexOf('Artist Name 1');
  if (idxVid < 0) return map;

  for (let i = 1; i < rows.length; i += 1) {
    const r = rows[i];
    const vid = (r[idxVid] ?? '').trim();
    if (!vid) continue;
    map.set(vid, {
      songTitle: idxSong >= 0 ? (r[idxSong] ?? '').trim() : '',
      albumTitle: idxAlbum >= 0 ? (r[idxAlbum] ?? '').trim() : '',
      artistName: idxArtist1 >= 0 ? (r[idxArtist1] ?? '').trim() : '',
    });
  }
  return map;
}

function parseTakeoutHtmlTimestamp(rawTs) {
  const cleaned = rawTs.replace(/[\u202f\u00a0]/g, ' ').replace(/\s+/g, ' ').trim();
  const m = cleaned.match(/^([A-Z][a-z]{2}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}):(\d{2}) (AM|PM) ([A-Z]{2,5})$/);
  if (!m) return null;
  const [, monStr, dayStr, yearStr, hourStr, minStr, secStr, ampm, tz] = m;
  const month = MONTHS[monStr];
  const offsetHours = TZ_OFFSETS_HOURS[tz];
  if (month === undefined || offsetHours === undefined) return null;

  let hour = Number.parseInt(hourStr, 10);
  if (ampm === 'AM' && hour === 12) hour = 0;
  else if (ampm === 'PM' && hour !== 12) hour += 12;

  const utcMs = Date.UTC(
    Number.parseInt(yearStr, 10),
    month,
    Number.parseInt(dayStr, 10),
    hour - offsetHours,
    Number.parseInt(minStr, 10),
    Number.parseInt(secStr, 10),
  );
  return Math.floor(utcMs / 1000);
}

function extractVideoId(url) {
  const m = url.match(/[?&]v=([A-Za-z0-9_-]{11})/);
  return m ? m[1] : '';
}

function buildListen({ listenedAt, videoId, songUrl, songTitle, channelName, library }) {
  const libEntry = videoId ? library.get(videoId) : undefined;
  const isTopic = channelName.endsWith(' - Topic');
  if (!libEntry && !isTopic) return null;

  const artistName = (libEntry?.artistName || (isTopic ? channelName.slice(0, -8) : channelName)).trim();
  const trackName = (libEntry?.songTitle || songTitle).trim();
  const releaseName = (libEntry?.albumTitle || '').trim();
  if (!artistName || !trackName || trackName.startsWith('http')) return null;

  const trackMetadata = {
    artist_name: artistName,
    track_name: trackName,
    additional_info: {
      music_service: 'music.youtube.com',
      submission_client: SUBMISSION_CLIENT,
      submission_client_version: SUBMISSION_CLIENT_VERSION,
      ...(songUrl ? { origin_url: songUrl } : {}),
    },
  };
  if (releaseName) trackMetadata.release_name = releaseName;

  return {
    listened_at: listenedAt,
    track_metadata: trackMetadata,
    _enriched: Boolean(libEntry?.albumTitle),
  };
}

function parseWatchHistoryHtml(filePath, library) {
  const raw = readFileSync(filePath, 'utf8');
  const cells = raw.split('class="outer-cell ');
  const cellRe = /<p class="mdl-typography--title">(.*?)<br><\/p>[\s\S]*?<div class="content-cell mdl-cell mdl-cell--6-col mdl-typography--body-1">([\s\S]*?)<\/div>/;
  const linkRe = /<a href="([^"]+)">([^<]*)<\/a>/g;

  let ytmTotal = 0;
  let skippedNonTopic = 0;
  let badTimestamp = 0;
  let enriched = 0;
  const listens = [];

  for (let i = 1; i < cells.length; i += 1) {
    const m = cellRe.exec(cells[i]);
    if (!m) continue;
    const header = decodeHtml(m[1]).trim();
    if (header !== 'YouTube Music') continue;
    ytmTotal += 1;

    const body = m[2];
    const links = [...body.matchAll(linkRe)];
    const songUrl = links[0]?.[1] ?? '';
    const songTitle = decodeHtml(links[0]?.[2] ?? '').trim();
    const channelName = decodeHtml(links[1]?.[2] ?? '').trim();

    const parts = body
      .split(/<br\s*\/?>/i)
      .map((p) => decodeHtml(p.replace(/<[^>]+>/g, '')).trim())
      .filter(Boolean);
    const tsRaw = parts[parts.length - 1] ?? '';
    const listenedAt = parseTakeoutHtmlTimestamp(tsRaw);
    if (listenedAt === null) {
      badTimestamp += 1;
      continue;
    }

    const listen = buildListen({
      listenedAt,
      videoId: extractVideoId(songUrl),
      songUrl,
      songTitle,
      channelName,
      library,
    });
    if (!listen) {
      skippedNonTopic += 1;
      continue;
    }
    if (listen._enriched) enriched += 1;
    delete listen._enriched;
    listens.push(listen);
  }

  return { listens, stats: { ytmTotal, skippedNonTopic, badTimestamp, enriched } };
}

function parseWatchHistoryJson(filePath, library) {
  const entries = JSON.parse(readFileSync(filePath, 'utf8'));
  let ytmTotal = 0;
  let skippedNonTopic = 0;
  let badTimestamp = 0;
  let enriched = 0;
  const listens = [];

  for (const entry of entries) {
    if (entry.header !== 'YouTube Music') continue;
    ytmTotal += 1;
    const ms = Date.parse(entry.time ?? '');
    if (!Number.isFinite(ms)) {
      badTimestamp += 1;
      continue;
    }
    const songUrl = entry.titleUrl ?? '';
    const songTitle = String(entry.title ?? '').replace(/^Watched\s+/, '').trim();
    const channelName = String(entry.subtitles?.[0]?.name ?? '').trim();

    const listen = buildListen({
      listenedAt: Math.floor(ms / 1000),
      videoId: extractVideoId(songUrl),
      songUrl,
      songTitle,
      channelName,
      library,
    });
    if (!listen) {
      skippedNonTopic += 1;
      continue;
    }
    if (listen._enriched) enriched += 1;
    delete listen._enriched;
    listens.push(listen);
  }

  return { listens, stats: { ytmTotal, skippedNonTopic, badTimestamp, enriched } };
}

function resolveInputs(inputPath) {
  const resolved = path.resolve(inputPath);
  if (!existsSync(resolved)) {
    throw new Error(`Path not found: ${resolved}`);
  }
  if (resolved.endsWith('.html') || resolved.endsWith('.json')) {
    const parentDir = path.dirname(path.dirname(resolved));
    const libCsv = path.join(parentDir, 'music (library and uploads)', 'music library songs.csv');
    return { historyPath: resolved, libraryCsvPath: existsSync(libCsv) ? libCsv : null };
  }

  const candidates = [
    path.join(resolved, 'history', 'watch-history.json'),
    path.join(resolved, 'history', 'watch-history.html'),
    path.join(resolved, 'YouTube and YouTube Music', 'history', 'watch-history.json'),
    path.join(resolved, 'YouTube and YouTube Music', 'history', 'watch-history.html'),
  ];
  const historyPath = candidates.find((p) => existsSync(p));
  if (!historyPath) {
    throw new Error(`Could not find history/watch-history.(json|html) under ${resolved}`);
  }
  const baseDir = path.dirname(path.dirname(historyPath));
  const libCsv = path.join(baseDir, 'music (library and uploads)', 'music library songs.csv');
  return { historyPath, libraryCsvPath: existsSync(libCsv) ? libCsv : null };
}

function deduplicateAndSort(listens) {
  const seen = new Set();
  const out = [];
  for (const l of listens) {
    const key = `${l.listened_at}\0${l.track_metadata.artist_name.toLowerCase()}\0${l.track_metadata.track_name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(l);
  }
  out.sort((a, b) => a.listened_at - b.listened_at);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function lbFetch(endpoint, { method = 'GET', token, body } = {}) {
  const headers = {
    'User-Agent': `${SUBMISSION_CLIENT}/${SUBMISSION_CLIENT_VERSION}`,
  };
  if (token) headers.Authorization = `Token ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const remaining = Number(res.headers.get('X-RateLimit-Remaining'));
    const resetIn = Number(res.headers.get('X-RateLimit-Reset-In'));

    if (res.status === 429 || res.status >= 500) {
      const waitSec = Number.isFinite(resetIn) && resetIn > 0 ? resetIn + 1 : attempt * 3;
      console.warn(`  HTTP ${res.status} on ${endpoint}, retrying in ${waitSec}s (attempt ${attempt}/5)...`);
      await sleep(waitSec * 1000);
      continue;
    }

    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // non-json response
    }
    if (!res.ok) {
      throw new Error(`ListenBrainz ${method} ${endpoint} failed (${res.status}): ${json?.error ?? text.slice(0, 300)}`);
    }
    return { json, remaining, resetIn };
  }
  throw new Error(`ListenBrainz ${method} ${endpoint} failed after 5 attempts`);
}

async function lookupArtistMbid(artistName, sampleTrack, token) {
  if (token && sampleTrack) {
    try {
      const qs = new URLSearchParams({ artist_name: artistName, recording_name: sampleTrack });
      const res = await fetch(`${API_BASE}/metadata/lookup/?${qs}`, {
        headers: {
          'User-Agent': `${SUBMISSION_CLIENT}/${SUBMISSION_CLIENT_VERSION} (https://github.com/not-brainrot)`,
          Authorization: `Token ${token}`,
        },
        signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        const data = await res.json();
        const mbid = data?.artist_mbids?.[0];
        if (mbid) return { mbid, name: data?.artist_credit_name || artistName };
      }
    } catch {
      // fall back to MusicBrainz
    }
  }
  const url = `${MB_API_BASE}/artist?query=${encodeURIComponent(`artist:"${artistName}"`)}&fmt=json&limit=1`;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': `${SUBMISSION_CLIENT}/${SUBMISSION_CLIENT_VERSION} (https://github.com/not-brainrot)` },
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status === 503 || res.status === 429) {
        await sleep(attempt * 1500);
        continue;
      }
      if (!res.ok) return null;
      const data = await res.json();
      const artist = data?.artists?.[0];
      return artist?.id ? { mbid: artist.id, name: artist.name || artistName } : null;
    } catch {
      if (attempt < 2) await sleep(1500);
    }
  }
  return null;
}

async function writeSeedsFile(listens, outPath, token) {
  const newestTs = listens[listens.length - 1]?.listened_at ?? Math.floor(Date.now() / 1000);
  const recentCutoff = newestTs - 60 * 86400;

  const allTimeDays = new Map();
  const recentDays = new Map();
  const playCounts = new Map();
  const displayNames = new Map();
  const trackCountsByArtist = new Map();

  for (const l of listens) {
    const rawName = l.track_metadata.artist_name.trim();
    const key = rawName.toLowerCase();
    const day = new Date(l.listened_at * 1000).toISOString().slice(0, 10);
    if (!displayNames.has(key)) displayNames.set(key, rawName);
    playCounts.set(key, (playCounts.get(key) ?? 0) + 1);
    if (!allTimeDays.has(key)) allTimeDays.set(key, new Set());
    allTimeDays.get(key).add(day);
    if (l.listened_at >= recentCutoff) {
      if (!recentDays.has(key)) recentDays.set(key, new Set());
      recentDays.get(key).add(day);
    }
    const track = l.track_metadata.track_name.trim();
    if (track) {
      if (!trackCountsByArtist.has(key)) trackCountsByArtist.set(key, new Map());
      const tc = trackCountsByArtist.get(key);
      tc.set(track, (tc.get(track) ?? 0) + 1);
    }
  }

  const topAllKeys = [...allTimeDays.entries()]
    .sort((a, b) => b[1].size - a[1].size || (playCounts.get(b[0]) ?? 0) - (playCounts.get(a[0]) ?? 0))
    .slice(0, 30)
    .map(([k]) => k);
  const topRecentKeys = [...recentDays.entries()]
    .sort((a, b) => b[1].size - a[1].size || (playCounts.get(b[0]) ?? 0) - (playCounts.get(a[0]) ?? 0))
    .slice(0, 20)
    .map(([k]) => k);

  const uniqueKeys = [...new Set([...topAllKeys, ...topRecentKeys])];
  console.log(`\nResolving ${uniqueKeys.length} top artists to MusicBrainz MBIDs for seeds file...`);
  const resolved = new Map();
  for (let i = 0; i < uniqueKeys.length; i += 1) {
    const key = uniqueKeys[i];
    const name = displayNames.get(key);
    const topTrack = [...(trackCountsByArtist.get(key)?.entries() ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    const match = await lookupArtistMbid(name, topTrack, token);
    if (match) resolved.set(key, match);
    if (i + 1 < uniqueKeys.length) await sleep(token ? 200 : 1100);
  }

  const toSeeds = (keys, dayMap) =>
    keys
      .map((k) => {
        const match = resolved.get(k);
        if (!match) return null;
        return {
          mbid: match.mbid,
          name: match.name,
          weight: Number(Math.log1p(dayMap.get(k)?.size ?? 1).toFixed(3)),
        };
      })
      .filter(Boolean);

  const knownArtistNames = [...playCounts.entries()]
    .filter(([, count]) => count >= 3)
    .map(([key]) => displayNames.get(key));
  const knownArtistMbids = [...resolved.values()].map((r) => r.mbid);

  const payload = {
    updatedAt: new Date().toISOString(),
    recent: toSeeds(topRecentKeys, recentDays),
    allTime: toSeeds(topAllKeys, allTimeDays),
    knownArtistMbids,
    knownArtistNames,
  };

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`Wrote ${payload.allTime.length} all-time and ${payload.recent.length} recent seed artists to ${outPath}`);
}

function parseArgs(argv) {
  const args = { input: null, dryRun: false, seedsOnly: false, writeSeeds: null, batchSize: 500 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--seeds-only') {
      args.seedsOnly = true;
      args.writeSeeds = args.writeSeeds ?? DEFAULT_SEEDS_OUT;
    } else if (a === '--write-seeds') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        args.writeSeeds = path.resolve(next);
        i += 1;
      } else {
        args.writeSeeds = DEFAULT_SEEDS_OUT;
      }
    } else if (a === '--batch-size') {
      args.batchSize = Number.parseInt(argv[++i] ?? '', 10);
      if (!Number.isFinite(args.batchSize) || args.batchSize < 1 || args.batchSize > 1000) {
        throw new Error('--batch-size must be between 1 and 1000');
      }
    } else if (!a.startsWith('-')) {
      args.input = a;
    } else {
      throw new Error(`Unknown flag: ${a}`);
    }
  }
  if (!args.input) {
    throw new Error(
      'Usage: LISTENBRAINZ_TOKEN=<token> node scripts/import-takeout-listenbrainz.mjs <takeout-path> [--dry-run] [--write-seeds [path]] [--seeds-only] [--batch-size 500]',
    );
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { historyPath, libraryCsvPath } = resolveInputs(args.input);
  const library = loadMusicLibrary(libraryCsvPath);

  console.log(`History file:  ${historyPath}`);
  console.log(`Library CSV:   ${libraryCsvPath ?? '(not found)'} (${library.size} songs)`);

  const parsed = historyPath.endsWith('.json')
    ? parseWatchHistoryJson(historyPath, library)
    : parseWatchHistoryHtml(historyPath, library);

  const listens = deduplicateAndSort(parsed.listens);
  const duplicatesRemoved = parsed.listens.length - listens.length;

  console.log(`YTM entries:   ${parsed.stats.ytmTotal}`);
  console.log(`Kept listens:  ${listens.length} (${parsed.stats.enriched} enriched with Album Title, ${duplicatesRemoved} exact dups removed)`);
  console.log(`Skipped:       ${parsed.stats.skippedNonTopic} non-Topic uploads, ${parsed.stats.badTimestamp} unparsed timestamps`);

  if (listens.length === 0) {
    console.log('Nothing to import.');
    return;
  }

  const firstTs = new Date(listens[0].listened_at * 1000).toISOString();
  const lastTs = new Date(listens[listens.length - 1].listened_at * 1000).toISOString();
  console.log(`Date range:    ${firstTs} -> ${lastTs}`);

  if (args.writeSeeds) {
    await writeSeedsFile(listens, args.writeSeeds, (process.env.LISTENBRAINZ_TOKEN ?? '').trim());
    if (args.seedsOnly) return;
  }

  if (args.dryRun) {
    console.log('\nSample listens (first 3 and last 3):');
    for (const s of [...listens.slice(0, 3), ...listens.slice(-3)]) {
      console.log(' ', JSON.stringify(s));
    }
    return;
  }

  const token = (process.env.LISTENBRAINZ_TOKEN ?? '').trim();
  if (!token) {
    throw new Error('LISTENBRAINZ_TOKEN environment variable is required (or pass --dry-run).');
  }

  const { json: auth } = await lbFetch('/validate-token', { token });
  if (!auth?.valid) {
    throw new Error('ListenBrainz token is invalid.');
  }
  const userName = auth.user_name;
  const { json: beforeCount } = await lbFetch(`/user/${encodeURIComponent(userName)}/listen-count`);
  console.log(`\nAuthenticated as "${userName}" (current listens: ${beforeCount?.payload?.count ?? '?'})`);

  const totalBatches = Math.ceil(listens.length / args.batchSize);
  for (let b = 0; b < totalBatches; b += 1) {
    const start = b * args.batchSize;
    const chunk = listens.slice(start, start + args.batchSize);
    const { remaining, resetIn } = await lbFetch('/submit-listens', {
      method: 'POST',
      token,
      body: { listen_type: 'import', payload: chunk },
    });
    console.log(`  Batch ${b + 1}/${totalBatches}: submitted ${chunk.length} listens (rate limit remaining: ${Number.isFinite(remaining) ? remaining : '?'})`);

    if (b + 1 < totalBatches) {
      if (Number.isFinite(remaining) && remaining <= 1 && Number.isFinite(resetIn) && resetIn > 0) {
        await sleep((resetIn + 1) * 1000);
      } else {
        await sleep(1100);
      }
    }
  }

  await sleep(1500);
  const { json: afterCount } = await lbFetch(`/user/${encodeURIComponent(userName)}/listen-count`);
  console.log(`\nDone! Submitted ${listens.length} listens for "${userName}" (listen-count now: ${afterCount?.payload?.count ?? '?'}).`);
  console.log('Note: ListenBrainz processes MBID mapping & stats asynchronously over the next few minutes.');
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
