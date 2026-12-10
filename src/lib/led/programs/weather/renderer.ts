import type { LedFrame } from '../../program';
import type { Palette, Rgb } from '../../protocol';
import type { WeatherConditionKind, WeatherLocation, WeatherSnapshot } from './types';

// Compact 3x5 (4px for N, 5px for W) Tidbyt-inspired pixel font
const FONT_3X5: Record<string, readonly string[]> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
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
  N: ['1001', '1101', '1011', '1001', '1001'],
  O: ['010', '101', '101', '101', '010'],
  P: ['110', '101', '110', '100', '100'],
  Q: ['010', '101', '101', '111', '011'],
  R: ['110', '101', '110', '101', '101'],
  S: ['011', '100', '010', '001', '110'],
  T: ['111', '010', '010', '010', '010'],
  U: ['101', '101', '101', '101', '111'],
  V: ['101', '101', '101', '101', '010'],
  W: ['10001', '10001', '10101', '11011', '10001'],
  X: ['101', '101', '010', '101', '101'],
  Y: ['101', '101', '010', '010', '010'],
  Z: ['111', '001', '010', '100', '111'],
  ':': ['0', '1', '0', '1', '0'],
  '.': ['0', '0', '0', '0', '1'],
  ',': ['0', '0', '0', '1', '1'],
  '-': ['000', '000', '111', '000', '000'],
  '%': ['101', '001', '010', '100', '101'],
  '°': ['11', '11', '00', '00', '00'],
  ' ': ['00', '00', '00', '00', '00'],
  '/': ['001', '001', '010', '100', '100'],
};

// Bold 7x11 digits for primary temperature display
const FONT_BIG_DIGITS: Record<string, readonly string[]> = {
  '0': [
    '0111110',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '0111110',
  ],
  '1': [
    '0001100',
    '0011100',
    '0111100',
    '0001100',
    '0001100',
    '0001100',
    '0001100',
    '0001100',
    '0001100',
    '0001100',
    '0111111',
  ],
  '2': [
    '0111110',
    '1100011',
    '0000011',
    '0000011',
    '0000110',
    '0011100',
    '0110000',
    '1100000',
    '1100000',
    '1100000',
    '1111111',
  ],
  '3': [
    '0111110',
    '1100011',
    '0000011',
    '0000011',
    '0011110',
    '0011110',
    '0000011',
    '0000011',
    '0000011',
    '1100011',
    '0111110',
  ],
  '4': [
    '0000110',
    '0001110',
    '0011110',
    '0110110',
    '1100110',
    '1100110',
    '1111111',
    '0000110',
    '0000110',
    '0000110',
    '0000110',
  ],
  '5': [
    '1111111',
    '1100000',
    '1100000',
    '1100000',
    '1111110',
    '0000011',
    '0000011',
    '0000011',
    '0000011',
    '1100011',
    '0111110',
  ],
  '6': [
    '0111110',
    '1100011',
    '1100000',
    '1100000',
    '1111110',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '0111110',
  ],
  '7': [
    '1111111',
    '1100011',
    '0000011',
    '0000110',
    '0001100',
    '0001100',
    '0011000',
    '0011000',
    '0011000',
    '0011000',
    '0011000',
  ],
  '8': [
    '0111110',
    '1100011',
    '1100011',
    '1100011',
    '0111110',
    '0111110',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '0111110',
  ],
  '9': [
    '0111110',
    '1100011',
    '1100011',
    '1100011',
    '1100011',
    '0111111',
    '0000011',
    '0000011',
    '0000011',
    '1100011',
    '0111110',
  ],
  '°': [
    '0110',
    '1001',
    '1001',
    '0110',
    '0000',
    '0000',
    '0000',
    '0000',
    '0000',
    '0000',
    '0000',
  ],
  '-': [
    '00000',
    '00000',
    '00000',
    '00000',
    '11111',
    '11111',
    '00000',
    '00000',
    '00000',
    '00000',
    '00000',
  ],
};

