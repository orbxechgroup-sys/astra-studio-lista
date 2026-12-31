import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildScaleMask,
  dbToGain,
  formatBarsBeats,
  formatTimeMs,
  gainToDb,
  hzToMidi,
  midiToHz,
  midiToNoteInfo,
  quantizeMidiToMask,
  snapTimeToGrid,
} from '../src/audio/pitchMath.ts';
import {
  analyzeAudioBuffer,
  applySafetyLimiterInPlace,
  encodeAudioBufferToWav,
  normalizeBufferInPlace,
} from '../src/audio/wavEncoder.ts';
import { detectMusicalKey } from '../src/audio/keyDetector.ts';
import { processBufferWithAutotune } from '../src/audio/offlineAutotune.ts';
import {
  analyzeBufferForMelodyne,
  applyMelodyneMacro,
  renderMelodyneBuffer,
  splitMelodyneNote,
} from '../src/audio/melodyneEngine.ts';
import { getBufferPeaks } from '../src/audio/peakCache.ts';

class MockAudioBuffer {
  public readonly sampleRate: number;
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(opts: { numberOfChannels: number; length: number; sampleRate: number }) {
    this.numberOfChannels = opts.numberOfChannels;
    this.length = opts.length;
    this.sampleRate = opts.sampleRate;
    this.duration = opts.length / opts.sampleRate;
    this.channels = Array.from({ length: opts.numberOfChannels }, () => new Float32Array(opts.length));
  }

  getChannelData(channel: number): Float32Array {
    return this.channels[channel];
  }
}

// Install global AudioBuffer shim for offline DSP unit testing in Node
(globalThis as unknown as { AudioBuffer: typeof MockAudioBuffer }).AudioBuffer = MockAudioBuffer;

function makeBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
  return new MockAudioBuffer({ numberOfChannels: channels, length, sampleRate }) as unknown as AudioBuffer;
}

test('pitchMath conversions and scale quantization', () => {
  assert.ok(Math.abs(hzToMidi(440) - 69) < 1e-6);
  assert.ok(Math.abs(midiToHz(69) - 440) < 1e-6);
  assert.equal(midiToNoteInfo(60).label, 'C4');
  assert.equal(midiToNoteInfo(69).label, 'A4');

  const aMinorMask = buildScaleMask(9, 'minor');
  assert.equal(aMinorMask.filter(Boolean).length, 7);
  assert.equal(aMinorMask[9], true); // A
  assert.equal(aMinorMask[0], true); // C
  assert.equal(aMinorMask[1], false); // C# not in A minor

  const q = quantizeMidiToMask(61.1, aMinorMask); // slightly sharp C# -> snaps to C (60) or D (62)
  assert.equal(q.targetMidi, 62); // closer to D (62)

  assert.ok(Math.abs(gainToDb(dbToGain(-6)) - -6) < 1e-4);
  assert.equal(dbToGain(-60), 0);
  assert.equal(formatTimeMs(65.25), '01:05.250');
  assert.equal(formatBarsBeats(0, 120, 4), '1.1.1');
  assert.equal(snapTimeToGrid(0.26, 120, 2), 0.25);
});

test('wavEncoder produces valid RIFF/WAVE headers for 16, 24, and 32-bit float', async () => {
  const sr = 48000;
  const buf = makeBuffer(2, 480, sr);
  for (let i = 0; i < 480; i++) {
    const s = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
    buf.getChannelData(0)[i] = s;
    buf.getChannelData(1)[i] = -s;
  }

  for (const bitDepth of [16, 24, 32] as const) {
    const blob = encodeAudioBufferToWav(buf, bitDepth);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const riff = String.fromCharCode(...bytes.slice(0, 4));
    const wave = String.fromCharCode(...bytes.slice(8, 12));
    assert.equal(riff, 'RIFF');
    assert.equal(wave, 'WAVE');
    assert.equal(view.getUint16(20, true), bitDepth === 32 ? 3 : 1);
    assert.equal(view.getUint16(22, true), 2);
    assert.equal(view.getUint32(24, true), sr);
    assert.equal(view.getUint16(34, true), bitDepth);
    const expectedDataBytes = 480 * 2 * (bitDepth / 8);
    assert.equal(view.getUint32(40, true), expectedDataBytes);
    assert.equal(bytes.length, 44 + expectedDataBytes);
  }
});

test('normalizeBufferInPlace and applySafetyLimiterInPlace enforce target headroom', () => {
  const sr = 48000;
  const buf = makeBuffer(1, 2000, sr);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < ch.length; i++) {
    ch[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * i) / sr);
  }
  normalizeBufferInPlace(buf, -1.0);
  const stats = analyzeAudioBuffer(buf);
  assert.ok(Math.abs(stats.peakDb - -1.0) < 0.05);

  // Overdrive peak and verify limiter catches ceiling at -0.5 dBFS
  for (let i = 0; i < ch.length; i++) ch[i] *= 3.0;
  applySafetyLimiterInPlace(buf, -0.5);
  const limited = analyzeAudioBuffer(buf);
  assert.ok(limited.peakDb <= -0.49);
});

