/**
 * Astra Studio Lista — Lossless 32-bit Float PCM Recorder AudioWorklet
 * Captures raw microphone frames off the main thread without any lossy codec compression.
 */
class AstraRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'setRecording') {
        this.recording = Boolean(event.data.value);
      }
    };
  }

  process(inputs) {
    if (!this.recording) return true;
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const ch0 = input[0];
    const ch1 = input.length > 1 ? input[1] : null;
    if (!ch0 || ch0.length === 0) return true;

    const copyL = new Float32Array(ch0);
    const copyR = ch1 ? new Float32Array(ch1) : null;

    if (copyR) {
      this.port.postMessage({ type: 'chunk', left: copyL, right: copyR }, [
        copyL.buffer,
        copyR.buffer,
      ]);
    } else {
      this.port.postMessage({ type: 'chunk', left: copyL }, [copyL.buffer]);
    }

    return true;
  }
}

registerProcessor('astra-recorder-processor', AstraRecorderProcessor);
