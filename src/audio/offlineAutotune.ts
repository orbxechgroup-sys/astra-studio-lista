import type { AutoTuneSettings } from '../types/studio';
import { hzToMidi, quantizeMidiToMask } from './pitchMath.ts';

interface PitchFrame {
  hz: number;
  midi: number;
  voiced: boolean;
  clarity: number;
  rms: number;
}

/**
 * Pure-DSP offline Auto-Tune processor using:
 * 1) Multi-pass YIN pitch estimation with parabolic interpolation
 * 2) Forward-backward median smoothing & octave-jump rejection
 * 3) Retune speed + Humanize contour shaping + optional semitone transpose
 * 4) Gapless pitch-synchronous Hann-windowed overlap-add (TD-PSOLA) resynthesis
 *
 * Uses `new AudioBuffer(...)` directly (zero extra OfflineAudioContext allocation)
 * and provides an async chunked entry point so long vocal stems never freeze the UI.
 */
export function processBufferWithAutotune(
  input: AudioBuffer,
  settings: AutoTuneSettings
): AudioBuffer {
  const transpose = Math.round(settings.transposeSemitones ?? 0);
  if (!settings.enabled || (settings.mix <= 0.01 && transpose === 0)) {
    return input;
  }

  const sr = input.sampleRate;
  const numChannels = input.numberOfChannels;
  const numFrames = input.length;

  const output = createCompatibleAudioBuffer(numChannels, numFrames, sr);

  const mono = buildMonoMix(input);
  const { hopSize, numHops, smoothedMidi, smoothedVoiced, shiftSemitones } = analyzeAndPlanShifts(
    mono,
    sr,
    settings
  );

  synthesizePSOLA(input, output, mono, sr, hopSize, numHops, smoothedMidi, smoothedVoiced, shiftSemitones, settings);
  return output;
}

export async function processBufferWithAutotuneAsync(
  input: AudioBuffer,
  settings: AutoTuneSettings,
  onProgress?: (fraction: number) => void
): Promise<AudioBuffer> {
  const transpose = Math.round(settings.transposeSemitones ?? 0);
  if (!settings.enabled || (settings.mix <= 0.01 && transpose === 0)) {
    onProgress?.(1);
    return input;
  }

  const sr = input.sampleRate;
  const numChannels = input.numberOfChannels;
  const numFrames = input.length;
  const output = createCompatibleAudioBuffer(numChannels, numFrames, sr);
  const mono = buildMonoMix(input);

  // Yield periodically during YIN analysis on long tracks
  const hopSize = Math.max(128, Math.round(sr * 0.005));
  const winSize = Math.max(1024, Math.round(sr * 0.032));
  const halfWin = Math.floor(winSize / 2);
  const minLag = Math.max(16, Math.floor(sr / 1050));
  const maxLag = Math.min(halfWin - 2, Math.floor(sr / 65));
  const numHops = Math.max(1, Math.ceil(numFrames / hopSize));

  const diffBuf = new Float32Array(maxLag + 2);
  const cmndBuf = new Float32Array(maxLag + 2);
  const frameBuf = new Float32Array(winSize);
  const rawFrames: PitchFrame[] = new Array(numHops);

  const chunkSize = 220;
  for (let startHop = 0; startHop < numHops; startHop += chunkSize) {
    const endHop = Math.min(numHops, startHop + chunkSize);
    for (let h = startHop; h < endHop; h++) {
      rawFrames[h] = analyzeSingleHop(mono, numFrames, h * hopSize, winSize, halfWin, minLag, maxLag, sr, frameBuf, diffBuf, cmndBuf);
    }
    onProgress?.(Math.min(0.8, (endHop / numHops) * 0.8));
    await new Promise((r) => setTimeout(r, 0));
  }

  const { smoothedMidi, smoothedVoiced, shiftSemitones } = planPitchContour(rawFrames, hopSize, sr, numHops, settings);
  synthesizePSOLA(input, output, mono, sr, hopSize, numHops, smoothedMidi, smoothedVoiced, shiftSemitones, settings);
  onProgress?.(1);
  return output;
}

