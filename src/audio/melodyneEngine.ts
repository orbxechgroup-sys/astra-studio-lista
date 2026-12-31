import type { MelodyneClipData, MelodyneNote, MelodynePitchPoint } from '../types/studio';
import { dbToGain, hzToMidi, quantizeMidiToMask } from './pitchMath.ts';

interface RawHop {
  t: number;
  midi: number;
  hz: number;
  voiced: boolean;
  clarity: number;
  rms: number;
}

function makeCompatibleBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
  if (typeof AudioBuffer === 'function') {
    try {
      return new AudioBuffer({ numberOfChannels: channels, length, sampleRate });
    } catch {
      // Fallback for older browsers / Node test shims
    }
  }
  const ctx = new OfflineAudioContext(channels, length, sampleRate);
  return ctx.createBuffer(channels, length, sampleRate);
}

function buildMono(buffer: AudioBuffer): Float32Array {
  const chCount = buffer.numberOfChannels;
  const len = buffer.length;
  if (chCount === 1) return buffer.getChannelData(0);
  const mono = new Float32Array(len);
  for (let c = 0; c < chCount; c++) {
    const data = buffer.getChannelData(c);
    const inv = 1 / chCount;
    for (let i = 0; i < len; i++) {
      mono[i] += data[i] * inv;
    }
  }
  return mono;
}

/**
 * Optimized stride-2 YIN pitch frame detector with parabolic refinement.
 */
function detectHopYIN(
  mono: Float32Array,
  numFrames: number,
  center: number,
  winSize: number,
  halfWin: number,
  minLag: number,
  maxLag: number,
  sr: number,
  frameBuf: Float32Array,
  cmndBuf: Float32Array
): RawHop {
  const start = center - halfWin;
  let energy = 0;
  for (let i = 0; i < winSize; i++) {
    const idx = start + i;
    const s = idx >= 0 && idx < numFrames ? mono[idx] : 0;
    frameBuf[i] = s;
    energy += s * s;
  }
  const rms = Math.sqrt(energy / winSize);
  const t = center / sr;

  if (rms < 0.008) {
    return { t, midi: 0, hz: 0, voiced: false, clarity: 0, rms };
  }

  cmndBuf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= maxLag; tau++) {
    let sum = 0;
    for (let i = 0; i < halfWin; i += 2) {
      const d = frameBuf[i] - frameBuf[i + tau];
      sum += d * d;
    }
    runningSum += sum;
    cmndBuf[tau] = runningSum > 0 ? (sum * tau) / runningSum : 1;
  }

  const threshold = 0.15;
  let tauEst = -1;
  for (let tau = minLag; tau <= maxLag; tau++) {
    if (cmndBuf[tau] < threshold) {
      while (tau + 1 <= maxLag && cmndBuf[tau + 1] < cmndBuf[tau]) tau++;
      tauEst = tau;
      break;
    }
  }

  if (tauEst === -1) {
    let minVal = 1;
    let minIdx = -1;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (cmndBuf[tau] < minVal) {
        minVal = cmndBuf[tau];
        minIdx = tau;
      }
    }
    if (minVal < 0.25 && minIdx > 0) tauEst = minIdx;
  }

  if (tauEst === -1) {
    return { t, midi: 0, hz: 0, voiced: false, clarity: 0, rms };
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
  const voiced = hz >= 65 && hz <= 1050 && clarity > 0.64;

  return {
    t,
    midi: voiced ? hzToMidi(hz) : 0,
    hz: voiced ? hz : 0,
    voiced,
    clarity,
    rms,
  };
}

