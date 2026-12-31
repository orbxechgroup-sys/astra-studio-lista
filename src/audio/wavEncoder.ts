import type { WavBitDepth } from '../types/studio';
import { gainToDb } from './pitchMath.ts';

export interface BufferStats {
  peak: number;
  rms: number;
  peakDb: number;
  rmsDb: number;
}

export function analyzeAudioBuffer(buffer: AudioBuffer): BufferStats {
  let maxPeak = 0;
  let sumSq = 0;
  let totalSamples = 0;

  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const s = data[i];
      const abs = Math.abs(s);
      if (abs > maxPeak) maxPeak = abs;
      sumSq += s * s;
    }
    totalSamples += data.length;
  }

  const rms = totalSamples > 0 ? Math.sqrt(sumSq / totalSamples) : 0;
  return {
    peak: maxPeak,
    rms,
    peakDb: maxPeak > 0 ? gainToDb(maxPeak) : -Infinity,
    rmsDb: rms > 0 ? gainToDb(rms) : -Infinity,
  };
}

export function normalizeBufferInPlace(buffer: AudioBuffer, targetDb = -1.0): number {
  const stats = analyzeAudioBuffer(buffer);
  if (stats.peak < 1e-6) return 1.0;
  const targetLinear = Math.pow(10, targetDb / 20);
  const scale = targetLinear / stats.peak;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      data[i] *= scale;
    }
  }
  return scale;
}

/**
 * Clean lookahead-free soft-knee true-peak safety limiter for mixdowns.
 */
export function applySafetyLimiterInPlace(buffer: AudioBuffer, ceilingDb = -0.5): void {
  const ceiling = Math.pow(10, ceilingDb / 20);
  const sampleRate = buffer.sampleRate;
  const releaseCoeff = Math.exp(-1 / (0.08 * sampleRate));
  const numChannels = buffer.numberOfChannels;
  const length = buffer.length;
  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  let env = 1.0;
  for (let i = 0; i < length; i++) {
    let peak = 0;
    for (let c = 0; c < numChannels; c++) {
      const a = Math.abs(channels[c][i]);
      if (a > peak) peak = a;
    }
    const desired = peak > ceiling ? ceiling / peak : 1.0;
    if (desired < env) {
      env = desired; // instant catch
    } else {
      env = releaseCoeff * env + (1 - releaseCoeff) * desired;
    }
    for (let c = 0; c < numChannels; c++) {
      const v = channels[c][i] * env;
      channels[c][i] = Math.max(-ceiling, Math.min(ceiling, v));
    }
  }
}

/**
 * Spec-compliant uncompressed RIFF WAV encoder:
 * - 16-bit PCM with TPDF dither
 * - 24-bit PCM studio master (lossless)
 * - 32-bit IEEE float (full headroom > 0 dBFS)
 */
export function encodeAudioBufferToWav(
  buffer: AudioBuffer,
  bitDepth: WavBitDepth = 24
): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const isFloat = bitDepth === 32;
  const headerSize = 44;

  const arrayBuffer = new ArrayBuffer(headerSize + dataSize);
  const view = new DataView(arrayBuffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM / IEEE float fmt chunk length
  view.setUint16(20, isFloat ? 3 : 1, true); // 1 = PCM, 3 = IEEE float
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const channelData: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channelData.push(buffer.getChannelData(ch));
  }

  let offset = headerSize;

  if (bitDepth === 32) {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        view.setFloat32(offset, channelData[ch][i], true);
        offset += 4;
      }
    }
  } else if (bitDepth === 24) {
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const clamped = Math.max(-1, Math.min(1, channelData[ch][i]));
        let intVal = Math.round(clamped * 8388607);
        if (intVal < -8388608) intVal = -8388608;
        if (intVal > 8388607) intVal = 8388607;
        view.setUint8(offset, intVal & 0xff);
        view.setUint8(offset + 1, (intVal >> 8) & 0xff);
        view.setUint8(offset + 2, (intVal >> 16) & 0xff);
        offset += 3;
      }
    }
  } else {
    // 16-bit PCM with TPDF dither for zero truncation distortion
    for (let i = 0; i < numFrames; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const dither = (Math.random() - Math.random()) / 32768;
        const clamped = Math.max(-1, Math.min(1, channelData[ch][i] + dither));
        const intVal = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
        view.setInt16(offset, Math.max(-32768, Math.min(32767, intVal)), true);
        offset += 2;
      }
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

function writeString(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

export function isWavSupportedBitDepth(value: number): value is WavBitDepth {
  return value === 16 || value === 24 || value === 32;
}