function buildMonoMix(input: AudioBuffer): Float32Array {
  const numChannels = input.numberOfChannels;
  const numFrames = input.length;
  const mono = new Float32Array(numFrames);
  for (let ch = 0; ch < numChannels; ch++) {
    const data = input.getChannelData(ch);
    for (let i = 0; i < numFrames; i++) {
      mono[i] += data[i] / numChannels;
    }
  }
  return mono;
}

function analyzeSingleHop(
  mono: Float32Array,
  numFrames: number,
  center: number,
  winSize: number,
  halfWin: number,
  minLag: number,
  maxLag: number,
  sr: number,
  frameBuf: Float32Array,
  diffBuf: Float32Array,
  cmndBuf: Float32Array
): PitchFrame {
  const start = center - halfWin;
  let energy = 0;
  for (let i = 0; i < winSize; i++) {
    const srcIdx = start + i;
    const sample = srcIdx >= 0 && srcIdx < numFrames ? mono[srcIdx] : 0;
    frameBuf[i] = sample;
    energy += sample * sample;
  }
  const rms = Math.sqrt(energy / winSize);
  if (rms < 0.006) {
    return { hz: 0, midi: 0, voiced: false, clarity: 0, rms };
  }

  let runningSum = 0;
  diffBuf[0] = 0;
  cmndBuf[0] = 1;
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    for (let i = 0; i < halfWin; i++) {
      const d = frameBuf[i] - frameBuf[i + tau];
      sum += d * d;
    }
    diffBuf[tau] = sum;
    runningSum += sum;
    cmndBuf[tau] = runningSum > 0 ? (sum * tau) / runningSum : 1;
  }

  const threshold = 0.14;
  let tauEst = -1;
  for (let tau = minLag; tau <= maxLag; tau++) {
    if (cmndBuf[tau] < threshold) {
      while (tau + 1 <= maxLag && cmndBuf[tau + 1] < cmndBuf[tau]) {
        tau++;
      }
      tauEst = tau;
      break;
    }
  }

  if (tauEst === -1) {
    let minVal = 1.0;
    let minIdx = -1;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (cmndBuf[tau] < minVal) {
        minVal = cmndBuf[tau];
        minIdx = tau;
      }
    }
    if (minVal < 0.25 && minIdx > 0) {
      tauEst = minIdx;
    }
  }

  if (tauEst === -1) {
    return { hz: 0, midi: 0, voiced: false, clarity: 0, rms };
  }

  let betterTau = tauEst;
  if (tauEst > 1 && tauEst < maxLag) {
    const s0 = cmndBuf[tauEst - 1];
    const s1 = cmndBuf[tauEst];
    const s2 = cmndBuf[tauEst + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-6) {
      const adj = (s2 - s0) / denom;
      if (Math.abs(adj) < 1) betterTau = tauEst + adj;
    }
  }

  const clarity = Math.max(0, Math.min(1, 1 - cmndBuf[tauEst]));
  const hz = sr / betterTau;
  const voiced = hz >= 65 && hz <= 1050 && clarity > 0.68;
  return {
    hz: voiced ? hz : 0,
    midi: voiced ? hzToMidi(hz) : 0,
    voiced,
    clarity,
    rms,
  };
}