function segmentHopsToNotes(hops: RawHop[], hopSec: number): MelodyneNote[] {
  const n = hops.length;
  // Pass 1: Median smooth MIDI to eliminate isolated octave jumps
  const smoothMidi = new Float32Array(n);
  const smoothVoiced = new Uint8Array(n);
  const scratch: number[] = [];

  for (let i = 0; i < n; i++) {
    if (!hops[i].voiced) continue;
    scratch.length = 0;
    for (let k = Math.max(0, i - 3); k <= Math.min(n - 1, i + 3); k++) {
      if (hops[k].voiced) scratch.push(hops[k].midi);
    }
    if (scratch.length < 2) continue;
    scratch.sort((a, b) => a - b);
    const med = scratch[scratch.length >> 1];
    smoothMidi[i] = Math.abs(hops[i].midi - med) > 4.5 ? med : hops[i].midi;
    smoothVoiced[i] = 1;
  }

  // Pass 2: Bridge tiny 1-2 hop unvoiced consonant dropouts (< 24 ms)
  for (let i = 1; i < n - 1; i++) {
    if (smoothVoiced[i] === 0 && smoothVoiced[i - 1] === 1 && smoothVoiced[i + 1] === 1) {
      if (Math.abs(smoothMidi[i - 1] - smoothMidi[i + 1]) < 1.2) {
        smoothMidi[i] = 0.5 * (smoothMidi[i - 1] + smoothMidi[i + 1]);
        smoothVoiced[i] = 1;
      }
    }
  }

  // Pass 3: Segment into discrete musical note blobs
  const notes: MelodyneNote[] = [];
  let inNote = false;
  let segStart = 0;
  let segSumMidi = 0;
  let segCount = 0;
  let stableJumpCount = 0;
  const maxGapHops = Math.max(2, Math.round(0.032 / hopSec));
  let unvoicedRun = 0;
  let noteCounter = 1;

  const finalizeSegment = (endIdx: number) => {
    const startIdx = segStart;
    if (endIdx <= startIdx) return;
    const duration = (endIdx - startIdx) * hopSec;
    if (duration < 0.055) return; // Ignore sub-55ms consonant blips

    const midiValues: number[] = [];
    let rmsSum = 0;
    let rmsCount = 0;
    const rawContour: MelodynePitchPoint[] = [];

    for (let k = startIdx; k < endIdx; k++) {
      if (smoothVoiced[k] === 1) {
        midiValues.push(smoothMidi[k]);
        rawContour.push({ t: hops[k].t - hops[startIdx].t, midi: smoothMidi[k] });
        rmsSum += hops[k].rms;
        rmsCount++;
      }
    }
    if (midiValues.length < 3) return;

    // Trimmed median pitch center (ignores initial scoop & trailing drop-off)
    const trim = Math.floor(midiValues.length * 0.12);
    const core = midiValues.slice(trim, midiValues.length - trim || midiValues.length).sort((a, b) => a - b);
    const originalMidi = core[core.length >> 1] ?? midiValues[midiValues.length >> 1];

    // Downsample contour to at most 36 points for compact IndexedDB persistence & silky rendering
    const maxPts = 36;
    const contour: MelodynePitchPoint[] = [];
    if (rawContour.length <= maxPts) {
      contour.push(...rawContour);
    } else {
      for (let p = 0; p < maxPts; p++) {
        const idx = Math.min(rawContour.length - 1, Math.round((p / (maxPts - 1)) * (rawContour.length - 1)));
        contour.push(rawContour[idx]);
      }
    }

    notes.push({
      id: `mn_${noteCounter++}_${Math.round(hops[startIdx].t * 1000)}`,
      startTime: hops[startIdx].t,
      duration,
      originalMidi,
      targetMidi: originalMidi,
      pitchDrift: 0,
      pitchModulation: 100,
      gainDb: 0,
      rms: rmsCount > 0 ? rmsSum / rmsCount : 0.1,
      contour,
    });
  };

  for (let i = 0; i < n; i++) {
    if (smoothVoiced[i] === 1) {
      unvoicedRun = 0;
      const m = smoothMidi[i];
      if (!inNote) {
        inNote = true;
        segStart = i;
        segSumMidi = m;
        segCount = 1;
        stableJumpCount = 0;
      } else {
        const avg = segSumMidi / segCount;
        // Split note when singer clearly transitions to a new pitch (>= 0.85 semitones held for >= 3 hops)
        if (Math.abs(m - avg) >= 0.85 && segCount >= 4) {
          stableJumpCount++;
          if (stableJumpCount >= 3) {
            finalizeSegment(i - 2);
            segStart = i - 2;
            segSumMidi = m;
            segCount = 1;
            stableJumpCount = 0;
            continue;
          }
        } else {
          stableJumpCount = 0;
          segSumMidi += m;
          segCount++;
        }
      }
    } else if (inNote) {
      unvoicedRun++;
      if (unvoicedRun >= maxGapHops) {
        finalizeSegment(i - unvoicedRun + 1);
        inNote = false;
        unvoicedRun = 0;
      }
    }
  }
  if (inNote) {
    finalizeSegment(n - unvoicedRun);
  }

  return notes;
}

