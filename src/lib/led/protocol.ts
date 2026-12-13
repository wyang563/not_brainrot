/**
 * Binary wire format codec for the Hypestar HUB75 ESP32-S3 display.
 * Byte-for-byte compatible with pixel_sway/frames.py and firmware/main/wire_format.hpp.
 *
 * Messages:
 *   0x01 (49 bytes):          palette    — 16 RGB triplets in index order 0..15 (server -> ESP32 & viewers)
 *   0x02 (5 + ceil(w*h/2)):   frame      — uint32be frameNumber + packed 4-bit color indices (server -> ESP32 & viewers)
 *   0x03 (5 bytes):           hello      — uint16be width + uint16be height (ESP32 -> server on connect)
 *   0x04 (3 + 2*N bytes):     audio      — uint16be sampleRate + Int16LE mono PCM (server -> subscribed viewers only)
 *   0x10 (3 bytes):           controller — uint8 player (1|2) + uint8 8-bit NES button mask (viewer -> server)
 *   0x11 (2 bytes):           audioSub   — uint8 enabled (0|1) (viewer -> server)
 *   0x12 (2 bytes):           videoSub   — uint8 enabled (0|1) (viewer -> server, default 1)
 */

export const PALETTE_MSG_TYPE = 0x01;
export const FRAME_MSG_TYPE = 0x02;
export const HELLO_MSG_TYPE = 0x03;
export const AUDIO_MSG_TYPE = 0x04;
export const CONTROLLER_INPUT_MSG_TYPE = 0x10;
export const AUDIO_SUBSCRIBE_MSG_TYPE = 0x11;
export const VIDEO_SUBSCRIBE_MSG_TYPE = 0x12;

export const PALETTE_SIZE = 16;
export const PALETTE_MSG_BYTES = 1 + PALETTE_SIZE * 3; // 49 bytes
export const FRAME_HEADER_BYTES = 5;
export const HELLO_MSG_BYTES = 5;
export const AUDIO_HEADER_BYTES = 3;
export const CONTROLLER_INPUT_MSG_BYTES = 3;
export const AUDIO_SUBSCRIBE_MSG_BYTES = 2;
export const VIDEO_SUBSCRIBE_MSG_BYTES = 2;

export const DEFAULT_PANEL_WIDTH = 64;
export const DEFAULT_PANEL_HEIGHT = 32;
export const DEFAULT_PANEL_COUNT = 3;
export const DEFAULT_LOGICAL_WIDTH = DEFAULT_PANEL_WIDTH;
export const DEFAULT_LOGICAL_HEIGHT = DEFAULT_PANEL_HEIGHT * DEFAULT_PANEL_COUNT; // 96

export type Rgb = readonly [number, number, number];
export type Palette = readonly Rgb[];

export interface DisabledPixel {
  board?: number;
  x: number;
  y: number;
  note?: string;
}

/** Known broken LEDs forced off (matches pixel_sway/disabled_pixels.json). */
export const DEFAULT_DISABLED_PIXELS: readonly DisabledPixel[] = [
  {
    board: 2,
    x: 63,
    y: 16,
    note: 'Board 2 rightmost column, 17th row from top (logical y=48)',
  },
];

export const BLACK_PALETTE: Palette = Array.from({ length: PALETTE_SIZE }, () => [0, 0, 0] as const);

export const C64_PALETTE: Palette = [
  [0x00, 0x00, 0x00], // 0: Black
  [0xff, 0xff, 0xff], // 1: White
  [0x81, 0x33, 0x38], // 2: Red
  [0x75, 0xce, 0xc8], // 3: Cyan
  [0x8e, 0x3c, 0x97], // 4: Purple
  [0x56, 0xac, 0x4d], // 5: Green
  [0x2e, 0x2c, 0x9b], // 6: Blue
  [0xed, 0xf1, 0x71], // 7: Yellow
  [0x8e, 0x50, 0x29], // 8: Orange
  [0x55, 0x38, 0x00], // 9: Brown
  [0xc4, 0x6c, 0x71], // 10: Light Red
  [0x4a, 0x4a, 0x4a], // 11: Dark Grey
  [0x7b, 0x7b, 0x7b], // 12: Medium Grey
  [0xa9, 0xff, 0x9f], // 13: Light Green
  [0x70, 0x6d, 0xeb], // 14: Light Blue
  [0xb2, 0xb2, 0xb2], // 15: Light Grey
];

export function framePayloadBytes(width: number, height: number): number {
  if (width <= 0 || height <= 0 || !Number.isInteger(width) || !Number.isInteger(height)) {
    throw new RangeError(`Display dimensions must be positive integers, got ${width}x${height}`);
  }
  return Math.ceil((width * height) / 2);
}

export function encodeHello(width: number, height: number): Uint8Array {
  if (width < 1 || width > 0xffff || height < 1 || height > 0xffff) {
    throw new RangeError(`Hello dimensions out of uint16 range: ${width}x${height}`);
  }
  const out = new Uint8Array(HELLO_MSG_BYTES);
  const view = new DataView(out.buffer);
  out[0] = HELLO_MSG_TYPE;
  view.setUint16(1, width, false);
  view.setUint16(3, height, false);
  return out;
}

