/**
 * Glitch-free mono PCM ring-buffer AudioWorklet for live NES audio over WebSocket.
 * Handles linear resampling (e.g. 22,050 Hz -> 44,100/48,000 Hz), ~55ms Wi-Fi jitter buffering,
 * latency drift clamping, and pop-free fade-to-zero on underrun.
 */
class NesAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = 16384;
    this.mask = this.capacity - 1;
    this.ring = new Float32Array(this.capacity);
    this.readPos = 0; // fractional read cursor in source samples
    this.writePos = 0; // integer write cursor in source samples
    this.srcRate = 22050;
    this.started = false;
    this.lastOut = 0;

    this.port.onmessage = (evt) => {
      const msg = evt.data;
      if (!msg) return;
      if (msg.type === 'clear') {
        this.readPos = 0;
        this.writePos = 0;
        this.started = false;
        this.lastOut = 0;
        return;
      }
      if (msg.type === 'pcm' && msg.samples instanceof Int16Array) {
        if (typeof msg.sampleRate === 'number' && msg.sampleRate > 0) {
          this.srcRate = msg.sampleRate;
        }
        const samples = msg.samples;
        const n = samples.length;
        for (let i = 0; i < n; i++) {
          this.ring[this.writePos & this.mask] = samples[i] / 32768;
          this.writePos++;
        }

        // Clamp latency drift if the browser tab lagged behind (~175ms max -> snap to ~55ms).
        const maxLag = Math.round(this.srcRate * 0.175);
        const targetLag = Math.round(this.srcRate * 0.055);
        const buffered = this.writePos - this.readPos;
        if (buffered > maxLag) {
          this.readPos = this.writePos - targetLag;
        }
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const ch0 = out[0];
    const frames = ch0.length;

    const prebuffer = Math.round(this.srcRate * 0.05); // ~50ms jitter buffer
    const buffered = this.writePos - this.readPos;
    if (!this.started) {
      if (buffered < prebuffer) {
        ch0.fill(0);
        for (let c = 1; c < out.length; c++) out[c].fill(0);
        return true;
      }
      this.started = true;
    }

    const step = this.srcRate / sampleRate;
    for (let i = 0; i < frames; i++) {
      if (this.readPos + 1 >= this.writePos) {
        // Underrun: decay smoothly toward silence to avoid audible clicks.
        this.started = false;
        this.lastOut *= 0.92;
        if (Math.abs(this.lastOut) < 1e-4) this.lastOut = 0;
        ch0[i] = this.lastOut;
        continue;
      }
      const idx = Math.floor(this.readPos);
      const frac = this.readPos - idx;
      const s0 = this.ring[idx & this.mask];
      const s1 = this.ring[(idx + 1) & this.mask];
      const val = s0 + (s1 - s0) * frac;
      this.lastOut = val;
      ch0[i] = val;
      this.readPos += step;
    }

    // Mirror mono output to stereo if AudioContext has 2 channels.
    for (let c = 1; c < out.length; c++) {
      out[c].set(ch0);
    }
    return true;
  }
}

registerProcessor('nes-audio-processor', NesAudioProcessor);
