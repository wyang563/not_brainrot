import { WebSocket, type RawData } from 'ws';
import { defaultDoorbellClient, type DoorbellClient } from './doorbell';
import { getNesRuntimeState, type NesRuntimeState } from './nes';
import type { LedProgramInput, LedProgramInstance, LedProgramSummary } from './program';
import { DEFAULT_PROGRAM_ID, getLedProgram, listLedPrograms } from './programs/registry';
import { getSpotifyRuntimeStatus, type SpotifyRuntimeStatus } from './programs/spotify';
import {
  AUDIO_SUBSCRIBE_MSG_TYPE,
  BLACK_PALETTE,
  CONTROLLER_INPUT_MSG_TYPE,
  DEFAULT_DISABLED_PIXELS,
  DEFAULT_LOGICAL_HEIGHT,
  DEFAULT_LOGICAL_WIDTH,
  FRAME_HEADER_BYTES,
  VIDEO_SUBSCRIBE_MSG_TYPE,
  darkestPaletteIndex,
  decodeAudioSubscribe,
  decodeControllerInput,
  decodeHello,
  decodeVideoSubscribe,
  encodeAudioPcm,
  encodeFrame,
  encodePalette,
  framePayloadBytes,
  resolveDisabledPixels,
  type DisabledPixel,
  type Palette,
} from './protocol';

export interface LedTelemetry {
  deviceFramesSent: number;
  deviceFramesDropped: number;
  framesSkippedIdentical: number;
}

export interface LedStatus {
  authRequired: boolean;
  power: boolean;
  connected: boolean;
  width: number;
  height: number;
  connectedAt: number | null;
  programId: string;
  fps: number;
  frameNumber: number;
  viewerCount: number;
  audioSubscriberCount: number;
  programs: LedProgramSummary[];
  disabledPixels: DisabledPixel[];
  nes: NesRuntimeState | null;
  spotify: SpotifyRuntimeStatus;
  telemetry: LedTelemetry;
}

export interface LedHubOptions {
  doorbell?: DoorbellClient;
  doorbellRefreshMs?: number;
  doorbellTtlMs?: number;
}

interface DeviceConn {
  ws: WebSocket;
  width: number;
  height: number;
  connectedAt: number;
  remoteIp: string;
}

// Keep Node-side WS send queue tiny (~2 frames max) so stale frames never pile up ahead of the ESP32.
const MAX_BUFFERED_BYTES = 6 * 1024;
// Hard global ceiling for LED wire broadcasts so Fly Proxy -> ESP32 Wi-Fi/TLS never backs up.
export const MAX_BROADCAST_FPS = 30;
const BROADCAST_PERIOD_MS = 1000 / MAX_BROADCAST_FPS;
// Allow ±4 ms OS setTimeout jitter so native 30 FPS programs & 60 Hz NES never drop on-time frames,
// while still preventing back-to-back 60 Hz (16.7 ms) frames and capping sustained rate at 30.0 FPS.
const BROADCAST_JITTER_SLACK_MS = 4;
// Lightweight RFC 6455 WebSocket ping for browser viewers (ESP32 runs its own 20 s client-side ping).
const WS_PING_INTERVAL_MS = 20_000;
const DROP_WARN_INTERVAL_MS = 5_000;
const FRAME_POOL_SIZE = 16;
const MAX_LOOP_FPS = 120;
const POWER_OFF_CLOSE_CODE = 4000;

function pixelsEqual(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return new Uint8Array(data);
}

function palettesEqual(a: Palette | null, b: Palette): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1] || a[i][2] !== b[i][2]) return false;
  }
  return true;
}