function analyzeAndPlanShifts(mono: Float32Array, sr: number, settings: AutoTuneSettings) {
  const numFrames = mono.length;
  const hopSize = Math.max(128, Math.round(sr * 0.005));
  const winSize = Math.max(1024, Math.round(sr * 0.032));
  const halfWin = Math.floor(winSize / 2);
  const minLag = Math.max(16, Math.floor(sr / 1050));
  const maxLag = Math.min(halfWin - 2, Math.floor(sr / 65));
  const numHops = Math.max(1, Math.ceil(numFrames / hopSize));

  const diffBuf = new Float32Array(maxLag + 2);
  const cmndBuf = new Float32Array(maxLag + 2);
  const frameBuf = new Float32Array(winSize);
  const rawFrames: PitchFrame[] = new Array(numHops);

  for (let h = 0; h < numHops; h++) {
    rawFrames[h] = analyzeSingleHop(mono, numFrames, h * hopSize, winSize, halfWin, minLag, maxLag, sr, frameBuf, diffBuf, cmndBuf);
  }

  return {
    hopSize,
    numHops,
    ...planPitchContour(rawFrames, hopSize, sr, numHops, settings),
  };
}

function planPitchContour(
  rawFrames: PitchFrame[],
  hopSize: number,
  sr: number,
  numHops: number,
  settings: AutoTuneSettings
) {
  // Pass 2: Median smooth MIDI contour to kill octave jumps & isolated blips
  const smoothedMidi = new Float32Array(numHops);
  const smoothedVoiced = new Uint8Array(numHops);
  for (let h = 0; h < numHops; h++) {
    const windowMidis: number[] = [];
    for (let k = Math.max(0, h - 3); k <= Math.min(numHops - 1, h + 3); k++) {
      if (rawFrames[k].voiced) windowMidis.push(rawFrames[k].midi);
    }
    if (rawFrames[h].voiced && windowMidis.length >= 2) {
      windowMidis.sort((a, b) => a - b);
      const med = windowMidis[Math.floor(windowMidis.length / 2)];
      smoothedMidi[h] = Math.abs(rawFrames[h].midi - med) > 5 ? med : rawFrames[h].midi;
      smoothedVoiced[h] = 1;
    } else {
      smoothedVoiced[h] = 0;
    }
  }

  // Pass 3: Compute pitch shift ratio per hop with retune speed + humanize + transpose
  const hopSec = hopSize / sr;
  const shiftSemitones = new Float32Array(numHops);
  const humanize = settings.humanize / 100;
  const transpose = Math.round(settings.transposeSemitones ?? 0);
  const retuneTau = Math.max(0.002, settings.retuneSpeedMs / 1000);
  const alpha = settings.retuneSpeedMs <= 0.5 ? 1.0 : 1 - Math.exp(-hopSec / retuneTau);

  let currentShift = 0;
  let prevTarget = -1;
  let holdTime = 0;

  for (let h = 0; h < numHops; h++) {
    let desiredShift = 0;
    if (smoothedVoiced[h]) {
      const m = smoothedMidi[h];
      const { targetMidi } = quantizeMidiToMask(m, settings.enabledNotes);
      if (targetMidi === prevTarget) {
        holdTime += hopSec;
      } else {
        holdTime = 0;
        prevTarget = targetMidi;
      }
      let diff = targetMidi - m;
      if (Math.abs(diff) > 7) diff = 0;

      const holdFactor = Math.min(1, holdTime / 0.14);
      const relax = 1 - humanize * 0.42 * holdFactor;
      desiredShift = diff * relax + transpose;
    } else {
      holdTime = 0;
      prevTarget = -1;
    }
    const stepAlpha = smoothedVoiced[h] ? alpha : 0.25;
    currentShift += (desiredShift - currentShift) * stepAlpha;
    shiftSemitones[h] = currentShift;
  }

  return { smoothedMidi, smoothedVoiced, shiftSemitones };
}

