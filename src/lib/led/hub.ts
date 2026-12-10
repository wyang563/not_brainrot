import { WebSocket, type RawData } from 'ws';
import { defaultDoorbellClient, type DoorbellClient } from './doorbell';
import type { LedProgramInput, LedProgramInstance, LedProgramSummary } from './program';
import { DEFAULT_PROGRAM_ID, getLedProgram, listLedPrograms } from './programs/registry';
import {
  BLACK_PALETTE,
  DEFAULT_DISABLED_PIXELS,
  DEFAULT_LOGICAL_HEIGHT,
  DEFAULT_LOGICAL_WIDTH,
  applyPixelMask,
  darkestPaletteIndex,
  decodeHello,
  encodeFrame,
  encodePalette,
  type DisabledPixel,
  type Palette,
} from './protocol';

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
  programs: LedProgramSummary[];
  disabledPixels: DisabledPixel[];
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

const MAX_BUFFERED_BYTES = 16 * 1024;
const POWER_OFF_CLOSE_CODE = 4000;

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
  private width = DEFAULT_LOGICAL_WIDTH;
  private height = DEFAULT_LOGICAL_HEIGHT;
  private power = false;
  private programId = DEFAULT_PROGRAM_ID;
  private instance: LedProgramInstance | null = null;
  private tick = 0;
  private frameNumber = 0;
  private timer: NodeJS.Timeout | null = null;
  private doorbellRefreshTimer: NodeJS.Timeout | null = null;
  private disabledPixels: DisabledPixel[] = DEFAULT_DISABLED_PIXELS.map((p) => ({ ...p }));
  private lastPalette: Palette | null = null;
  private lastPaletteMsg: Uint8Array | null = null;
  private lastFrameMsg: Uint8Array | null = null;

  private readonly doorbell: DoorbellClient;
  private readonly doorbellRefreshMs: number;
  private readonly doorbellTtlMs: number;

  constructor(opts: LedHubOptions = {}) {
    this.doorbell = opts.doorbell ?? defaultDoorbellClient;
    this.doorbellRefreshMs = opts.doorbellRefreshMs ?? 25_000;
    this.doorbellTtlMs = opts.doorbellTtlMs ?? 45_000;
    this.prepareBlankSnapshot();
  }

  getStatus(authRequired: boolean): LedStatus {
    return {
      authRequired,
      power: this.power,
      connected: this.device !== null && this.device.ws.readyState === WebSocket.OPEN,
      width: this.width,
      height: this.height,
      connectedAt: this.device?.connectedAt ?? null,
      programId: this.programId,
      fps: this.power ? (this.instance?.fps ?? 0) : 0,
      frameNumber: this.frameNumber,
      viewerCount: this.viewers.size,
      programs: listLedPrograms(),
      disabledPixels: this.disabledPixels.map((p) => ({ ...p })),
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
      this.device = { ws, width: dims.width, height: dims.height, connectedAt: Date.now(), remoteIp };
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

    const onViewerGone = () => {
      if (!this.viewers.delete(ws)) return;
      this.updateLoop();
    };
    ws.on('close', onViewerGone);
    ws.on('error', onViewerGone);
  }

  async shutdown(): Promise<void> {
    this.power = false;
    this.stopTimer();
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
  }

  private startActiveProgram(): void {
    const def = getLedProgram(this.programId) ?? getLedProgram(DEFAULT_PROGRAM_ID);
    if (!def) return;
    this.stopTimer();
    this.instance?.dispose?.();
    this.programId = def.id;
    this.instance = def.create(this.width, this.height);
    this.tick = 0;
    this.lastPalette = null;
    this.pushTick(true, true);
    this.updateLoop();
  }

  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private hasClients(): boolean {
    const deviceOpen = this.device !== null && this.device.ws.readyState === WebSocket.OPEN;
    return deviceOpen || this.viewers.size > 0;
  }

  private updateLoop(): void {
    this.stopTimer();
    if (!this.power) return;
    const fps = this.instance?.fps ?? 0;
    if (fps <= 0 || !this.hasClients()) return;
    const intervalMs = Math.max(16, Math.round(1000 / fps));
    this.timer = setInterval(() => this.pushTick(false, true), intervalMs);
  }

  private pushTick(forcePalette: boolean, sendToClients = true): void {
    if (!this.power || !this.instance) return;
    const frame = this.instance.render(this.tick++);
    const offIndex = darkestPaletteIndex(frame.palette);
    const maskedPixels = applyPixelMask(frame.pixels, this.width, this.height, this.disabledPixels, offIndex);
    const paletteChanged = forcePalette || !palettesEqual(this.lastPalette, frame.palette);

    if (paletteChanged) {
      this.lastPalette = frame.palette;
      this.lastPaletteMsg = encodePalette(frame.palette);
    }
    this.lastFrameMsg = encodeFrame(this.frameNumber++, this.width, this.height, maskedPixels);

    if (!sendToClients) return;
    if (paletteChanged && this.lastPaletteMsg) {
      this.broadcastBinary(this.lastPaletteMsg, true);
    }
    this.broadcastBinary(this.lastFrameMsg, false);
  }

  private sendCurrentSnapshotTo(ws: WebSocket): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (this.lastPaletteMsg) ws.send(this.lastPaletteMsg);
    if (this.lastFrameMsg) ws.send(this.lastFrameMsg);
  }

  private broadcastBinary(payload: Uint8Array, critical: boolean): void {
    if (this.device && this.device.ws.readyState === WebSocket.OPEN) {
      if (critical || this.device.ws.bufferedAmount < MAX_BUFFERED_BYTES) {
        this.device.ws.send(payload);
      }
    }
    for (const viewer of this.viewers) {
      if (viewer.readyState === WebSocket.OPEN && (critical || viewer.bufferedAmount < MAX_BUFFERED_BYTES)) {
        viewer.send(payload);
      }
    }
  }
}

export const ledHub = new LedHub();