/**
 * Synchronous clip analysis (used in Node unit tests and short clips).
 */
export function analyzeBufferForMelodyne(buffer: AudioBuffer): MelodyneNote[] {
  const sr = buffer.sampleRate;
  const mono = buildMono(buffer);
  const numFrames = mono.length;
  const hopSize = Math.max(192, Math.round(sr * 0.008)); // 8ms hop for crisp note onset & low CPU
  const winSize = Math.max(1024, Math.round(sr * 0.032));
  const halfWin = winSize >> 1;
  const minLag = Math.max(16, Math.floor(sr / 1050));
  const maxLag = Math.min(halfWin - 2, Math.floor(sr / 65));
  const numHops = Math.max(1, Math.ceil(numFrames / hopSize));

  const frameBuf = new Float32Array(winSize);
  const cmndBuf = new Float32Array(maxLag + 2);
  const hops: RawHop[] = new Array(numHops);

  for (let h = 0; h < numHops; h++) {
    hops[h] = detectHopYIN(mono, numFrames, h * hopSize, winSize, halfWin, minLag, maxLag, sr, frameBuf, cmndBuf);
  }

  return segmentHopsToNotes(hops, hopSize / sr);
}

/**
 * Async yielding clip analysis so long vocal stems never freeze mobile or desktop UI.
 */
export async function analyzeBufferForMelodyneAsync(
  buffer: AudioBuffer,
  onProgress?: (fraction: number) => void
): Promise<MelodyneNote[]> {
  const sr = buffer.sampleRate;
  const mono = buildMono(buffer);
  const numFrames = mono.length;
  const hopSize = Math.max(192, Math.round(sr * 0.008));
  const winSize = Math.max(1024, Math.round(sr * 0.032));
  const halfWin = winSize >> 1;
  const minLag = Math.max(16, Math.floor(sr / 1050));
  const maxLag = Math.min(halfWin - 2, Math.floor(sr / 65));
  const numHops = Math.max(1, Math.ceil(numFrames / hopSize));

  const frameBuf = new Float32Array(winSize);
  const cmndBuf = new Float32Array(maxLag + 2);
  const hops: RawHop[] = new Array(numHops);

  const chunk = 160;
  for (let start = 0; start < numHops; start += chunk) {
    const end = Math.min(numHops, start + chunk);
    for (let h = start; h < end; h++) {
      hops[h] = detectHopYIN(mono, numFrames, h * hopSize, winSize, halfWin, minLag, maxLag, sr, frameBuf, cmndBuf);
    }
    onProgress?.(Math.min(0.92, (end / numHops) * 0.92));
    await new Promise((r) => setTimeout(r, 0));
  }

  const notes = segmentHopsToNotes(hops, hopSize / sr);
  onProgress?.(1);
  return notes;
}

/**
 * Splits a single Melodyne note blob cleanly into two independently editable notes.
 */
