import type { LedLocation } from '../../location';
import type { LedFrame } from '../../program';
import type { Palette } from '../../protocol';
import { resolveTrainTrackFrac, type CaltrainSnapshot } from './client';
import {
  CORE_STATIONS,
  findClosestCaltrainStation,
  geoToMapPx,
  getCoreTrackPoints,
  trackFracToCoreStationIndex,
  trackFracToMapPx,
} from './stations';

export const CALTRAIN_FPS = 12;
export const CALTRAIN_MAP_PANE_SEC = 20;
export const CALTRAIN_STATIONS_PANE_SEC = 10;
export const CALTRAIN_MAP_PANE_TICKS = CALTRAIN_FPS * CALTRAIN_MAP_PANE_SEC; // 240 ticks (20s)
export const CALTRAIN_STATIONS_PANE_TICKS = CALTRAIN_FPS * CALTRAIN_STATIONS_PANE_SEC; // 120 ticks (10s)
export const CALTRAIN_CYCLE_TICKS = CALTRAIN_MAP_PANE_TICKS + CALTRAIN_STATIONS_PANE_TICKS; // 360 ticks (30s)

const MAP_W = 64;
const MAP_H = 64;

// Design 1A (Option C): Warm Bronze Rail + Pure-Black LED Cutouts + White LOC / Red EXP
export const CALTRAIN_PALETTE: Palette = [
  [0x00, 0x00, 0x00], // 0: Pure Black (true LED off — optical bloom cutout around trains & rail casing)
  [0x04, 0x0c, 0x1e], // 1: Deep Bay / Ocean water
  [0x13, 0x18, 0x23], // 2: Peninsula & East Bay land (dark charcoal slate)
  [0x20, 0x2c, 0x40], // 3: Subtle coastline edge / bridges / dividers
  [0x62, 0x54, 0x42], // 4: Warm Bronze/Taupe Caltrain rail (opposite color wheel from Blue ▲N & White LOC!)
  [0xa8, 0xb8, 0xce], // 5: Secondary crisp text (silver)
  [0xff, 0xff, 0xff], // 6: Pure White (Local trains / primary numbers)
  [0xff, 0x1a, 0x30], // 7: Blazing Caltrain Red (Express/Limited trains & badge)
  [0x46, 0x52, 0x66], // 8: LOC badge bg
  [0x0b, 0x13, 0x24], // 9: Footer card bg
  [0x1b, 0x4a, 0x86], // 10: Dim Blue accent
  [0xff, 0xc8, 0x24], // 11: Amber Gold (closest station beacon)
  [0x74, 0x4e, 0x0a], // 12: Dark Amber (station halo)
  [0x28, 0xee, 0x6e], // 13: Live Green (arriving soon / live dot)
  [0x28, 0xb8, 0xff], // 14: Vivid Electric Blue (NB ▲ SF arrow + NB pulse)
  [0xff, 0x78, 0x18], // 15: Vivid Orange (SB ▼ SJ arrow + SB pulse)
];

const BLACK = 0;
const WATER = 1;
const LAND = 2;
const COAST = 3;
const RAIL = 4;
const SILVER = 5;
const WHITE = 6;
const RED = 7;
const LOC_BG = 8;
const CARD = 9;
const AMBER = 11;
const AMBER_DARK = 12;
const GREEN = 13;
const BLUE = 14;
const ORANGE = 15;

const PENINSULA_POLY: readonly (readonly [number, number])[] = [
  [37.808, -122.478],
  [37.807, -122.435],
  [37.809, -122.405],
  [37.795, -122.392],
  [37.772, -122.385],
  [37.742, -122.375],
  [37.71, -122.388],
  [37.66, -122.388],
  [37.624, -122.368],
  [37.61, -122.358],
  [37.596, -122.368],
  [37.572, -122.305],
  [37.558, -122.255],
  [37.526, -122.24],
  [37.5, -122.21],
  [37.475, -122.155],
  [37.454, -122.115],
  [37.428, -122.075],
  [37.415, -122.02],
  [37.428, -121.97],
  [37.46, -121.99],
  [37.505, -122.085],
  [37.565, -122.125],
  [37.63, -122.145],
  [37.71, -122.205],
  [37.755, -122.24],
  [37.805, -122.3],
  [37.845, -122.31],
  [37.89, -122.345],
  [37.89, -121.75],
  [37.24, -121.75],
  [37.24, -122.4],
  [37.33, -122.405],
  [37.46, -122.445],
  [37.515, -122.495],
  [37.595, -122.505],
  [37.665, -122.495],
  [37.74, -122.508],
  [37.78, -122.512],
  [37.808, -122.478],
];

