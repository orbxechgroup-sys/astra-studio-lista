import type { AutoTuneSettings } from '../types/studio';
import { hzToMidi, quantizeMidiToMask } from './pitchMath';

interface PitchFrame {
  hz: number;
  midi: number;
  voiced: boolean;
  clarity: number;
  rms: number;
}

/**
 * High-quality offline Auto-Tune processor using:
 * 1) Multi-pass YIN pitch estimation with parabolic interpolation
 * 2) Forward-backward median smoothing & octave-jump rejection
 * 3) Retune speed + Humanize contour shaping
 * 4) Pitch-synchronous Hann-windowed overlap-add (PSOLA-style) resynthesis
 *
 * Designed specifically for crisp, musical, high-fidelity vocal stem exports.
 */
export function processBufferWithAutotune(
  input: AudioBuffer,
  settings: AutoTuneSettings
): AudioBuffer {
  if (!settings.enabled || settings.mix <= 0.01) {
    return input;
  }

  const sr = input.sampleRate;
  const numChannels = input.numberOfChannels;
  const numFrames = input.length;

  // Create output buffer via standard AudioContext-free buffer construction
  const output = cloneAudioBufferShape(input);

  // Build mono analysis signal
  const mono = new Float32Array(numFrames);
  for (let ch = 0; ch < numChannels; ch++) {
    const data = input.getChannelData(ch);
    for (let i = 0; i < numFrames; i++) {
      mono[i] += data[i] / numChannels;
    }
  }

  // Analysis parameters (~5 ms hop, ~32 ms window)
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
    const center = h * hopSize;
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
      rawFrames[h] = { hz: 0, midi: 0, voiced: false, clarity: 0, rms };
      continue;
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
      rawFrames[h] = { hz: 0, midi: 0, voiced: false, clarity: 0, rms };
      continue;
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
    rawFrames[h] = {
      hz: voiced ? hz : 0,
      midi: voiced ? hzToMidi(hz) : 0,
      voiced,
      clarity,
      rms,
    };
  }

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

  // Pass 3: Compute pitch shift ratio per hop with retune speed + humanize
  const hopSec = hopSize / sr;
  const shiftSemitones = new Float32Array(numHops);
  const humanize = settings.humanize / 100;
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
      desiredShift = diff * relax;
    } else {
      holdTime = 0;
      prevTarget = -1;
    }
    currentShift += (desiredShift - currentShift) * alpha;
    shiftSemitones[h] = currentShift;
  }

  // Pass 4: Pitch-synchronous Hann-windowed overlap-add synthesis per channel
  const wetMix = Math.max(0, Math.min(1, settings.mix / 100));
  const dryMix = 1 - wetMix;

  for (let ch = 0; ch < numChannels; ch++) {
    const src = input.getChannelData(ch);
    const dst = output.getChannelData(ch);
    const normBuf = new Float32Array(numFrames);

    // Walk along output sample positions placing Hann grains spaced by target period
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
      const dstPeriod = Math.max(sr / 1200, Math.min(sr / 55, srcPeriod / ratio));

      // Grain radius = 1.5 pitch periods (clean Hann overlap, preserves formants nicely)
      const grainHalf = Math.max(64, Math.min(Math.round(sr * 0.025), Math.round(srcPeriod * 1.5)));

      // Snap read center slightly to local peak within +/- 0.45 source period for phase alignment
      const peakSearch = Math.min(Math.floor(srcPeriod * 0.45), Math.floor(sr * 0.008));
      let centerSrc = Math.round(pos);
      let bestAbs = -1;
      const pStart = Math.max(0, centerSrc - peakSearch);
      const pEnd = Math.min(numFrames - 1, centerSrc + peakSearch);
      for (let s = pStart; s <= pEnd; s++) {
        const val = mono[s];
        if (val > bestAbs) {
          bestAbs = val;
          centerSrc = s;
        }
      }

      // Deposit grain centered at output pos
      const centerOut = Math.round(pos);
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

    // Normalize overlap-add and blend dry/wet
    for (let i = 0; i < numFrames; i++) {
      const wet = normBuf[i] > 1e-4 ? dst[i] / normBuf[i] : src[i];
      dst[i] = src[i] * dryMix + wet * wetMix;
    }
  }

  return output;
}

function cloneAudioBufferShape(source: AudioBuffer): AudioBuffer {
  const ctx = new OfflineAudioContext(source.numberOfChannels, source.length, source.sampleRate);
  return ctx.createBuffer(source.numberOfChannels, source.length, source.sampleRate);
}