export function splitMelodyneNote(note: MelodyneNote, splitTimeSec: number): [MelodyneNote, MelodyneNote] | null {
  const relSplit = splitTimeSec - note.startTime;
  if (relSplit < 0.045 || note.duration - relSplit < 0.045) return null;

  const leftContour = note.contour.filter((p) => p.t <= relSplit);
  const rightContour = note.contour
    .filter((p) => p.t >= relSplit)
    .map((p) => ({ t: Math.max(0, p.t - relSplit), midi: p.midi }));

  const suffix = Math.random().toString(36).slice(2, 6);
  const left: MelodyneNote = {
    ...note,
    id: `${note.id}_a_${suffix}`,
    duration: relSplit,
    contour: leftContour.length > 0 ? leftContour : [{ t: 0, midi: note.originalMidi }],
  };
  const right: MelodyneNote = {
    ...note,
    id: `${note.id}_b_${suffix}`,
    startTime: splitTimeSec,
    duration: note.duration - relSplit,
    contour: rightContour.length > 0 ? rightContour : [{ t: 0, midi: note.originalMidi }],
  };
  return [left, right];
}

/**
 * Melodyne "Correct Pitch Macro" — smoothly pulls notes toward the active scale,
 * adjusts pitch drift flattening, and scales vibrato depth.
 */
export function applyMelodyneMacro(
  notes: MelodyneNote[],
  enabledNotes: boolean[],
  correctAmountPct: number,
  driftPct?: number,
  vibratoPct?: number,
  selectedIds?: Set<string>
): MelodyneNote[] {
  const amt = Math.max(0, Math.min(1, correctAmountPct / 100));
  return notes.map((note) => {
    if (selectedIds && selectedIds.size > 0 && !selectedIds.has(note.id)) return note;
    const { targetMidi: snapped } = quantizeMidiToMask(note.originalMidi, enabledNotes);
    const nextTarget = note.originalMidi + (snapped - note.originalMidi) * amt;
    return {
      ...note,
      targetMidi: nextTarget,
      pitchDrift: driftPct !== undefined ? Math.max(0, Math.min(100, driftPct)) : note.pitchDrift,
      pitchModulation: vibratoPct !== undefined ? Math.max(0, Math.min(150, vibratoPct)) : note.pitchModulation,
    };
  });
}

function sampleContourMidi(note: MelodyneNote, relTime: number): number {
  const pts = note.contour;
  if (!pts || pts.length === 0) return note.originalMidi;
  if (relTime <= pts[0].t) return pts[0].midi;
  const last = pts[pts.length - 1];
  if (relTime >= last.t) return last.midi;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].t >= relTime) {
      const a = pts[i - 1];
      const b = pts[i];
      const span = Math.max(1e-5, b.t - a.t);
      const frac = (relTime - a.t) / span;
      return a.midi + (b.midi - a.midi) * frac;
    }
  }
  return note.originalMidi;
}

/**
 * Evaluates desired pitch shift (semitones) and linear gain for a given sample time.
 */