function buildSkyPalette(condition: WeatherConditionKind): Palette {
  let skyTop: Rgb;
  let skyMid: Rgb;
  let skyLow: Rgb;
  let trayBg: Rgb;
  let cloudHi: Rgb;
  let cloudLo: Rgb;

  switch (condition) {
    case 'clear_night':
      skyTop = [0x06, 0x0a, 0x1c];
      skyMid = [0x0f, 0x1a, 0x38];
      skyLow = [0x1b, 0x2d, 0x56];
      trayBg = [0x08, 0x10, 0x22];
      cloudHi = [0x6c, 0x7e, 0xa0];
      cloudLo = [0x3d, 0x4e, 0x70];
      break;
    case 'storm':
      skyTop = [0x0c, 0x12, 0x22];
      skyMid = [0x18, 0x22, 0x38];
      skyLow = [0x26, 0x34, 0x52];
      trayBg = [0x08, 0x0e, 0x1c];
      cloudHi = [0x76, 0x88, 0xa2];
      cloudLo = [0x3a, 0x48, 0x62];
      break;
    case 'rain':
      skyTop = [0x12, 0x1b, 0x2b];
      skyMid = [0x1e, 0x2d, 0x44];
      skyLow = [0x2d, 0x41, 0x5e];
      trayBg = [0x0a, 0x13, 0x22];
      cloudHi = [0x8d, 0xa0, 0xb8];
      cloudLo = [0x4d, 0x5e, 0x78];
      break;
    case 'fog':
    case 'cloudy':
      skyTop = [0x1c, 0x2b, 0x40];
      skyMid = [0x33, 0x46, 0x5c];
      skyLow = [0x54, 0x6a, 0x80];
      trayBg = [0x09, 0x10, 0x1c];
      cloudHi = [0xc0, 0xce, 0xdc];
      cloudLo = [0x7e, 0x92, 0xa8];
      break;
    case 'snow':
      skyTop = [0x16, 0x28, 0x44];
      skyMid = [0x2a, 0x44, 0x68];
      skyLow = [0x4c, 0x6e, 0x94];
      trayBg = [0x09, 0x10, 0x1e];
      cloudHi = [0xe8, 0xf2, 0xff];
      cloudLo = [0x9a, 0xb2, 0xce];
      break;
    case 'sunny':
    case 'partly_cloudy':
    default:
      skyTop = [0x09, 0x22, 0x54];
      skyMid = [0x12, 0x40, 0x84];
      skyLow = [0x24, 0x68, 0xb4];
      trayBg = [0x07, 0x0d, 0x1a];
      cloudHi = [0xeb, 0xf2, 0xfc];
      cloudLo = [0x9e, 0xb8, 0xd6];
      break;
  }

  return [
    [0x00, 0x00, 0x00], // 0: Black / drop shadow
    skyTop,             // 1: Sky top
    skyMid,             // 2: Sky mid
    skyLow,             // 3: Sky horizon
    trayBg,             // 4: Lower glass tray bg
    cloudLo,            // 5: Cloud underside
    cloudHi,            // 6: Cloud bright
    [0xff, 0xff, 0xff], // 7: Pure white text & curve nodes
    [0xff, 0xdc, 0x40], // 8: Sun / warm yellow / lightning
    [0xff, 0x92, 0x28], // 9: Amber / warm curve
    [0xff, 0x5a, 0x46], // 10: Hot coral-orange curve
    [0x38, 0xbd, 0xf8], // 11: Cyan rain / cool temp curve
    [0x1e, 0x29, 0x3e], // 12: Divider / under-curve grid
    [0x6d, 0x85, 0xa6], // 13: Muted slate axis label
    [0x56, 0xe3, 0x9f], // 14: Mint accent
    [0xf6, 0xe8, 0x9e], // 15: Moon / stars / H-L warm white
  ];
}

function setPx(buf: Uint8Array, w: number, h: number, x: number, y: number, c: number): void {
  if (x >= 0 && x < w && y >= 0 && y < h) buf[y * w + x] = c;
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

function fillRoundRect(
  buf: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  c: number,
): void {
  fillRect(buf, w, h, x0 + 1, y0, rw - 2, rh, c);
  fillRect(buf, w, h, x0, y0 + 1, rw, rh - 2, c);
}

function fillCircle(buf: Uint8Array, w: number, h: number, cx: number, cy: number, r: number, c: number): void {
  const r2 = r * r + r;
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy <= r2) setPx(buf, w, h, cx + dx, cy + dy, c);
    }
  }
}