const MARIN_POLY: readonly (readonly [number, number])[] = [
  [37.89, -122.58],
  [37.89, -122.44],
  [37.865, -122.465],
  [37.845, -122.478],
  [37.83, -122.478],
  [37.822, -122.525],
  [37.855, -122.565],
];

const BRIDGES: readonly (readonly [number, number, number, number])[] = [
  [37.808, -122.478, 37.83, -122.478], // Golden Gate
  [37.79, -122.388, 37.818, -122.305], // Bay Bridge
  [37.562, -122.256, 37.612, -122.138], // San Mateo-Hayward Bridge
  [37.485, -122.155, 37.515, -122.088], // Dumbarton Bridge
];

const FONT_3X5: Readonly<Record<string, readonly string[]>> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '001', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  A: ['010', '101', '111', '101', '101'],
  B: ['110', '101', '110', '101', '110'],
  C: ['011', '100', '100', '100', '011'],
  D: ['110', '101', '101', '101', '110'],
  E: ['111', '100', '110', '100', '111'],
  F: ['111', '100', '110', '100', '100'],
  G: ['011', '100', '101', '101', '011'],
  H: ['101', '101', '111', '101', '101'],
  I: ['111', '010', '010', '010', '111'],
  J: ['001', '001', '001', '101', '010'],
  K: ['101', '101', '110', '101', '101'],
  L: ['100', '100', '100', '100', '111'],
  M: ['101', '111', '111', '101', '101'],
  N: ['110', '101', '101', '101', '101'],
  O: ['010', '101', '101', '101', '010'],
  P: ['110', '101', '110', '100', '100'],
  Q: ['010', '101', '101', '011', '001'],
  R: ['110', '101', '110', '101', '101'],
  S: ['011', '100', '010', '001', '110'],
  T: ['111', '010', '010', '010', '010'],
  U: ['101', '101', '101', '101', '111'],
  V: ['101', '101', '101', '101', '010'],
  W: ['101', '101', '111', '111', '101'],
  X: ['101', '101', '010', '101', '101'],
  Y: ['101', '101', '010', '010', '010'],
  Z: ['111', '001', '010', '100', '111'],
  '-': ['00', '00', '11', '00', '00'],
  '+': ['000', '010', '111', '010', '000'],
  '.': ['0', '0', '0', '0', '1'],
  ' ': ['00', '00', '00', '00', '00'],
};

// Proportional 3x5 overrides for Pane 2 full station names (narrower I and 1px space fit SAN FRANCISCO & MOUNTAIN VIEW cleanly).
const PROP_FONT_3X5: Readonly<Record<string, readonly string[]>> = {
  ...FONT_3X5,
  I: ['1', '1', '1', '1', '1'],
  ' ': ['0', '0', '0', '0', '0'],
};