function buildShiftPlan(
  notes: MelodyneNote[],
  numFrames: number,
  sr: number,
  hopSize: number
): {
  baseMidi: Float32Array;
  shiftSemis: Float32Array;
  noteGain: Float32Array;
  activeFlag: Uint8Array;
} {
  const numHops = Math.max(1, Math.ceil(numFrames / hopSize));
  const baseMidi = new Float32Array(numHops);
  const shiftSemis = new Float32Array(numHops);
  const noteGain = new Float32Array(numHops);
  noteGain.fill(1);
  const activeFlag = new Uint8Array(numHops);

  const sorted = [...notes].sort((a, b) => a.startTime - b.startTime);

  for (const note of sorted) {
    const startHop = Math.max(0, Math.floor((note.startTime * sr) / hopSize));
    const endHop = Math.min(numHops, Math.ceil(((note.startTime + note.duration) * sr) / hopSize));
    const pitchDelta = note.targetMidi - note.originalMidi;
    const gainLin = dbToGain(note.gainDb);
    const driftAmt = Math.max(0, Math.min(1, note.pitchDrift / 100));
    const vibScale = Math.max(0, Math.min(1.5, note.pitchModulation / 100));

    // Estimate linear drift slope (first half vs second half of contour)
    let slope = 0;
    if (note.contour.length >= 4 && note.duration > 0.08) {
      const mid = note.contour.length >> 1;
      let s1 = 0;
      let s2 = 0;
      for (let k = 0; k < mid; k++) s1 += note.contour[k].midi;
      for (let k = mid; k < note.contour.length; k++) s2 += note.contour[k].midi;
      const m1 = s1 / mid;
      const m2 = s2 / (note.contour.length - mid);
      slope = (m2 - m1) / Math.max(0.05, note.duration * 0.5);
    }

    const fadeHops = Math.min(Math.floor((endHop - startHop) * 0.3), Math.max(2, Math.round((0.016 * sr) / hopSize)));

    for (let h = startHop; h < endHop; h++) {
      const absT = (h * hopSize) / sr;
      const relT = absT - note.startTime;
      const rawMidi = sampleContourMidi(note, relT);

      // Decompose deviation from original note center into drift + vibrato modulation
      const driftOffset = slope * (relT - note.duration * 0.5);
      const dev = rawMidi - note.originalMidi;
      const vibratoPart = dev - driftOffset;

      // Target pitch = shifted center + remaining drift + scaled vibrato
      const correctedMidi =
        note.originalMidi +
        pitchDelta +
        driftOffset * (1 - driftAmt) +
        vibratoPart * vibScale;

      let shift = correctedMidi - rawMidi;
      if (Math.abs(shift) > 14) shift = Math.sign(shift) * 14;

      // Soft edge fade to prevent clicks at note boundaries
      let env = 1;
      if (fadeHops > 0) {
        if (h - startHop < fadeHops) env = (h - startHop + 1) / fadeHops;
        else if (endHop - h <= fadeHops) env = (endHop - h) / fadeHops;
      }

      baseMidi[h] = rawMidi;
      shiftSemis[h] = shift * env;
      noteGain[h] = 1 + (gainLin - 1) * env;
      activeFlag[h] = Math.abs(shift) > 0.015 || Math.abs(gainLin - 1) > 0.005 ? 1 : 0;
    }
  }

  return { baseMidi, shiftSemis, noteGain, activeFlag };
}

/**
 * Simple one-pole spectral tilt filter that provides smooth formant warmth/brightness
 * compensation when shifting vocal pitch or moving the Formant macro knob.
 */
function applyFormantTilt(data: Float32Array, sr: number, formantShift: number): void {
  if (Math.abs(formantShift) < 0.08) return;
  // Positive formant shift brightens upper harmonics; negative warms lower formants
  const pivotHz = 1100;
  const omega = (2 * Math.PI * pivotHz) / sr;
  const a = Math.exp(-omega);
  const strength = Math.max(-0.55, Math.min(0.55, formantShift * 0.085));
  let low = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    low = a * low + (1 - a) * x;
    const high = x - low;
    data[i] = x + high * strength - low * (strength * 0.35);
  }
}