function drawHLine(buf: Uint8Array, w: number, h: number, x0: number, x1: number, y: number, c: number): void {
  if (y < 0 || y >= h) return;
  const start = Math.max(0, x0);
  const end = Math.min(w - 1, x1);
  const row = y * w;
  for (let x = start; x <= end; x++) buf[row + x] = c;
}

function drawLine(
  buf: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  c: number,
): void {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / steps);
    const y = Math.round(y0 + ((y1 - y0) * i) / steps);
    setPx(buf, w, h, x, y, c);
  }
}

function measureText(text: string, font: Record<string, readonly string[]>, spacing = 1): number {
  const upper = text.toUpperCase();
  let total = 0;
  for (let i = 0; i < upper.length; i++) {
    const glyph = font[upper[i]] ?? font[' '];
    if (!glyph) continue;
    total += glyph[0].length;
    if (i < upper.length - 1) total += spacing;
  }
  return total;
}

function drawText(
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  text: string,
  color: number,
  font: Record<string, readonly string[]> = FONT_3X5,
  spacing = 1,
  outline?: number,
): number {
  const upper = text.toUpperCase();

  // Pass 1: full 1px dark outline (halo) so bright text pops cleanly off illuminated sky LEDs
  if (outline !== undefined) {
    let ox = x;
    for (let i = 0; i < upper.length; i++) {
      const glyph = font[upper[i]] ?? font[' '];
      if (!glyph) continue;
      const gw = glyph[0].length;
      for (let gy = 0; gy < glyph.length; gy++) {
        const row = glyph[gy];
        for (let gx = 0; gx < gw; gx++) {
          if (row[gx] === '1') {
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                if (dx !== 0 || dy !== 0) {
                  setPx(buf, w, h, ox + gx + dx, y + gy + dy, outline);
                }
              }
            }
          }
        }
      }
      ox += gw + spacing;
    }
  }

  // Pass 2: crisp foreground glyph pixels
  let cx = x;
  for (let i = 0; i < upper.length; i++) {
    const glyph = font[upper[i]] ?? font[' '];
    if (!glyph) continue;
    const gw = glyph[0].length;
    for (let gy = 0; gy < glyph.length; gy++) {
      const row = glyph[gy];
      for (let gx = 0; gx < gw; gx++) {
        if (row[gx] === '1') {
          setPx(buf, w, h, cx + gx, y + gy, color);
        }
      }
    }
    cx += gw + spacing;
  }
  return cx;
}

function drawTextCentered(
  buf: Uint8Array,
  w: number,
  h: number,
  cx: number,
  y: number,
  text: string,
  color: number,
  font: Record<string, readonly string[]> = FONT_3X5,
  spacing = 1,
  shadow?: number,
): void {
  const tw = measureText(text, font, spacing);
  drawText(buf, w, h, cx - Math.floor(tw / 2), y, text, color, font, spacing, shadow);
}

function drawCloud(buf: Uint8Array, w: number, h: number, x: number, y: number, cw: number, hi: number, lo: number): void {
  if (cw >= 18) {
    fillRoundRect(buf, w, h, x + 2, y + 5, cw - 4, 6, hi);
    fillCircle(buf, w, h, x + 6, y + 5, 3, hi);
    fillCircle(buf, w, h, x + 11, y + 4, 4, hi);
    fillCircle(buf, w, h, x + cw - 5, y + 6, 3, hi);
    fillRect(buf, w, h, x + 2, y + 9, cw - 4, 2, lo);
    drawHLine(buf, w, h, x + 3, x + cw - 4, y + 11, lo);
  } else {
    fillRoundRect(buf, w, h, x + 1, y + 4, cw - 2, 5, hi);
    fillCircle(buf, w, h, x + 4, y + 4, 2, hi);
    fillCircle(buf, w, h, x + 8, y + 3, 3, hi);
    fillRect(buf, w, h, x + 2, y + 7, cw - 4, 2, lo);
  }
}