function pointInPoly(px: number, py: number, poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function buildBaseBayMap(): Uint8Array {
  const penPx = PENINSULA_POLY.map(([lat, lon]) => geoToMapPx(lat, lon, MAP_W, MAP_H));
  const marPx = MARIN_POLY.map(([lat, lon]) => geoToMapPx(lat, lon, MAP_W, MAP_H));

  const landMask = new Uint8Array(MAP_W * MAP_H);
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      if (pointInPoly(cx, cy, penPx) || pointInPoly(cx, cy, marPx)) {
        landMask[y * MAP_W + x] = 1;
      }
    }
  }

  const buf = new Uint8Array(MAP_W * MAP_H);
  buf.fill(WATER);

  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const idx = y * MAP_W + x;
      if (!landMask[idx]) continue;
      let isEdge = false;
      if (
        (x > 0 && !landMask[idx - 1]) ||
        (x + 1 < MAP_W && !landMask[idx + 1]) ||
        (y > 0 && !landMask[idx - MAP_W]) ||
        (y + 1 < MAP_H && !landMask[idx + MAP_W])
      ) {
        isEdge = true;
      }
      buf[idx] = isEdge ? COAST : LAND;
    }
  }

  // Subtle dotted bridges over water pixels
  for (const [lat1, lon1, lat2, lon2] of BRIDGES) {
    const [x0, y0] = geoToMapPx(lat1, lon1, MAP_W, MAP_H);
    const [x1, y1] = geoToMapPx(lat2, lon2, MAP_W, MAP_H);
    const steps = Math.max(Math.floor(Math.hypot(x1 - x0, y1 - y0) * 2), 1);
    for (let s = 0; s <= steps; s++) {
      const bx = Math.round(x0 + ((x1 - x0) * s) / steps);
      const by = Math.round(y0 + ((y1 - y0) * s) / steps);
      if (bx >= 0 && bx < MAP_W && by >= 0 && by < MAP_H && !landMask[by * MAP_W + bx]) {
        if ((bx + by) % 2 === 0) buf[by * MAP_W + bx] = COAST;
      }
    }
  }

  // Crisp dark-cased luminous Caltrain Peninsula rail corridor
  const trackPts = getCoreTrackPoints();
  const trackSet = new Set<number>();
  for (let i = 0; i < trackPts.length - 1; i++) {
    const [x0, y0] = trackPts[i];
    const [x1, y1] = trackPts[i + 1];
    const steps = Math.max(Math.floor(Math.hypot(x1 - x0, y1 - y0) * 4), 1);
    for (let s = 0; s <= steps; s++) {
      const rx = Math.round(x0 + ((x1 - x0) * s) / steps);
      const ry = Math.round(y0 + ((y1 - y0) * s) / steps);
      if (rx >= 0 && rx < MAP_W && ry >= 0 && ry < MAP_H) {
        trackSet.add(ry * MAP_W + rx);
      }
    }
  }

  for (const idx of trackSet) {
    const rx = idx % MAP_W;
    const ry = (idx - rx) / MAP_W;
    for (const [dx, dy] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ]) {
      const nx = rx + dx;
      const ny = ry + dy;
      if (nx >= 0 && nx < MAP_W && ny >= 0 && ny < MAP_H) {
        const nIdx = ny * MAP_W + nx;
        if (!trackSet.has(nIdx)) buf[nIdx] = BLACK;
      }
    }
  }
  for (const idx of trackSet) {
    buf[idx] = RAIL;
  }

  return buf;
}

const BASE_BAY_MAP = buildBaseBayMap();

function setPx(buf: Uint8Array, w: number, h: number, x: number, y: number, c: number): void {
  if (x >= 0 && x < w && y >= 0 && y < h) {
    buf[y * w + x] = c;
  }
}

function fillRect(
  buf: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  c: number,
): void {
  for (let y = y0; y < y0 + rh; y++) {
    if (y < 0 || y >= h) continue;
    const row = y * w;
    for (let x = x0; x < x0 + rw; x++) {
      if (x >= 0 && x < w) buf[row + x] = c;
    }
  }
}

function hline(buf: Uint8Array, w: number, h: number, x0: number, x1: number, y: number, c: number): void {
  if (y < 0 || y >= h) return;
  const row = y * w;
  for (let x = Math.max(0, x0); x <= Math.min(w - 1, x1); x++) {
    buf[row + x] = c;
  }
}

function vline(buf: Uint8Array, w: number, h: number, x: number, y0: number, y1: number, c: number): void {
  if (x < 0 || x >= w) return;
  for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y++) {
    buf[y * w + x] = c;
  }
}

function drawTextPropClipped(
  buf: Uint8Array,
  w: number,
  h: number,
  text: string,
  x0: number,
  y0: number,
  c: number,
  clipY0: number,
  clipY1: number,
): number {
  let x = x0;
  for (const ch of text.toUpperCase()) {
    const g = PROP_FONT_3X5[ch];
    if (!g) {
      x += 2;
      continue;
    }
    for (let dy = 0; dy < g.length; dy++) {
      const py = y0 + dy;
      if (py < clipY0 || py > clipY1) continue;
      const row = g[dy];
      for (let dx = 0; dx < row.length; dx++) {
        if (row[dx] === '1') setPx(buf, w, h, x + dx, py, c);
      }
    }
    x += g[0].length + 1;
  }
  return x;
}