function synthesizeMelodynePSOLA(
  input: AudioBuffer,
  output: AudioBuffer,
  mono: Float32Array,
  sr: number,
  hopSize: number,
  baseMidi: Float32Array,
  shiftSemis: Float32Array,
  noteGain: Float32Array,
  activeFlag: Uint8Array,
  formantShift: number
): void {
  const numCh = input.numberOfChannels;
  const numFrames = input.length;
  const numHops = shiftSemis.length;

  for (let ch = 0; ch < numCh; ch++) {
    const src = input.getChannelData(ch);
    const dst = output.getChannelData(ch);
    const normBuf = new Float32Array(numFrames);

    let pos = 0;
    while (pos < numFrames) {
      const h = Math.min(numHops - 1, Math.floor(pos / hopSize));
      const active = activeFlag[h] === 1;
      const shift = shiftSemis[h];
      const gain = noteGain[h];

      if (!active || Math.abs(shift) < 0.015) {
        const step = Math.round(sr * 0.009);
        const grainHalf = step;
        const center = Math.round(pos);
        for (let k = -grainHalf; k <= grainHalf; k++) {
          const outIdx = center + k;
          if (outIdx < 0 || outIdx >= numFrames) continue;
          const w = 0.5 * (1 + Math.cos((Math.PI * k) / grainHalf));
          dst[outIdx] += src[outIdx] * gain * w;
          normBuf[outIdx] += w;
        }
        pos += step;
        continue;
      }

      const detectedHz = Math.max(65, Math.min(1050, 440 * Math.pow(2, (baseMidi[h] - 69) / 12)));
      const srcPeriod = sr / detectedHz;
      const ratio = Math.pow(2, shift / 12);
      const dstPeriod = Math.max(sr / 1600, Math.min(sr / 45, srcPeriod / ratio));
      const grainHalf = Math.max(
        64,
        Math.min(Math.round(sr * 0.032), Math.round(Math.max(srcPeriod, dstPeriod) * 1.5))
      );

      // Snap read center to nearest local waveform peak to preserve phase coherence
      const peakSearch = Math.min(Math.floor(srcPeriod * 0.45), Math.floor(sr * 0.008));
      const nominal = Math.round(pos);
      let centerSrc = nominal;
      let bestScore = -Infinity;
      const pStart = Math.max(0, nominal - peakSearch);
      const pEnd = Math.min(numFrames - 1, nominal + peakSearch);
      for (let s = pStart; s <= pEnd; s++) {
        const score = mono[s] - (Math.abs(s - nominal) / Math.max(1, peakSearch)) * 0.05;
        if (score > bestScore) {
          bestScore = score;
          centerSrc = s;
        }
      }

      for (let k = -grainHalf; k <= grainHalf; k++) {
        const outIdx = nominal + k;
        if (outIdx < 0 || outIdx >= numFrames) continue;
        const srcIdx = centerSrc + k;
        const sVal = srcIdx >= 0 && srcIdx < numFrames ? src[srcIdx] : 0;
        const w = 0.5 * (1 + Math.cos((Math.PI * k) / grainHalf));
        dst[outIdx] += sVal * gain * w;
        normBuf[outIdx] += w;
      }

      pos += dstPeriod;
    }

    for (let i = 0; i < numFrames; i++) {
      dst[i] = normBuf[i] > 1e-4 ? dst[i] / normBuf[i] : src[i];
    }

    if (Math.abs(formantShift) >= 0.08) {
      applyFormantTilt(dst, sr, formantShift);
    }
  }
}

export function renderMelodyneBuffer(input: AudioBuffer, melodyne: MelodyneClipData): AudioBuffer {
  if (!melodyne.enabled || melodyne.notes.length === 0) return input;
  const sr = input.sampleRate;
  const hopSize = Math.max(192, Math.round(sr * 0.006));
  const mono = buildMono(input);
  const { baseMidi, shiftSemis, noteGain, activeFlag } = buildShiftPlan(
    melodyne.notes,
    input.length,
    sr,
    hopSize
  );
  const output = makeCompatibleBuffer(input.numberOfChannels, input.length, sr);
  synthesizeMelodynePSOLA(
    input,
    output,
    mono,
    sr,
    hopSize,
    baseMidi,
    shiftSemis,
    noteGain,
    activeFlag,
    melodyne.formantShift
  );
  return output;
}

export async function renderMelodyneBufferAsync(
  input: AudioBuffer,
  melodyne: MelodyneClipData,
  onProgress?: (fraction: number) => void
): Promise<AudioBuffer> {
  if (!melodyne.enabled || melodyne.notes.length === 0) {
    onProgress?.(1);
    return input;
  }
  onProgress?.(0.15);
  await new Promise((r) => setTimeout(r, 0));
  const out = renderMelodyneBuffer(input, melodyne);
  onProgress?.(1);
  return out;
}

/**
 * Generates a short clean preview sine-triangle audition tone when dragging a Melodyne blob
 * or tapping piano roll keys.
 */
export function playPitchAuditionTone(ctx: AudioContext, midi: number, durationSec = 0.14): void {
  try {
    const now = ctx.currentTime;
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    filter.type = 'lowpass';
    filter.frequency.value = Math.min(4800, freq * 5);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.01);
  } catch {
    // AudioContext may not be resumed yet
  }
}