function synthesizePSOLA(
  input: AudioBuffer,
  output: AudioBuffer,
  mono: Float32Array,
  sr: number,
  hopSize: number,
  numHops: number,
  smoothedMidi: Float32Array,
  smoothedVoiced: Uint8Array,
  shiftSemitones: Float32Array,
  settings: AutoTuneSettings
): void {
  const numChannels = input.numberOfChannels;
  const numFrames = input.length;
  const wetMix = Math.max(0, Math.min(1, settings.mix / 100));
  const dryMix = 1 - wetMix;

  for (let ch = 0; ch < numChannels; ch++) {
    const src = input.getChannelData(ch);
    const dst = output.getChannelData(ch);
    const normBuf = new Float32Array(numFrames);

    let pos = 0;
    while (pos < numFrames) {
      const hopIdx = Math.min(numHops - 1, Math.floor(pos / hopSize));
      const voiced = smoothedVoiced[hopIdx] === 1;
      const shift = shiftSemitones[hopIdx];

      if (!voiced || Math.abs(shift) < 0.015) {
        // Transparent passthrough grain in unvoiced / on-pitch sections
        const step = Math.round(sr * 0.008);
        const grainHalf = step;
        for (let k = -grainHalf; k <= grainHalf; k++) {
          const outIdx = Math.round(pos) + k;
          if (outIdx < 0 || outIdx >= numFrames) continue;
          const w = 0.5 * (1 + Math.cos((Math.PI * k) / grainHalf));
          dst[outIdx] += src[outIdx] * w;
          normBuf[outIdx] += w;
        }
        pos += step;
        continue;
      }

      const detectedMidi = smoothedMidi[hopIdx];
      const detectedHz = 440 * Math.pow(2, (detectedMidi - 69) / 12);
      const srcPeriod = Math.max(sr / 1050, Math.min(sr / 65, sr / Math.max(65, detectedHz)));
      const ratio = Math.pow(2, shift / 12);
      const dstPeriod = Math.max(sr / 1500, Math.min(sr / 40, srcPeriod / ratio));

      // Gapless radius covers both upward and downward shifts cleanly
      const grainHalf = Math.max(
        64,
        Math.min(Math.round(sr * 0.032), Math.round(Math.max(srcPeriod, dstPeriod) * 1.5))
      );

      // Snap read center to nearest local positive peak within +/- 0.45 period
      const peakSearch = Math.min(Math.floor(srcPeriod * 0.45), Math.floor(sr * 0.008));
      const nominal = Math.round(pos);
      let centerSrc = nominal;
      let bestScore = -Infinity;
      const pStart = Math.max(0, nominal - peakSearch);
      const pEnd = Math.min(numFrames - 1, nominal + peakSearch);
      for (let s = pStart; s <= pEnd; s++) {
        // Mildly prefer peaks close to nominal to avoid jittering between crests
        const distPenalty = Math.abs(s - nominal) / Math.max(1, peakSearch) * 0.05;
        const score = mono[s] - distPenalty;
        if (score > bestScore) {
          bestScore = score;
          centerSrc = s;
        }
      }

      const centerOut = nominal;
      for (let k = -grainHalf; k <= grainHalf; k++) {
        const outIdx = centerOut + k;
        if (outIdx < 0 || outIdx >= numFrames) continue;
        const srcIdx = centerSrc + k;
        const sVal = srcIdx >= 0 && srcIdx < numFrames ? src[srcIdx] : 0;
        const w = 0.5 * (1 + Math.cos((Math.PI * k) / grainHalf));
        dst[outIdx] += sVal * w;
        normBuf[outIdx] += w;
      }

      pos += dstPeriod;
    }

    for (let i = 0; i < numFrames; i++) {
      const wet = normBuf[i] > 1e-4 ? dst[i] / normBuf[i] : src[i];
      dst[i] = src[i] * dryMix + wet * wetMix;
    }
  }
}

function createCompatibleAudioBuffer(
  numberOfChannels: number,
  length: number,
  sampleRate: number
): AudioBuffer {
  if (typeof AudioBuffer === 'function') {
    try {
      return new AudioBuffer({ numberOfChannels, length, sampleRate });
    } catch {
      // Fallback for older browsers / test shims
    }
  }
  const ctx = new OfflineAudioContext(numberOfChannels, length, sampleRate);
  return ctx.createBuffer(numberOfChannels, length, sampleRate);
}