function measureText3x5(text: string, spacing = 1): number {
  let width = 0;
  const upper = text.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const g = FONT_3X5[upper[i]];
    width += g ? g[0].length : 2;
    if (i + 1 < upper.length) width += spacing;
  }
  return width;
}

function drawText3x5(
  buf: Uint8Array,
  w: number,
  h: number,
  text: string,
  x0: number,
  y0: number,
  c: number,
  spacing = 1,
): number {
  let x = x0;
  for (const ch of text.toUpperCase()) {
    const g = FONT_3X5[ch];
    if (!g) {
      x += 2;
      continue;
    }
    for (let dy = 0; dy < g.length; dy++) {
      const row = g[dy];
      for (let dx = 0; dx < row.length; dx++) {
        if (row[dx] === '1') setPx(buf, w, h, x + dx, y0 + dy, c);
      }
    }
    x += g[0].length + spacing;
  }
  return x;
}

function drawTinyUp(buf: Uint8Array, w: number, h: number, cx: number, cy: number, c: number): void {
  setPx(buf, w, h, cx, cy, c);
  setPx(buf, w, h, cx - 1, cy + 1, c);
  setPx(buf, w, h, cx, cy + 1, c);
  setPx(buf, w, h, cx + 1, cy + 1, c);
}

function drawTinyDown(buf: Uint8Array, w: number, h: number, cx: number, cy: number, c: number): void {
  setPx(buf, w, h, cx - 1, cy, c);
  setPx(buf, w, h, cx, cy, c);
  setPx(buf, w, h, cx + 1, cy, c);
  setPx(buf, w, h, cx, cy + 1, c);
}

export function formatCountdownLabel(targetMs: number | null, nowMs: number): { label: string; soon: boolean } {
  if (targetMs === null) return { label: '--', soon: false };
  const diffMin = Math.round((targetMs - nowMs) / 60_000);
  if (diffMin <= 0) return { label: 'NOW', soon: true };
  if (diffMin <= 59) return { label: `${diffMin}M`, soon: diffMin <= 5 };
  if (diffMin < 120) return { label: '1H+', soon: false };
  return { label: `${Math.floor(diffMin / 60)}H`, soon: false };
}

/**
 * Pane 1: Render Design 1A (Option C — Warm Bronze Rail SF Bay Area Map + On-Track Train Cutouts + LOC/EXP Footer).
 */
