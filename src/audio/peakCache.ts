/**
 * Sonex — Cached Waveform Peak Mipmap
 * Pre-computes peak envelopes at 256-sample resolution once per AudioBuffer
 * using a WeakMap so buffers are automatically garbage-collected when deleted.
 * Drawing any clip waveform at any zoom level becomes O(pixels) instead of O(samples).
 */

const BLOCK_SIZE = 256;

interface PeakMipmap {
  blockSize: number;
  sampleRate: number;
  peaks: Float32Array;
}

const cache = new WeakMap<AudioBuffer, PeakMipmap>();

export function getBufferPeaks(buffer: AudioBuffer): PeakMipmap {
  const existing = cache.get(buffer);
  if (existing) return existing;

  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const len = ch0.length;
  const numBlocks = Math.max(1, Math.ceil(len / BLOCK_SIZE));
  const peaks = new Float32Array(numBlocks);

  for (let b = 0; b < numBlocks; b++) {
    const start = b * BLOCK_SIZE;
    const end = Math.min(len, start + BLOCK_SIZE);
    let maxAbs = 0;
    // Stride-2 inside each 256-sample block gives great visual fidelity at 2x speed
    for (let i = start; i < end; i += 2) {
      const v = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
      const a = v < 0 ? -v : v;
      if (a > maxAbs) maxAbs = a;
    }
    peaks[b] = maxAbs;
  }

  const mipmap: PeakMipmap = {
    blockSize: BLOCK_SIZE,
    sampleRate: buffer.sampleRate,
    peaks,
  };
  cache.set(buffer, mipmap);
  return mipmap;
}