export class LedHub {
  private device: DeviceConn | null = null;
  private viewers = new Set<WebSocket>();
  private audioSubscribers = new Set<WebSocket>();
  private videoPausedViewers = new Set<WebSocket>();
  private viewerControllerMasks = new Map<WebSocket, { 1: number; 2: number }>();
  private width = DEFAULT_LOGICAL_WIDTH;
  private height = DEFAULT_LOGICAL_HEIGHT;
  private power = false;
  private programId = DEFAULT_PROGRAM_ID;
  private instance: LedProgramInstance | null = null;
  private tick = 0;
  private frameNumber = 0;
  private timer: NodeJS.Timeout | null = null;
  private nextTickAtMs = 0;
  private pingTimer: NodeJS.Timeout | null = null;
  private doorbellRefreshTimer: NodeJS.Timeout | null = null;
  private disabledPixels: DisabledPixel[] = DEFAULT_DISABLED_PIXELS.map((p) => ({ ...p }));
  private resolvedDisabledCoords: Array<[number, number]> = [];
  private maskScratch: Uint8Array | null = null;
  private framePool: Uint8Array[] = [];
  private framePoolIdx = 0;
  private lastPalette: Palette | null = null;
  private lastPaletteMsg: Uint8Array | null = null;
  private lastFrameMsg: Uint8Array | null = null;
  private lastSentPixels: Uint8Array | null = null;
  private lastSentPixelsValid = false;
  private nextBroadcastSlotMs = 0;
  private deviceFramesSent = 0;
  private deviceFramesDropped = 0;
  private framesSkippedIdentical = 0;
  private lastDropWarnAtMs = 0;

  private readonly doorbell: DoorbellClient;
  private readonly doorbellRefreshMs: number;
  private readonly doorbellTtlMs: number;

  constructor(opts: LedHubOptions = {}) {
    this.doorbell = opts.doorbell ?? defaultDoorbellClient;
    this.doorbellRefreshMs = opts.doorbellRefreshMs ?? 25_000;
    this.doorbellTtlMs = opts.doorbellTtlMs ?? 45_000;
    this.rebuildBuffersForDimensions();
    this.prepareBlankSnapshot();
  }

  getStatus(authRequired: boolean): LedStatus {
    const nes = this.power ? getNesRuntimeState() : null;
    const reportedFps = this.power
      ? Math.min(
          MAX_BROADCAST_FPS,
          nes
            ? nes.paused
              ? 0
              : nes.fpsMode
            : (this.instance?.fps ?? 0),
        )
      : 0;
    return {
      authRequired,
      power: this.power,
      connected: this.device !== null && this.device.ws.readyState === WebSocket.OPEN,
      width: this.width,
      height: this.height,
      connectedAt: this.device?.connectedAt ?? null,
      programId: this.programId,
      fps: reportedFps,
      frameNumber: this.frameNumber,
      viewerCount: this.viewers.size,
      audioSubscriberCount: this.audioSubscribers.size,
      programs: listLedPrograms(),
      disabledPixels: this.disabledPixels.map((p) => ({ ...p })),
      nes,
      spotify: getSpotifyRuntimeStatus(),
      telemetry: {
        deviceFramesSent: this.deviceFramesSent,
        deviceFramesDropped: this.deviceFramesDropped,
        framesSkippedIdentical: this.framesSkippedIdentical,
      },
    };
  }

  async setPower(on: boolean): Promise<void> {
    if (on === this.power) return;
    this.power = on;

    if (on) {
      console.log(`[led] Board power ON (program=${this.programId})`);
      if (this.doorbell.enabled()) {
        await this.doorbell.ring(this.doorbellTtlMs);
        this.startDoorbellRefresh();
      }
      this.startActiveProgram();
      return;
    }

    console.log('[led] Board power OFF — clearing doorbell, blanking and disconnecting ESP32');
    this.stopTimer();
    this.stopPingTimer();
    this.stopDoorbellRefresh();
    this.instance?.dispose?.();
    this.instance = null;

    if (this.doorbell.enabled()) {
      await this.doorbell.clear();
    }

    this.prepareBlankSnapshot();
    if (this.lastPaletteMsg) this.broadcastBinary(this.lastPaletteMsg, true);
    if (this.lastFrameMsg) this.broadcastBinary(this.lastFrameMsg, true);

    const conn = this.device;
    if (conn && conn.ws.readyState === WebSocket.OPEN) {
      await new Promise((r) => setTimeout(r, 150));
      if (!this.power && conn.ws.readyState === WebSocket.OPEN) {
        try {
          conn.ws.close(POWER_OFF_CLOSE_CODE, 'power-off');
        } catch {
          // ignore
        }
      }
    }
  }

  selectProgram(programId: string): boolean {
    if (!getLedProgram(programId)) return false;
    this.programId = programId;
    if (this.power) {
      this.startActiveProgram();
    }
    return true;
  }

  sendInput(input: LedProgramInput): boolean {
    if (!this.power || !this.instance?.onInput) return false;
    this.instance.onInput(input);
    if (this.instance.fps === 0) {
      this.pushTick(false);
    }
    return true;
  }