export function renderCaltrainMapPane(
  width: number,
  height: number,
  snapshot: CaltrainSnapshot | null,
  location: LedLocation,
  tick: number,
  nowMs = Date.now(),
  target?: Uint8Array,
): LedFrame {
  const pixelCount = width * height;
  const buf = target && target.length === pixelCount ? target : new Uint8Array(pixelCount);
  buf.fill(WATER);

  // Copy pre-rasterized 64x64 Bay Area map into Boards 1 + 2
  const copyW = Math.min(width, MAP_W);
  const copyH = Math.min(height, MAP_H);
  for (let y = 0; y < copyH; y++) {
    const srcOff = y * MAP_W;
    const dstOff = y * width;
    buf.set(BASE_BAY_MAP.subarray(srcOff, srcOff + copyW), dstOff);
  }

  const pulse = Math.floor(tick / 6) % 2 === 0;
  const anim3 = Math.floor(tick / 3) % 3;

  // Minimal corner labels + top-right legend (▲ blue, ▼ orange, status beacon)
  drawText3x5(buf, width, height, 'SF', 18, 8, SILVER);
  drawText3x5(buf, width, height, 'SJ', 54, 48, SILVER);
  drawTinyUp(buf, width, height, 46, 3, BLUE);
  drawTinyDown(buf, width, height, 53, 3, ORANGE);
  const isLive = snapshot?.source === '511-live';
  const statusColor = isLive ? (pulse ? GREEN : COAST) : pulse ? AMBER : COAST;
  fillRect(buf, width, height, 59, 3, 2, 2, statusColor);

  // Resolve closest station (from snapshot or directly from shared location while loading)
  const station = snapshot?.station ?? findClosestCaltrainStation(location.lat, location.lon).station;

  // Pulsing amber target beacon right on the closest station along the Peninsula track
  const [ux, uy] = geoToMapPx(station.lat, station.lon, MAP_W, MAP_H);
  const uix = Math.max(2, Math.min(MAP_W - 3, Math.round(ux)));
  const uiy = Math.max(2, Math.min(MAP_H - 3, Math.round(uy)));
  if (pulse) {
    setPx(buf, width, height, uix - 2, uiy, AMBER_DARK);
    setPx(buf, width, height, uix + 2, uiy, AMBER_DARK);
    setPx(buf, width, height, uix, uiy - 2, AMBER_DARK);
    setPx(buf, width, height, uix, uiy + 2, AMBER_DARK);
  }
  setPx(buf, width, height, uix - 1, uiy, AMBER);
  setPx(buf, width, height, uix + 1, uiy, AMBER);
  setPx(buf, width, height, uix, uiy - 1, AMBER);
  setPx(buf, width, height, uix, uiy + 1, AMBER);
  setPx(buf, width, height, uix, uiy, pulse ? WHITE : AMBER);

  // Design 1A (Option C): Draw every live train centered squarely ON the rail inside a 1px pure-black LED bloom cutout
  // with an animated forward Electric-Blue (▲N) / Orange (▼S) directional pulse.
  // Alternate draw order every ~1s so opposing NB/SB trains passing at the same pixel both stay visible on-track,
  // and skip South County trains south of the SF-SJ map frame so they don't pile up on SJ Diridon.
  const trains = snapshot?.trains ?? [];
  const flipOrder = Math.floor(tick / CALTRAIN_FPS) % 2 === 1;
  const count = trains.length;

  interface ResolvedTrainDraw {
    ix: number;
    iy: number;
    bodyColor: number;
    dirColor: number;
    a1x: number;
    a1y: number;
    a2x: number;
    a2y: number;
  }
  const draws: ResolvedTrainDraw[] = [];

  for (let i = 0; i < count; i++) {
    const tr = trains[flipOrder ? count - 1 - i : i];
    if (tr.southOfMap) continue;
    const resolvedFrac = resolveTrainTrackFrac(tr, nowMs);
    if (resolvedFrac === null) continue;
    const frac = Math.max(0.02, Math.min(0.98, resolvedFrac));
    const [tx, ty] = trackFracToMapPx(frac);
    const ix = Math.round(tx - 0.5);
    const iy = Math.round(ty - 0.5);
    const ahead1 = trackFracToMapPx(tr.direction === 'N' ? frac - 0.026 : frac + 0.026);
    const ahead2 = trackFracToMapPx(tr.direction === 'N' ? frac - 0.052 : frac + 0.052);
    draws.push({
      ix,
      iy,
      bodyColor: tr.tier === 'express' ? RED : WHITE,
      dirColor: tr.direction === 'N' ? BLUE : ORANGE,
      a1x: Math.round(ahead1[0]),
      a1y: Math.round(ahead1[1]),
      a2x: Math.round(ahead2[0]),
      a2y: Math.round(ahead2[1]),
    });

    // Pass 1: Carve a rounded 4x4 pure-black optical pocket so rail LEDs never bleed into train dots
    for (let dy = -1; dy <= 2; dy++) {
      for (let dx = -1; dx <= 2; dx++) {
        if ((dx === -1 || dx === 2) && (dy === -1 || dy === 2)) continue;
        setPx(buf, width, height, ix + dx, iy + dy, BLACK);
      }
    }
  }

  // Pass 2: Draw bright train dots + forward directional pulses on top of all cutouts
  for (const d of draws) {
    if (anim3 === 0) {
      setPx(buf, width, height, d.a1x, d.a1y, d.dirColor);
    } else if (anim3 === 1) {
      setPx(buf, width, height, d.a1x, d.a1y, d.dirColor);
      setPx(buf, width, height, d.a2x, d.a2y, d.dirColor);
    } else {
      setPx(buf, width, height, d.a2x, d.a2y, d.dirColor);
    }
    fillRect(buf, width, height, d.ix, d.iy, 2, 2, d.bodyColor);
  }

  // Board 3 Footer (y=64..95): Closest Station + Next Local & Next Express/Limited NB & SB timetable
  const footerY = Math.min(64, Math.max(0, height - 32));
  fillRect(buf, width, height, 0, footerY, width, height - footerY, CARD);
  hline(buf, width, height, 0, width - 1, footerY, RED);

  // Station name (left) + ▲N / ▼S column headers (right)
  const label = station.shortName.slice(0, 9);
  drawText3x5(buf, width, height, label, 2, footerY + 3, AMBER);
  drawTinyUp(buf, width, height, 41, footerY + 4, BLUE);
  drawText3x5(buf, width, height, 'N', 44, footerY + 3, BLUE);
  drawTinyDown(buf, width, height, 54, footerY + 4, ORANGE);
  drawText3x5(buf, width, height, 'S', 57, footerY + 3, ORANGE);
  hline(buf, width, height, 2, width - 3, footerY + 9, COAST);

  const locNb = formatCountdownLabel(snapshot?.nextLocal.nbMs ?? null, nowMs);
  const locSb = formatCountdownLabel(snapshot?.nextLocal.sbMs ?? null, nowMs);
  const expNb = formatCountdownLabel(snapshot?.nextExpress.nbMs ?? null, nowMs);
  const expSb = formatCountdownLabel(snapshot?.nextExpress.sbMs ?? null, nowMs);

  // Row 1: Next Local train (NB & SB)
  fillRect(buf, width, height, 3, footerY + 12, 15, 7, LOC_BG);
  drawText3x5(buf, width, height, 'LOC', 5, footerY + 13, WHITE);
  drawText3x5(
    buf,
    width,
    height,
    locNb.label,
    47 - measureText3x5(locNb.label),
    footerY + 13,
    locNb.soon ? GREEN : locNb.label === '--' ? COAST : WHITE,
  );
  drawText3x5(
    buf,
    width,
    height,
    locSb.label,
    61 - measureText3x5(locSb.label),
    footerY + 13,
    locSb.soon ? GREEN : locSb.label === '--' ? COAST : WHITE,
  );

  // Row 2: Next Express / Limited train (NB & SB)
  fillRect(buf, width, height, 3, footerY + 22, 15, 7, RED);
  drawText3x5(buf, width, height, 'EXP', 5, footerY + 23, WHITE);
  drawText3x5(
    buf,
    width,
    height,
    expNb.label,
    47 - measureText3x5(expNb.label),
    footerY + 23,
    expNb.soon ? GREEN : expNb.label === '--' ? COAST : WHITE,
  );
  drawText3x5(
    buf,
    width,
    height,
    expSb.label,
    61 - measureText3x5(expSb.label),
    footerY + 23,
    expSb.soon ? GREEN : expSb.label === '--' ? COAST : WHITE,
  );

  return { palette: CALTRAIN_PALETTE, pixels: buf };
}