function drawSkyBackdrop(
  buf: Uint8Array,
  w: number,
  h: number,
  skyHeight: number,
  condition: WeatherConditionKind,
  tick: number,
): void {
  const band1 = Math.floor(skyHeight / 3);
  const band2 = Math.floor((skyHeight * 2) / 3);

  fillRect(buf, w, h, 0, 0, w, band1, 1);
  fillRect(buf, w, h, 0, band1, w, band2 - band1, 2);
  fillRect(buf, w, h, 0, band2, w, skyHeight - band2, 3);

  // Subtle dither transitions between gradient bands
  for (let x = 0; x < w; x += 2) {
    setPx(buf, w, h, x, band1, 1);
    setPx(buf, w, h, x + 1, band1 - 1, 2);
    setPx(buf, w, h, x, band2, 2);
    setPx(buf, w, h, x + 1, band2 - 1, 3);
  }

  // Celestial body & atmospheric weather elements
  if (condition === 'clear_night') {
    const stars: readonly [number, number, number][] = [
      [7, 6, 0],
      [20, 10, 1],
      [36, 7, 2],
      [57, 11, 3],
      [12, 34, 4],
      [29, 39, 5],
      [46, 36, 6],
      [58, 42, 7],
    ];
    for (const [sx, sy, ph] of stars) {
      if ((Math.floor(tick / 3) + ph) % 4 !== 0) {
        setPx(buf, w, h, sx, sy, ph % 2 === 0 ? 15 : 7);
      }
    }
    fillCircle(buf, w, h, w - 14, 17, 6, 15);
    fillCircle(buf, w, h, w - 11, 15, 5, 1);
  } else if (condition === 'sunny' || condition === 'partly_cloudy') {
    const sx = w - 14;
    const sy = 16;
    fillCircle(buf, w, h, sx, sy, 6, 8);
    fillCircle(buf, w, h, sx, sy, 4, 9);
    fillCircle(buf, w, h, sx - 1, sy - 1, 3, 8);
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + tick * 0.06;
      const rRay = 8 + ((i + Math.floor(tick / 3)) % 2 === 0 ? 1 : 0);
      setPx(buf, w, h, Math.round(sx + Math.cos(a) * rRay), Math.round(sy + Math.sin(a) * rRay), 8);
    }
  }

  // Drifting clouds (kept in mid-sky y=25..38 so bottom-edge caption stays crystal clear)
  if (condition === 'partly_cloudy' || condition === 'cloudy' || condition === 'rain' || condition === 'storm' || condition === 'fog' || condition === 'snow') {
    const c1x = (Math.floor(tick / 2) % (w + 24)) - 22;
    const c2x = ((Math.floor(tick / 3) + 34) % (w + 24)) - 22;
    drawCloud(buf, w, h, c1x, 26, 20, 6, 5);
    drawCloud(buf, w, h, c2x, 31, 15, 6, 5);
    if (condition === 'cloudy' || condition === 'storm') {
      const c3x = ((Math.floor(tick / 4) + 18) % (w + 22)) - 20;
      drawCloud(buf, w, h, c3x, 12, 18, 6, 5);
    }
  } else if (condition === 'sunny') {
    const c1x = (Math.floor(tick / 4) % (w + 20)) - 18;
    drawCloud(buf, w, h, c1x, 30, 13, 6, 5);
  }

  // Rolling coastal fog layers (mid-sky, clear of bottom caption band)
  if (condition === 'fog') {
    const shift = Math.floor(tick / 2) % 10;
    const bands: readonly [number, number][] = [
      [33, 6],
      [36, 5],
      [39, 6],
    ];
    for (const [fy, fc] of bands) {
      for (let seg = -10; seg < w + 10; seg += 18) {
        drawHLine(buf, w, h, seg + shift, seg + shift + 11, fy, fc);
      }
    }
  }

  // Falling rain streaks
  if (condition === 'rain' || condition === 'storm') {
    for (let i = 0; i < 14; i++) {
      const rx = (i * 7 + Math.floor(tick / 2)) % w;
      const ry = (i * 9 + tick * 3) % (skyHeight - 2);
      setPx(buf, w, h, rx, ry, 11);
      setPx(buf, w, h, rx + 1, ry - 1, 6);
    }
  }

  // Occasional animated lightning bolt in thunderstorm
  if (condition === 'storm' && tick % 24 >= 21) {
    drawLine(buf, w, h, 47, 22, 43, 32, 8);
    drawLine(buf, w, h, 43, 32, 47, 32, 7);
    drawLine(buf, w, h, 47, 32, 42, 45, 8);
  }

  // Gently drifting snow flakes
  if (condition === 'snow') {
    for (let i = 0; i < 14; i++) {
      const sx = (i * 11 + Math.round(Math.sin((tick + i * 3) * 0.35) * 2) + w) % w;
      const sy = (i * 7 + tick) % (skyHeight - 2);
      setPx(buf, w, h, sx, sy, i % 2 === 0 ? 7 : 6);
    }
  }
}

