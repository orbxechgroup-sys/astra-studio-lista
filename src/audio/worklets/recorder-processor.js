/**
 * Sonex — Lossless 32-bit Float PCM Recorder AudioWorklet
 * Captures raw microphone frames off the main thread without any lossy codec compression.
 * Batches small 128-frame quanta into ~1024-sample transfers to reduce MessagePort overhead on mobile/tablets.
 */
class SonexRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.batchFrames = 1024;
    this.bufL = new Float32Array(this.batchFrames);
    this.bufR = new Float32Array(this.batchFrames);
    this.hasRight = false;
    this.writePos = 0;

    this.port.onmessage = (event) => {
      if (!event.data || event.data.type !== 'setRecording') return;
      const next = Boolean(event.data.value);
      if (!next && this.recording) {
        this.flush();
      }
      this.recording = next;
      if (next) {
        this.writePos = 0;
        this.hasRight = false;
      }
    };
  }

  flush() {
    if (this.writePos <= 0) return;
    const outL = this.bufL.slice(0, this.writePos);
    if (this.hasRight) {
      const outR = this.bufR.slice(0, this.writePos);
      this.port.postMessage({ type: 'chunk', left: outL, right: outR }, [outL.buffer, outR.buffer]);
    } else {
      this.port.postMessage({ type: 'chunk', left: outL }, [outL.buffer]);
    }
    this.writePos = 0;
  }

  process(inputs) {
    if (!this.recording) return true;
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : null;
    if (!ch0 || ch0.length === 0) return true;

    const frames = ch0.length;
    if (ch1) this.hasRight = true;

    for (let i = 0; i < frames; i++) {
      this.bufL[this.writePos] = ch0[i];
      if (ch1) this.bufR[this.writePos] = ch1[i];
      this.writePos++;
      if (this.writePos >= this.batchFrames) {
        this.flush();
      }
    }

    return true;
  }
}

registerProcessor('sonex-recorder-processor', SonexRecorderProcessor);