  setDisabledPixels(list: DisabledPixel[]): void {
    this.disabledPixels = list.map((p) => ({ ...p }));
    this.resolvedDisabledCoords = resolveDisabledPixels(this.disabledPixels, this.width, this.height);
    if (this.power) {
      this.pushTick(true);
    }
  }

  attachDevice(ws: WebSocket, remoteIp: string): void {
    const helloTimer = setTimeout(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1008, 'hello timeout');
      }
    }, 5_000);

    ws.once('message', (raw, isBinary) => {
      clearTimeout(helloTimer);
      if (!isBinary) {
        ws.close(1003, 'expected binary hello');
        return;
      }
      let dims: { width: number; height: number };
      try {
        dims = decodeHello(rawDataToUint8Array(raw));
      } catch {
        ws.close(1002, 'invalid hello');
        return;
      }

      // If board power is OFF, blank it and disconnect immediately so Fly can sleep.
      if (!this.power) {
        console.log(`[led] ESP32 connected while power=OFF (${remoteIp}); blanking and closing (4000)`);
        const blankPal = encodePalette(BLACK_PALETTE);
        const blankFrame = encodeFrame(
          this.frameNumber++,
          dims.width,
          dims.height,
          new Uint8Array(dims.width * dims.height),
        );
        try {
          ws.send(blankPal);
          ws.send(blankFrame);
        } catch {
          // ignore
        }
        setTimeout(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.close(POWER_OFF_CLOSE_CODE, 'power-off');
            } catch {
              // ignore
            }
          }
        }, 150);
        return;
      }

      if (this.device && this.device.ws !== ws) {
        try {
          this.device.ws.close(1000, 'replaced by newer device connection');
        } catch {
          // ignore
        }
      }

      const dimsChanged = dims.width !== this.width || dims.height !== this.height;
      this.width = dims.width;
      this.height = dims.height;
      if (dimsChanged) {
        this.rebuildBuffersForDimensions();
      }
      this.device = { ws, width: dims.width, height: dims.height, connectedAt: Date.now(), remoteIp };
      this.deviceFramesSent = 0;
      this.deviceFramesDropped = 0;
      this.framesSkippedIdentical = 0;
      this.lastDropWarnAtMs = 0;
      console.log(`[led] ESP32 connected from ${remoteIp} (${dims.width}x${dims.height})`);

      ws.on('close', () => {
        if (this.device?.ws === ws) {
          console.log(`[led] ESP32 disconnected (${remoteIp})`);
          this.device = null;
          this.updateLoop();
        }
      });
      ws.on('error', () => {
        if (this.device?.ws === ws) {
          this.device = null;
          this.updateLoop();
        }
      });

      if (dimsChanged || !this.instance) {
        this.startActiveProgram();
      } else {
        this.sendCurrentSnapshotTo(ws);
        this.updateLoop();
      }
    });

    ws.once('close', () => clearTimeout(helloTimer));
    ws.once('error', () => clearTimeout(helloTimer));
  }

  attachViewer(ws: WebSocket): void {
    this.viewers.add(ws);
    this.sendCurrentSnapshotTo(ws);
    this.updateLoop();

    ws.on('message', (raw, isBinary) => {
      if (!isBinary) return;
      const bytes = rawDataToUint8Array(raw);
      if (bytes.byteLength === 0) return;

      if (bytes[0] === CONTROLLER_INPUT_MSG_TYPE) {
        try {
          const { player, mask } = decodeControllerInput(bytes);
          let entry = this.viewerControllerMasks.get(ws);
          if (!entry) {
            entry = { 1: 0, 2: 0 };
            this.viewerControllerMasks.set(ws, entry);
          }
          if (entry[player] !== mask) {
            entry[player] = mask;
            this.flushCombinedControllerMask(player);
          }
        } catch {
          // ignore malformed controller packet
        }
        return;
      }

      if (bytes[0] === AUDIO_SUBSCRIBE_MSG_TYPE) {
        try {
          const { enabled } = decodeAudioSubscribe(bytes);
          if (enabled) this.audioSubscribers.add(ws);
          else this.audioSubscribers.delete(ws);
          this.syncInstanceAudio();
        } catch {
          // ignore malformed audio subscribe packet
        }
        return;
      }

      if (bytes[0] === VIDEO_SUBSCRIBE_MSG_TYPE) {
        try {
          const { enabled } = decodeVideoSubscribe(bytes);
          if (enabled) {
            const wasPaused = this.videoPausedViewers.delete(ws);
            if (wasPaused) this.sendCurrentSnapshotTo(ws);
          } else {
            this.videoPausedViewers.add(ws);
          }
        } catch {
          // ignore malformed video subscribe packet
        }
      }
    });

    const onViewerGone = () => {
      const hadMask = this.viewerControllerMasks.delete(ws);
      const hadAudio = this.audioSubscribers.delete(ws);
      this.videoPausedViewers.delete(ws);
      if (!this.viewers.delete(ws)) return;
      if (hadMask) {
        this.flushCombinedControllerMask(1);
        this.flushCombinedControllerMask(2);
      }
      if (hadAudio) {
        this.syncInstanceAudio();
      }
      this.updateLoop();
    };
    ws.on('close', onViewerGone);
    ws.on('error', onViewerGone);
  }

  async shutdown(): Promise<void> {
    this.power = false;
    this.stopTimer();
    this.stopPingTimer();
    this.stopDoorbellRefresh();
    if (this.doorbell.enabled()) {
      await this.doorbell.clear();
    }

    const blankPal = encodePalette(BLACK_PALETTE);
    const blankFrame = encodeFrame(this.frameNumber++, this.width, this.height, new Uint8Array(this.width * this.height));

    if (this.device && this.device.ws.readyState === WebSocket.OPEN) {
      try {
        this.device.ws.send(blankPal);
        this.device.ws.send(blankFrame);
        await new Promise((r) => setTimeout(r, 150));
        this.device.ws.close(1001, 'server shutting down');
      } catch {
        // ignore shutdown errors
      }
    }
    for (const v of this.viewers) {
      try {
        v.close(1001, 'server shutting down');
      } catch {
        // ignore
      }
    }
    this.device = null;
    this.viewers.clear();
    this.audioSubscribers.clear();
    this.videoPausedViewers.clear();
    this.viewerControllerMasks.clear();
    this.lastSentPixelsValid = false;
    this.nextBroadcastSlotMs = 0;
    this.deviceFramesSent = 0;
    this.deviceFramesDropped = 0;
    this.framesSkippedIdentical = 0;
    this.lastDropWarnAtMs = 0;
    this.instance?.dispose?.();
    this.instance = null;
  }

  private startDoorbellRefresh(): void {
    this.stopDoorbellRefresh();
    this.doorbellRefreshTimer = setInterval(() => {
      if (this.power && this.doorbell.enabled()) {
        void this.doorbell.ring(this.doorbellTtlMs);
      }
    }, this.doorbellRefreshMs);
    this.doorbellRefreshTimer.unref?.();
  }

  private stopDoorbellRefresh(): void {
    if (this.doorbellRefreshTimer) {
      clearInterval(this.doorbellRefreshTimer);
      this.doorbellRefreshTimer = null;
    }
  }

  private prepareBlankSnapshot(): void {
    this.lastPalette = BLACK_PALETTE;
    this.lastPaletteMsg = encodePalette(BLACK_PALETTE);
    this.lastFrameMsg = encodeFrame(
      this.frameNumber++,
      this.width,
      this.height,
      new Uint8Array(this.width * this.height),
    );
    this.lastSentPixelsValid = false;
    this.nextBroadcastSlotMs = 0;
  }

  private startActiveProgram(): void {
    const def = getLedProgram(this.programId) ?? getLedProgram(DEFAULT_PROGRAM_ID);
    if (!def) return;
    this.stopTimer();
    this.instance?.dispose?.();
    this.programId = def.id;
    this.instance = def.create(this.width, this.height);
    this.syncInstanceAudio();
    this.tick = 0;
    this.lastPalette = null;
    this.lastSentPixelsValid = false;
    this.nextBroadcastSlotMs = 0;
    this.pushTick(true, true);
    this.updateLoop();
  }

  private syncInstanceAudio(): void {
    this.instance?.setAudioEnabled?.(this.audioSubscribers.size > 0);
  }

  private flushCombinedControllerMask(player: 1 | 2): void {
    let combined = 0;
    for (const masks of this.viewerControllerMasks.values()) {
      combined |= masks[player];
    }
    this.sendInput({
      type: 'action',
      code: `mask:${player}:${combined}`,
      pressed: combined !== 0,
    });
  }

  private rebuildBuffersForDimensions(): void {
    const pixelCount = this.width * this.height;
    const msgBytes = FRAME_HEADER_BYTES + framePayloadBytes(this.width, this.height);
    this.maskScratch = new Uint8Array(pixelCount);
    this.lastSentPixels = new Uint8Array(pixelCount);
    this.lastSentPixelsValid = false;
    this.framePool = Array.from({ length: FRAME_POOL_SIZE }, () => new Uint8Array(msgBytes));
    this.framePoolIdx = 0;
    this.resolvedDisabledCoords = resolveDisabledPixels(this.disabledPixels, this.width, this.height);
  }

  private nextFrameBuffer(): Uint8Array {
    const expectedLen = FRAME_HEADER_BYTES + framePayloadBytes(this.width, this.height);
    if (this.framePool.length !== FRAME_POOL_SIZE || this.framePool[0].byteLength !== expectedLen) {
      this.rebuildBuffersForDimensions();
    }
    const buf = this.framePool[this.framePoolIdx];
    this.framePoolIdx = (this.framePoolIdx + 1) % this.framePool.length;
    return buf;
  }

  private stopTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextTickAtMs = 0;
  }

  private startPingTimer(): void {
    if (this.pingTimer) return;
    this.pingTimer = setInterval(() => {
      if (!this.power || !this.hasClients()) {
        this.stopPingTimer();
        return;
      }
      // Ping browser viewers only; ESP32 already runs its own 20 s client-side ping/pong loop
      // so avoiding unsolicited server->ESP32 pings avoids synchronous PONG writes on Core 0.
      for (const viewer of this.viewers) {
        if (viewer.readyState === WebSocket.OPEN) {
          try {
            viewer.ping();
          } catch {
            // ignore
          }
        }
      }
    }, WS_PING_INTERVAL_MS);
    this.pingTimer.unref?.();
  }

  private stopPingTimer(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private hasClients(): boolean {
    const deviceOpen = this.device !== null && this.device.ws.readyState === WebSocket.OPEN;
    return deviceOpen || this.viewers.size > 0;
  }

  private updateLoop(): void {
    this.stopTimer();
    if (!this.power || !this.hasClients()) {
      this.stopPingTimer();
      return;
    }
    this.startPingTimer();
    const rawFps = this.instance?.fps ?? 0;
    if (rawFps <= 0) return;
    const periodMs = 1000 / Math.min(MAX_LOOP_FPS, rawFps);
    this.nextTickAtMs = performance.now() + periodMs;
    this.scheduleNextTick(periodMs);
  }

  private scheduleNextTick(periodMs: number): void {
    const delayMs = Math.max(1, Math.round(this.nextTickAtMs - performance.now()));
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.power || !this.hasClients() || !this.instance) return;
      this.pushTick(false, true);
      const now = performance.now();
      this.nextTickAtMs += periodMs;
      // Snap forward instead of bursting stale frames if the event loop stalled.
      if (this.nextTickAtMs < now - periodMs * 2) {
        this.nextTickAtMs = now + periodMs;
      }
      this.scheduleNextTick(periodMs);
    }, delayMs);
    this.timer.unref?.();
  }

  private pushTick(forcePalette: boolean, sendToClients = true): void {
    if (!this.power || !this.instance) return;
    const frame = this.instance.render(this.tick++);

    // Stream on-demand mono PCM audio strictly to subscribed browser viewers (never to ESP32).
    if (sendToClients && this.audioSubscribers.size > 0 && this.instance.drainAudio) {
      const audio = this.instance.drainAudio();
      if (audio && audio.samples.length > 0) {
        const audioMsg = encodeAudioPcm(audio.sampleRate, audio.samples);
        this.broadcastAudio(audioMsg);
      }
    }

    if (!forcePalette && frame.skipBroadcast) {
      return;
    }

    const offIndex = darkestPaletteIndex(frame.palette);
    let maskedPixels = frame.pixels;
    if (this.resolvedDisabledCoords.length > 0) {
      if (!this.maskScratch || this.maskScratch.length !== frame.pixels.length) {
        this.maskScratch = new Uint8Array(frame.pixels.length);
      }
      this.maskScratch.set(frame.pixels);
      const masked = offIndex & 0x0f;
      for (const [x, y] of this.resolvedDisabledCoords) {
        this.maskScratch[y * this.width + x] = masked;
      }
      maskedPixels = this.maskScratch;
    }
    const paletteChanged = forcePalette || !palettesEqual(this.lastPalette, frame.palette);
    const pixelsChanged =
      forcePalette || !this.lastSentPixelsValid || !pixelsEqual(this.lastSentPixels, maskedPixels);

    // Dirty-frame skip: when neither palette nor pixels changed, skip sending redundant 3 KB frames so
    // the Fly proxy & ESP32 TCP receive queue stays empty (RFC 6455 ws.ping() handles idle keepalive).
    if (!paletteChanged && !pixelsChanged) {
      if (sendToClients) this.framesSkippedIdentical++;
      return;
    }

    // Hard 30 FPS max wire broadcast pacer (unless forcePalette, e.g. initial snapshot / program switch).
    // Uses a paced slot clock (rather than a strict `now - last < 32.3 ms` gap) so ±4 ms OS timer jitter
    // never drops native 30 FPS frames, while sustained rate stays strictly <= 30.0 FPS with no 16.7 ms bursts.
    const now = performance.now();
    if (
      !forcePalette &&
      sendToClients &&
      this.nextBroadcastSlotMs > 0 &&
      now < this.nextBroadcastSlotMs - BROADCAST_JITTER_SLACK_MS
    ) {
      return;
    }

    if (!this.lastSentPixels || this.lastSentPixels.length !== maskedPixels.length) {
      this.lastSentPixels = new Uint8Array(maskedPixels.length);
    }
    this.lastSentPixels.set(maskedPixels);
    this.lastSentPixelsValid = true;

    if (paletteChanged) {
      this.lastPalette = frame.palette;
      this.lastPaletteMsg = encodePalette(frame.palette);
    }
    this.lastFrameMsg = encodeFrame(
      this.frameNumber++,
      this.width,
      this.height,
      maskedPixels,
      this.nextFrameBuffer(),
    );

    if (!sendToClients) return;
    if (this.nextBroadcastSlotMs === 0 || now > this.nextBroadcastSlotMs + BROADCAST_PERIOD_MS) {
      // Idle snap: never accumulate burst credits across idle gaps.
      this.nextBroadcastSlotMs = now + BROADCAST_PERIOD_MS;
    } else {
      this.nextBroadcastSlotMs += BROADCAST_PERIOD_MS;
    }
    if (paletteChanged && this.lastPaletteMsg) {
      this.broadcastBinary(this.lastPaletteMsg, true, false);
    }
    this.broadcastBinary(this.lastFrameMsg, false, true);
  }

  private sendCurrentSnapshotTo(ws: WebSocket): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (this.lastPaletteMsg) ws.send(this.lastPaletteMsg);
    if (this.lastFrameMsg) ws.send(this.lastFrameMsg);
  }

  private broadcastBinary(payload: Uint8Array, critical: boolean, isVideoFrame = false): void {
    if (this.device && this.device.ws.readyState === WebSocket.OPEN) {
      if (critical || this.device.ws.bufferedAmount < MAX_BUFFERED_BYTES) {
        this.device.ws.send(payload);
        if (isVideoFrame) this.deviceFramesSent++;
      } else if (isVideoFrame) {
        this.deviceFramesDropped++;
        const now = performance.now();
        if (now - this.lastDropWarnAtMs >= DROP_WARN_INTERVAL_MS) {
          this.lastDropWarnAtMs = now;
          console.warn(
            `[led] ESP32 backpressure drop (buffered=${this.device.ws.bufferedAmount} B, dropped=${this.deviceFramesDropped}, sent=${this.deviceFramesSent}, program=${this.programId})`,
          );
        }
      }
    }
    for (const viewer of this.viewers) {
      if (isVideoFrame && this.videoPausedViewers.has(viewer)) continue;
      if (viewer.readyState === WebSocket.OPEN && (critical || viewer.bufferedAmount < MAX_BUFFERED_BYTES)) {
        viewer.send(payload);
      }
    }
  }

  private broadcastAudio(payload: Uint8Array): void {
    for (const viewer of this.audioSubscribers) {
      if (viewer.readyState === WebSocket.OPEN && viewer.bufferedAmount < MAX_BUFFERED_BYTES) {
        viewer.send(payload);
      }
    }
  }
}

export const ledHub = new LedHub();