export function decodeHello(data: Uint8Array): { width: number; height: number } {
  if (data.byteLength !== HELLO_MSG_BYTES) {
    throw new RangeError(`Hello message must be ${HELLO_MSG_BYTES} bytes, got ${data.byteLength}`);
  }
  if (data[0] !== HELLO_MSG_TYPE) {
    throw new RangeError(`Expected hello type 0x03, got 0x${data[0].toString(16)}`);
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const width = view.getUint16(1, false);
  const height = view.getUint16(3, false);
  if (width === 0 || height === 0) {
    throw new RangeError(`Hello dimensions must be positive, got ${width}x${height}`);
  }
  return { width, height };
}

export function encodePalette(palette: Palette): Uint8Array {
  if (palette.length !== PALETTE_SIZE) {
    throw new RangeError(`Palette must contain ${PALETTE_SIZE} colors, got ${palette.length}`);
  }
  const out = new Uint8Array(PALETTE_MSG_BYTES);
  out[0] = PALETTE_MSG_TYPE;
  for (let i = 0; i < PALETTE_SIZE; i++) {
    const [r, g, b] = palette[i];
    if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255) {
      throw new RangeError(`Palette entry ${i} out of 0..255 range`);
    }
    out[1 + i * 3] = r;
    out[2 + i * 3] = g;
    out[3 + i * 3] = b;
  }
  return out;
}

export function decodePalette(data: Uint8Array): Rgb[] {
  if (data.byteLength !== PALETTE_MSG_BYTES) {
    throw new RangeError(`Palette message must be ${PALETTE_MSG_BYTES} bytes, got ${data.byteLength}`);
  }
  if (data[0] !== PALETTE_MSG_TYPE) {
    throw new RangeError(`Expected palette type 0x01, got 0x${data[0].toString(16)}`);
  }
  const palette: Rgb[] = [];
  for (let i = 0; i < PALETTE_SIZE; i++) {
    palette.push([data[1 + i * 3], data[2 + i * 3], data[3 + i * 3]]);
  }
  return palette;
}

export function encodeFrame(
  frameNumber: number,
  width: number,
  height: number,
  pixels: Uint8Array,
  target?: Uint8Array,
): Uint8Array {
  const pixelCount = width * height;
  if (pixels.length !== pixelCount) {
    throw new RangeError(`Expected ${pixelCount} pixels for ${width}x${height}, got ${pixels.length}`);
  }
  const payloadLen = framePayloadBytes(width, height);
  const totalLen = FRAME_HEADER_BYTES + payloadLen;
  if (target && target.byteLength !== totalLen) {
    throw new RangeError(`Target buffer must be ${totalLen} bytes, got ${target.byteLength}`);
  }
  const out = target ?? new Uint8Array(totalLen);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  out[0] = FRAME_MSG_TYPE;
  view.setUint32(1, frameNumber >>> 0, false);

  for (let i = 0; i < pixelCount; i += 2) {
    const hi = pixels[i];
    if (hi > 15) throw new RangeError(`Pixel ${i} out of 0..15 range: ${hi}`);
    const lo = i + 1 < pixelCount ? pixels[i + 1] : 0;
    if (lo > 15) throw new RangeError(`Pixel ${i + 1} out of 0..15 range: ${lo}`);
    out[FRAME_HEADER_BYTES + (i >> 1)] = (hi << 4) | lo;
  }
  return out;
}

export function decodeFrame(
  data: Uint8Array,
  width: number,
  height: number,
): { frameNumber: number; pixels: Uint8Array } {
  const expectedLen = FRAME_HEADER_BYTES + framePayloadBytes(width, height);
  if (data.byteLength !== expectedLen) {
    throw new RangeError(`Frame message for ${width}x${height} must be ${expectedLen} bytes, got ${data.byteLength}`);
  }
  if (data[0] !== FRAME_MSG_TYPE) {
    throw new RangeError(`Expected frame type 0x02, got 0x${data[0].toString(16)}`);
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const frameNumber = view.getUint32(1, false);
  const pixelCount = width * height;
  const pixels = new Uint8Array(pixelCount);
  let p = 0;
  for (let i = FRAME_HEADER_BYTES; i < data.byteLength && p < pixelCount; i++) {
    const byte = data[i];
    pixels[p++] = (byte >> 4) & 0x0f;
    if (p < pixelCount) pixels[p++] = byte & 0x0f;
  }
  return { frameNumber, pixels };
}

export function darkestPaletteIndex(palette: Palette): number {
  let best = 0;
  let bestLum = Number.POSITIVE_INFINITY;
  for (let i = 0; i < palette.length; i++) {
    const [r, g, b] = palette[i];
    const lum = r * r + g * g + b * b;
    if (lum < bestLum) {
      bestLum = lum;
      best = i;
    }
  }
  return best;
}

export function resolveDisabledPixels(
  disabled: readonly DisabledPixel[],
  width: number,
  height: number,
  panelHeight = DEFAULT_PANEL_HEIGHT,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const entry of disabled) {
    const x = Math.trunc(entry.x);
    let y = Math.trunc(entry.y);
    if (entry.board !== undefined) {
      const board = Math.trunc(entry.board);
      if (board < 1 || y < 0 || y >= panelHeight) continue;
      y = (board - 1) * panelHeight + y;
    }
    if (x >= 0 && x < width && y >= 0 && y < height) {
      out.push([x, y]);
    }
  }
  return out;
}