function fitCityLabel(name: string, maxPx: number): string {
  const clean = name.trim().toUpperCase();
  if (measureText(clean, FONT_3X5) <= maxPx) return clean;
  // Common Bay Area / long city abbreviations that look crisp on LED panels
  const abbrevs: Record<string, string> = {
    'SAN FRANCISCO': 'SF BAY',
    'REDWOOD CITY': 'REDWOOD CTY',
    'MOUNTAIN VIEW': 'MTN VIEW',
    'HALF MOON BAY': 'HALF MOON',
    'SOUTH SAN FRANCISCO': 'SOUTH SF',
  };
  if (abbrevs[clean] && measureText(abbrevs[clean], FONT_3X5) <= maxPx) {
    return abbrevs[clean];
  }
  let out = clean;
  while (out.length > 1 && measureText(out, FONT_3X5) > maxPx) {
    out = out.slice(0, -1).trimEnd();
  }
  return out;
}

function curveColorForTemp(temp: number): number {
  if (temp >= 70) return 10; // warm coral-orange
  if (temp >= 62) return 9;  // amber
  if (temp >= 56) return 8;  // warm yellow
  return 11;                 // cool sky cyan
}

export function renderWeatherFrame(
  width: number,
  height: number,
  snapshot: WeatherSnapshot | null,
  location: WeatherLocation,
  tick: number,
  errorMessage: string | null,
): LedFrame {
  const condition: WeatherConditionKind = snapshot?.condition ?? 'partly_cloudy';
  const palette = buildSkyPalette(condition);
  const buf = new Uint8Array(width * height);
  const skyHeight = Math.min(50, Math.floor(height * 0.52));

  // 1. Animated atmospheric sky (top half)
  drawSkyBackdrop(buf, width, height, skyHeight, condition, tick);

  // 2. Lower dark glass tray
  fillRect(buf, width, height, 0, skyHeight, width, height - skyHeight, 4);
  drawHLine(buf, width, height, 0, width - 1, skyHeight, 12);

  const cityLabel = fitCityLabel(snapshot?.location.name ?? location.name, width - 22);
  drawText(buf, width, height, 4, 3, cityLabel, 7, FONT_3X5, 1, 0);

  if (!snapshot) {
    // Loading or error state (still shows the live animated sky!)
    const dots = '.'.repeat((Math.floor(tick / 2) % 3) + 1);
    drawText(buf, width, height, 4, 13, '--°', 7, FONT_BIG_DIGITS, 1, 0);
    if (errorMessage) {
      drawTextCentered(buf, width, height, Math.floor(width / 2), skyHeight + 14, 'NO WEATHER', 10, FONT_3X5);
      drawTextCentered(buf, width, height, Math.floor(width / 2), skyHeight + 23, 'CHECK KEY', 13, FONT_3X5);
    } else {
      drawTextCentered(buf, width, height, Math.floor(width / 2), skyHeight + 16, `LOADING${dots}`, 13, FONT_3X5);
    }
    return { palette, pixels: buf };
  }

  // 3. Hero temperature + H/L overlaid in upper sky with full black halo outline
  drawText(buf, width, height, 4, 11, `${snapshot.temp}°`, 7, FONT_BIG_DIGITS, 1, 0);
  drawText(buf, width, height, 4, 25, `H${snapshot.high}`, 10, FONT_3X5, 1, 0);
  drawText(buf, width, height, 21, 25, `L${snapshot.low}`, 11, FONT_3X5, 1, 0);

  // 4. Discreet sky-edge condition caption with contrast adapted to sky brightness (Design 2)
  const condLabel = fitCityLabel(snapshot.conditionLabel, width - 8);
  const [sr, sg, sb] = palette[3]; // lower sky band color behind y = skyHeight - 8
  const skyLuminance = 0.299 * sr + 0.587 * sg + 0.114 * sb;
  const isLightSky = condition === 'fog' || condition === 'cloudy' || condition === 'snow' || skyLuminance >= 105;
  if (isLightSky) {
    // Dark ink text against light/misty sky with crisp bright halo
    drawText(buf, width, height, 4, skyHeight - 8, condLabel, 0, FONT_3X5, 1, 6);
  } else {
    // Crisp bright white against dark/night/deep-blue sky with true-black halo
    drawText(buf, width, height, 4, skyHeight - 8, condLabel, 7, FONT_3X5, 1, 0);
  }

  // 5. Pure spacious Day Temperature Curve Graph filling the dark lower tray
  const pts = snapshot.hourly.slice(0, 5);
  const labelTopLimit = skyHeight + 4;
  const graphTop = skyHeight + 12; // leaves 8px headroom above highest dot for 5px temp text
  const graphBottom = height - 11;
  const graphH = Math.max(8, graphBottom - graphTop);

  drawHLine(buf, width, height, 3, width - 4, graphBottom + 1, 12);

  if (pts.length > 0) {
    const temps = pts.map((p) => p.temp);
    const tmin = Math.min(...temps);
    const tmax = Math.max(...temps);
    const span = Math.max(tmax - tmin, 4);

    // Horizontal padding of 5px keeps 2-digit centered labels cleanly within [2..61]
    const coords = pts.map((hp, idx) => {
      const px =
        pts.length === 1
          ? Math.floor(width / 2)
          : 5 + Math.round((idx * (width - 11)) / (pts.length - 1));
      const norm = tmax === tmin ? 0.5 : (hp.temp - tmin) / span;
      const py = graphBottom - 1 - Math.round(norm * (graphH - 1));
      return { px, py, temp: hp.temp, label: hp.label };
    });

    // Shaded dotted area under curve + colored curve segments
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i];
      const b = coords[i + 1];
      const steps = Math.max(Math.abs(b.px - a.px), 1);
      for (let s = 0; s <= steps; s++) {
        const ix = Math.round(a.px + ((b.px - a.px) * s) / steps);
        const iy = Math.round(a.py + ((b.py - a.py) * s) / steps);
        if (ix % 2 === 0) {
          for (let fy = iy + 2; fy <= graphBottom; fy += 2) {
            setPx(buf, width, height, ix, fy, 12);
          }
        }
      }
      drawLine(buf, width, height, a.px, a.py, b.px, b.py, curveColorForTemp(a.temp));
    }

    // Glowing data nodes + crisp temperature number right above each dot
    for (const pt of coords) {
      const col = curveColorForTemp(pt.temp);
      fillRect(buf, width, height, pt.px - 1, pt.py - 1, 3, 3, col);
      setPx(buf, width, height, pt.px, pt.py, 7);

      const tText = `${pt.temp}`;
      const tw = measureText(tText, FONT_3X5);
      const tx = Math.max(1, Math.min(width - tw - 1, pt.px - Math.floor(tw / 2)));
      const ty = Math.max(labelTopLimit, pt.py - 8);
      drawText(buf, width, height, tx, ty, tText, 7, FONT_3X5, 1, 4);
    }

    // Time axis labels (start, mid, end)
    const labelY = height - 7;
    drawText(buf, width, height, 2, labelY, pts[0].label, 13, FONT_3X5);
    if (pts.length >= 3) {
      const midIdx = Math.floor((pts.length - 1) / 2);
      drawTextCentered(buf, width, height, Math.floor(width / 2), labelY, pts[midIdx].label, 13, FONT_3X5);
    }
    if (pts.length >= 2) {
      const lastLabel = pts[pts.length - 1].label;
      const lw = measureText(lastLabel, FONT_3X5);
      drawText(buf, width, height, width - lw - 2, labelY, lastLabel, 13, FONT_3X5);
    }
  }

  return { palette, pixels: buf };
}