/**
 * Pane 2 (Option 2): Smooth 15s vertical pan across ALL core SF -> San Jose stations with full unabbreviated
 * station names on twin warm-bronze SB (left) / NB (right) rails and live on-track train positions.
 */
export function renderCaltrainStationsPane(
  width: number,
  height: number,
  snapshot: CaltrainSnapshot | null,
  location: LedLocation,
  tick: number,
  nowMs = Date.now(),
  target?: Uint8Array,
): LedFrame {
  const pixelCount = width * height;
  const buf = target && target.length === pixelCount ? target : new Uint8Array(pixelCount);
  buf.fill(WATER);

  const pulse = Math.floor(tick / 6) % 2 === 0;
  const anim3 = Math.floor(tick / 3) % 3;
  const xSb = 4;
  const xNb = 11;

  // Compact top header (y=0..9) showing ▼S (orange) left track, ▲N (blue) right track, and ALL STATIONS
  fillRect(buf, width, height, 0, 0, width, 9, CARD);
  hline(buf, width, height, 0, width - 1, 9, RED);
  drawTinyDown(buf, width, height, xSb, 3, ORANGE);
  drawTinyUp(buf, width, height, xNb, 3, BLUE);
  drawTextPropClipped(buf, width, height, 'ALL STATIONS', 16, 2, WHITE, 0, 8);

  const clipY0 = 10;
  const clipY1 = height - 1;
  const rowPitch = 7; // Crisp 5px text + 2px breathing room for every single station
  const n = CORE_STATIONS.length;
  const totalTrackH = (n - 1) * rowPitch;
  const viewH = Math.max(1, clipY1 - clipY0 - 8);
  const maxScroll = Math.max(0, totalTrackH - viewH);

  // Smooth 10s pan profile: hold 1.0s at San Francisco, ease smoothly to San Jose over 7.5s, hold 1.5s at San Jose
  const tickInCycle = ((tick % CALTRAIN_CYCLE_TICKS) + CALTRAIN_CYCLE_TICKS) % CALTRAIN_CYCLE_TICKS;
  const tickInPane =
    tickInCycle >= CALTRAIN_MAP_PANE_TICKS
      ? tickInCycle - CALTRAIN_MAP_PANE_TICKS
      : tickInCycle % CALTRAIN_STATIONS_PANE_TICKS;
  const secInPane = tickInPane / CALTRAIN_FPS;
  let panFrac = 0;
  if (secInPane < 1.0) {
    panFrac = 0;
  } else if (secInPane < 8.5) {
    const u = (secInPane - 1.0) / 7.5;
    panFrac = u * u * (3 - 2 * u);
  } else {
    panFrac = 1;
  }
  const scrollY = panFrac * maxScroll;
  const idxToY = (idx: number): number => clipY0 + 4 + idx * rowPitch - scrollY;

  const yStart = Math.max(clipY0, Math.round(idxToY(0)));
  const yEnd = Math.min(clipY1, Math.round(idxToY(n - 1)));

  // Twin warm-bronze SB (left) & NB (right) rails with pure-black casing
  for (const rx of [xSb, xNb]) {
    vline(buf, width, height, rx - 1, yStart, yEnd, BLACK);
    vline(buf, width, height, rx + 1, yStart, yEnd, BLACK);
    vline(buf, width, height, rx, yStart, yEnd, RAIL);
  }

  const closestStation = snapshot?.station ?? findClosestCaltrainStation(location.lat, location.lon).station;

  // Draw all core stations with full names (closest station highlighted in glowing Amber band)
  for (let i = 0; i < n; i++) {
    const st = CORE_STATIONS[i];
    const sy = Math.round(idxToY(i));
    if (sy < clipY0 - 4 || sy > clipY1 + 4) continue;

    if (st.id === closestStation.id) {
      const bandTop = Math.max(clipY0, sy - 3);
      const bandBot = Math.min(clipY1, sy + 3);
      for (let ry = bandTop; ry <= bandBot; ry++) {
        hline(buf, width, height, 1, width - 3, ry, AMBER_DARK);
      }
      if (sy >= clipY0 && sy <= clipY1) {
        hline(buf, width, height, xSb - 2, xNb + 2, sy, AMBER);
      }
      for (let dy = -1; dy <= 1; dy++) {
        const py = sy + dy;
        if (py >= clipY0 && py <= clipY1) {
          fillRect(buf, width, height, xSb - 1, py, 3, 1, AMBER);
          fillRect(buf, width, height, xNb - 1, py, 3, 1, AMBER);
        }
      }
      drawTextPropClipped(buf, width, height, st.panLabel, 15, sy - 2, pulse ? AMBER : WHITE, clipY0, clipY1);
    } else {
      if (sy >= clipY0 && sy <= clipY1) {
        hline(buf, width, height, xSb + 2, xNb - 2, sy, COAST);
        setPx(buf, width, height, xNb + 2, sy, SILVER);
      }
      drawTextPropClipped(
        buf,
        width,
        height,
        st.panLabel,
        15,
        sy - 2,
        st.isMajor ? WHITE : SILVER,
        clipY0,
        clipY1,
      );
    }
  }

  // Draw live trains centered on SB (left) or NB (right) rail with pure-black optical cutouts + forward pulses
  const trains = snapshot?.trains ?? [];
  const flipOrder = Math.floor(tick / CALTRAIN_FPS) % 2 === 1;
  const count = trains.length;

  interface StationTrainDraw {
    ix: number;
    iy: number;
    isNb: boolean;
    bodyColor: number;
  }
  const draws: StationTrainDraw[] = [];

  for (let i = 0; i < count; i++) {
    const tr = trains[flipOrder ? count - 1 - i : i];
    if (tr.southOfMap) continue;
    const resolvedFrac = resolveTrainTrackFrac(tr, nowMs);
    if (resolvedFrac === null) continue;
    const stIdx = trackFracToCoreStationIndex(resolvedFrac);
    const iy = Math.round(idxToY(stIdx) - 0.5);
    if (iy < clipY0 - 2 || iy > clipY1 + 1) continue;

    const isNb = tr.direction === 'N';
    const ix = (isNb ? xNb : xSb) - 1;
    draws.push({
      ix,
      iy,
      isNb,
      bodyColor: tr.tier === 'express' ? RED : WHITE,
    });

    // Pass 1: Pure-black optical bloom pocket
    for (let dy = -1; dy <= 2; dy++) {
      const py = iy + dy;
      if (py < clipY0 || py > clipY1) continue;
      for (let dx = -1; dx <= 2; dx++) {
        if ((dx === -1 || dx === 2) && (dy === -1 || dy === 2)) continue;
        setPx(buf, width, height, ix + dx, py, BLACK);
      }
    }
  }

  // Pass 2: Bright 2x2 train dot + animated Blue (▲N) / Orange (▼S) leading pulse
  for (const d of draws) {
    const cx = d.isNb ? d.ix + 1 : d.ix;
    const dirColor = d.isNb ? BLUE : ORANGE;
    if (d.isNb) {
      if ((anim3 === 0 || anim3 === 1) && d.iy - 1 >= clipY0 && d.iy - 1 <= clipY1) {
        setPx(buf, width, height, cx, d.iy - 1, dirColor);
      }
      if ((anim3 === 1 || anim3 === 2) && d.iy - 2 >= clipY0 && d.iy - 2 <= clipY1) {
        setPx(buf, width, height, cx, d.iy - 2, dirColor);
      }
    } else {
      if ((anim3 === 0 || anim3 === 1) && d.iy + 2 >= clipY0 && d.iy + 2 <= clipY1) {
        setPx(buf, width, height, cx, d.iy + 2, dirColor);
      }
      if ((anim3 === 1 || anim3 === 2) && d.iy + 3 >= clipY0 && d.iy + 3 <= clipY1) {
        setPx(buf, width, height, cx, d.iy + 3, dirColor);
      }
    }
    for (let dy = 0; dy < 2; dy++) {
      const py = d.iy + dy;
      if (py >= clipY0 && py <= clipY1) {
        setPx(buf, width, height, d.ix, py, d.bodyColor);
        setPx(buf, width, height, d.ix + 1, py, d.bodyColor);
      }
    }
  }

  // Subtle 1px scroll thumb on far-right edge (x = width - 1)
  const barH = Math.max(1, clipY1 - clipY0 - 2);
  const thumbH = Math.max(10, Math.round(barH * (viewH / Math.max(1, totalTrackH))));
  const thumbY = clipY0 + 1 + Math.round(panFrac * (barH - thumbH));
  vline(buf, width, height, width - 1, clipY0 + 1, clipY1 - 1, CARD);
  vline(buf, width, height, width - 1, thumbY, Math.min(clipY1 - 1, thumbY + thumbH), COAST);

  return { palette: CALTRAIN_PALETTE, pixels: buf };
}

/**
 * Render the active Caltrain frame, alternating in a 30-second cycle:
 * - Pane 1 (20s): SF Bay Area live map + closest-station LOC/EXP footer
 * - Pane 2 (10s): Smooth vertical pan across all SF -> San Jose stations on a two-way track
 */
export function renderCaltrainFrame(
  width: number,
  height: number,
  snapshot: CaltrainSnapshot | null,
  location: LedLocation,
  tick: number,
  nowMs = Date.now(),
  target?: Uint8Array,
  paneOverride?: 'map' | 'stations',
): LedFrame {
  const tickInCycle = ((Math.floor(tick) % CALTRAIN_CYCLE_TICKS) + CALTRAIN_CYCLE_TICKS) % CALTRAIN_CYCLE_TICKS;
  const pane: 'map' | 'stations' =
    paneOverride ?? (tickInCycle < CALTRAIN_MAP_PANE_TICKS ? 'map' : 'stations');
  if (pane === 'stations') {
    return renderCaltrainStationsPane(width, height, snapshot, location, tick, nowMs, target);
  }
  return renderCaltrainMapPane(width, height, snapshot, location, tick, nowMs, target);
}