test('detectMusicalKey identifies A minor and C major tonal chords', () => {
  const sr = 44100;
  const makeChord = (midis: number[]) => {
    const buf = makeBuffer(1, sr * 2, sr);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) {
      let s = 0;
      for (const m of midis) {
        s += Math.sin((2 * Math.PI * midiToHz(m) * i) / sr) / midis.length;
      }
      ch[i] = s * 0.6;
    }
    return buf;
  };

  // A minor triad + E/D flavor
  const am = detectMusicalKey(makeChord([45, 57, 60, 64, 67]));
  assert.equal(am.keyRoot, 9);
  assert.equal(am.scale, 'minor');

  // C major triad + G/F flavor
  const cmaj = detectMusicalKey(makeChord([48, 60, 64, 67, 72]));
  assert.equal(cmaj.keyRoot, 0);
  assert.equal(cmaj.scale, 'major');
});

test('offlineAutotune corrects flat vocal sine toward A4 (440 Hz)', () => {
  const sr = 48000;
  const len = Math.floor(sr * 0.6);
  const buf = makeBuffer(1, len, sr);
  const ch = buf.getChannelData(0);
  // 426 Hz is ~56 cents flat of A4 (440 Hz)
  const inFreq = 426;
  for (let i = 0; i < len; i++) {
    ch[i] = 0.5 * Math.sin((2 * Math.PI * inFreq * i) / sr);
  }

  const out = processBufferWithAutotune(buf, {
    enabled: true,
    keyRoot: 9,
    scale: 'minor',
    enabledNotes: buildScaleMask(9, 'minor'),
    retuneSpeedMs: 0,
    humanize: 0,
    mix: 100,
    transposeSemitones: 0,
  });

  // Estimate dominant frequency in steady middle region via zero-crossings
  const data = out.getChannelData(0);
  const start = Math.floor(sr * 0.2);
  const end = Math.floor(sr * 0.5);
  let crossings = 0;
  for (let i = start + 1; i < end; i++) {
    if (data[i - 1] <= 0 && data[i] > 0) crossings++;
  }
  const measuredHz = crossings / ((end - start) / sr);
  assert.ok(measuredHz > 433 && measuredHz < 447, `Expected ~440 Hz, got ${measuredHz.toFixed(1)} Hz`);
});

test('melodyneEngine detects notes, splits, applies macro, and shifts pitch accurately', () => {
  const sr = 48000;
  const len = Math.floor(sr * 0.8);
  const buf = makeBuffer(1, len, sr);
  const ch = buf.getChannelData(0);
  // Steady slightly flat A4 (430 Hz, MIDI ~68.6)
  for (let i = 0; i < len; i++) {
    ch[i] = 0.5 * Math.sin((2 * Math.PI * 430 * i) / sr);
  }

  const notes = analyzeBufferForMelodyne(buf);
  assert.ok(notes.length >= 1, 'Expected at least 1 detected Melodyne note');
  const note = notes[0];
  assert.ok(Math.abs(note.originalMidi - hzToMidi(430)) < 0.25);

  // Split note cleanly into 2 editable pieces
  const splitRes = splitMelodyneNote(note, note.startTime + note.duration * 0.5);
  assert.ok(splitRes !== null);
  assert.ok(splitRes![0].duration > 0.1 && splitRes![1].duration > 0.1);

  // Apply 100% macro snap in A minor -> shifts targetMidi to exact A4 (69)
  const snapped = applyMelodyneMacro(notes, buildScaleMask(9, 'minor'), 100, 80, 100);
  assert.equal(Math.round(snapped[0].targetMidi), 69);

  // Shift up +2 semitones to B4 (~493.88 Hz) via TD-PSOLA resynthesis
  const shiftedNotes = notes.map((n) => ({ ...n, targetMidi: 71 }));
  const rendered = renderMelodyneBuffer(buf, {
    enabled: true,
    formantShift: 0,
    correctAmount: 100,
    notes: shiftedNotes,
    revision: 1,
  });

  const data = rendered.getChannelData(0);
  const start = Math.floor(sr * 0.25);
  const end = Math.floor(sr * 0.55);
  let crossings = 0;
  for (let i = start + 1; i < end; i++) {
    if (data[i - 1] <= 0 && data[i] > 0) crossings++;
  }
  const measuredHz = crossings / ((end - start) / sr);
  assert.ok(measuredHz > 480 && measuredHz < 510, `Expected ~494 Hz (B4), got ${measuredHz.toFixed(1)} Hz`);
});

test('peakCache returns memoized mipmap envelopes for instant waveform drawing', () => {
  const sr = 48000;
  const buf = makeBuffer(2, 2048, sr);
  buf.getChannelData(0)[100] = 0.8;
  buf.getChannelData(1)[100] = 0.4;

  const first = getBufferPeaks(buf);
  const second = getBufferPeaks(buf);
  assert.equal(first, second, 'Expected cached reference equality');
  assert.ok(Math.abs(first.peaks[0] - 0.6) < 0.01);
});