export function applyPixelMask(
  pixels: Uint8Array,
  width: number,
  height: number,
  disabled: readonly DisabledPixel[],
  offIndex: number,
  target?: Uint8Array,
): Uint8Array {
  const coords = resolveDisabledPixels(disabled, width, height);
  if (coords.length === 0) return pixels;
  const out = target && target.length === pixels.length ? target : new Uint8Array(pixels.length);
  out.set(pixels);
  const masked = offIndex & 0x0f;
  for (const [x, y] of coords) {
    out[y * width + x] = masked;
  }
  return out;
}

export function encodeAudioPcm(sampleRate: number, samples: Int16Array): Uint8Array {
  if (!Number.isInteger(sampleRate) || sampleRate < 1 || sampleRate > 0xffff) {
    throw new RangeError(`Audio sampleRate out of uint16 range: ${sampleRate}`);
  }
  const out = new Uint8Array(AUDIO_HEADER_BYTES + samples.length * 2);
  const view = new DataView(out.buffer);
  out[0] = AUDIO_MSG_TYPE;
  view.setUint16(1, sampleRate, false);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(AUDIO_HEADER_BYTES + i * 2, samples[i], true);
  }
  return out;
}

export function decodeAudioPcm(data: Uint8Array): { sampleRate: number; samples: Int16Array } {
  if (data.byteLength < AUDIO_HEADER_BYTES || (data.byteLength - AUDIO_HEADER_BYTES) % 2 !== 0) {
    throw new RangeError(`Invalid audio message length: ${data.byteLength}`);
  }
  if (data[0] !== AUDIO_MSG_TYPE) {
    throw new RangeError(`Expected audio type 0x04, got 0x${data[0].toString(16)}`);
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const sampleRate = view.getUint16(1, false);
  const count = (data.byteLength - AUDIO_HEADER_BYTES) / 2;
  const samples = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = view.getInt16(AUDIO_HEADER_BYTES + i * 2, true);
  }
  return { sampleRate, samples };
}

export function encodeControllerInput(player: 1 | 2, mask: number): Uint8Array {
  return new Uint8Array([CONTROLLER_INPUT_MSG_TYPE, player, mask & 0xff]);
}

export function decodeControllerInput(data: Uint8Array): { player: 1 | 2; mask: number } {
  if (data.byteLength !== CONTROLLER_INPUT_MSG_BYTES) {
    throw new RangeError(`Controller message must be ${CONTROLLER_INPUT_MSG_BYTES} bytes, got ${data.byteLength}`);
  }
  if (data[0] !== CONTROLLER_INPUT_MSG_TYPE) {
    throw new RangeError(`Expected controller type 0x10, got 0x${data[0].toString(16)}`);
  }
  const player = data[1];
  if (player !== 1 && player !== 2) {
    throw new RangeError(`Invalid controller player id: ${player}`);
  }
  return { player, mask: data[2] & 0xff };
}

export function encodeAudioSubscribe(enabled: boolean): Uint8Array {
  return new Uint8Array([AUDIO_SUBSCRIBE_MSG_TYPE, enabled ? 1 : 0]);
}

export function decodeAudioSubscribe(data: Uint8Array): { enabled: boolean } {
  if (data.byteLength !== AUDIO_SUBSCRIBE_MSG_BYTES) {
    throw new RangeError(`Audio subscribe message must be ${AUDIO_SUBSCRIBE_MSG_BYTES} bytes, got ${data.byteLength}`);
  }
  if (data[0] !== AUDIO_SUBSCRIBE_MSG_TYPE) {
    throw new RangeError(`Expected audio subscribe type 0x11, got 0x${data[0].toString(16)}`);
  }
  return { enabled: data[1] !== 0 };
}

export function encodeVideoSubscribe(enabled: boolean): Uint8Array {
  return new Uint8Array([VIDEO_SUBSCRIBE_MSG_TYPE, enabled ? 1 : 0]);
}

export function decodeVideoSubscribe(data: Uint8Array): { enabled: boolean } {
  if (data.byteLength !== VIDEO_SUBSCRIBE_MSG_BYTES) {
    throw new RangeError(`Video subscribe message must be ${VIDEO_SUBSCRIBE_MSG_BYTES} bytes, got ${data.byteLength}`);
  }
  if (data[0] !== VIDEO_SUBSCRIBE_MSG_TYPE) {
    throw new RangeError(`Expected video subscribe type 0x12, got 0x${data[0].toString(16)}`);
  }
  return { enabled: data[1] !== 0 };
}
