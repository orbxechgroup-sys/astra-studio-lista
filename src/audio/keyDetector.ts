import type { ScaleId } from '../types/studio';
import { NOTE_NAMES } from './pitchMath.ts';

/**
 * Krumhansl-Schmuckler tonal key profiles for Major and Minor.
 */
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export interface DetectedKeyResult {
  keyRoot: number;
  scale: ScaleId;
  confidence: number;
  label: string;
}

/**
 * Fast, dependency-free musical key & scale detector using Goertzel pitch-class
 * chromagram analysis over octaves C2–B5 followed by Krumhansl-Schmuckler correlation.
 */
export function detectMusicalKey(buffer: AudioBuffer): DetectedKeyResult {
  const sr = buffer.sampleRate;
  const numFrames = buffer.length;
  const numCh = buffer.numberOfChannels;

  // Mix up to 90 seconds from the middle of the track for representative harmony
  const maxAnalyzeSamples = Math.min(numFrames, Math.floor(sr * 90));
  const startOffset = numFrames > maxAnalyzeSamples ? Math.floor((numFrames - maxAnalyzeSamples) / 2) : 0;

  // Downsample analysis step for speed (target ~11 kHz effective rate via averaging stride)
  const stride = Math.max(1, Math.floor(sr / 11025));
  const effSr = sr / stride;
  const winSize = 4096;
  const maxWindows = 24;
  const totalEffSamples = Math.floor(maxAnalyzeSamples / stride);

  const chroma = new Float64Array(12);
  const effectiveWindows = Math.max(1, Math.min(maxWindows, Math.floor(totalEffSamples / winSize)));
  const hopEff = effectiveWindows > 1 ? Math.floor((totalEffSamples - winSize) / (effectiveWindows - 1)) : 0;

  const frame = new Float32Array(winSize);
  const hann = new Float32Array(winSize);
  for (let i = 0; i < winSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winSize - 1)));
  }

  for (let w = 0; w < effectiveWindows; w++) {
    const base = startOffset + w * hopEff * stride;
    let rmsSq = 0;
    for (let i = 0; i < winSize; i++) {
      const idx = base + i * stride;
      if (idx >= numFrames) {
        frame[i] = 0;
        continue;
      }
      let s = 0;
      for (let ch = 0; ch < numCh; ch++) {
        s += buffer.getChannelData(ch)[idx];
      }
      s = (s / numCh) * hann[i];
      frame[i] = s;
      rmsSq += s * s;
    }
    if (rmsSq < 1e-4) continue;

    // Accumulate energy across octaves 2..5 (MIDI 36..83, ~65 Hz .. 987 Hz)
    for (let midi = 36; midi <= 83; midi++) {
      const freq = 440 * Math.pow(2, (midi - 69) / 12);
      if (freq >= effSr * 0.45) continue;
      const energy = goertzelPower(frame, freq, effSr);
      const pc = ((midi % 12) + 12) % 12;
      // Weight bass octaves slightly higher since root notes live down low
      const weight = midi < 55 ? 1.25 : 1.0;
      chroma[pc] += energy * weight;
    }
  }

  const maxChroma = Math.max(...chroma);
  if (maxChroma <= 1e-9) {
    return { keyRoot: 9, scale: 'minor', confidence: 0, label: 'A Minor' };
  }
  for (let i = 0; i < 12; i++) chroma[i] /= maxChroma;

  let bestScore = -Infinity;
  let secondScore = -Infinity;
  let bestRoot = 9;
  let bestScale: ScaleId = 'minor';

  for (let root = 0; root < 12; root++) {
    const maj = pearsonCorrelation(chroma, rotateProfile(MAJOR_PROFILE, root));
    if (maj > bestScore) {
      secondScore = bestScore;
      bestScore = maj;
      bestRoot = root;
      bestScale = 'major';
    } else if (maj > secondScore) {
      secondScore = maj;
    }

    const min = pearsonCorrelation(chroma, rotateProfile(MINOR_PROFILE, root));
    if (min > bestScore) {
      secondScore = bestScore;
      bestScore = min;
      bestRoot = root;
      bestScale = 'minor';
    } else if (min > secondScore) {
      secondScore = min;
    }
  }

  const margin = Math.max(0, bestScore - Math.max(0, secondScore));
  const confidence = Math.max(0.1, Math.min(1, bestScore * 0.65 + margin * 2.2));
  const scaleLabel = bestScale === 'major' ? 'Major' : 'Minor';

  return {
    keyRoot: bestRoot,
    scale: bestScale,
    confidence,
    label: `${NOTE_NAMES[bestRoot]} ${scaleLabel}`,
  };
}

function goertzelPower(frame: Float32Array, freq: number, sampleRate: number): number {
  const omega = (2 * Math.PI * freq) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < frame.length; i++) {
    const s0 = frame[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function rotateProfile(profile: number[], shift: number): number[] {
  const out = new Array<number>(12);
  for (let i = 0; i < 12; i++) {
    out[(i + shift) % 12] = profile[i];
  }
  return out;
}

function pearsonCorrelation(a: Float64Array | number[], b: number[]): number {
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < 12; i++) {
    sumA += a[i];
    sumB += b[i];
  }
  const meanA = sumA / 12;
  const meanB = sumB / 12;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < 12; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den > 1e-12 ? num / den : 0;
}
