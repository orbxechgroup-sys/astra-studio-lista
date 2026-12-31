import type { ScaleId } from '../types/studio';

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

export const SCALE_DEFINITIONS: Record<
  ScaleId,
  { label: string; intervals: number[] }
> = {
  chromatic: { label: 'Chromatic', intervals: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  major: { label: 'Major', intervals: [0, 2, 4, 5, 7, 9, 11] },
  minor: { label: 'Minor', intervals: [0, 2, 3, 5, 7, 8, 10] },
  harmonicMinor: { label: 'Harmonic Min', intervals: [0, 2, 3, 5, 7, 8, 11] },
  dorian: { label: 'Dorian', intervals: [0, 2, 3, 5, 7, 9, 10] },
  pentatonicMajor: { label: 'Pentatonic Maj', intervals: [0, 2, 4, 7, 9] },
  pentatonicMinor: { label: 'Pentatonic Min', intervals: [0, 3, 5, 7, 10] },
};

export function buildScaleMask(keyRoot: number, scale: ScaleId): boolean[] {
  const mask = new Array<boolean>(12).fill(false);
  const def = SCALE_DEFINITIONS[scale];
  for (const interval of def.intervals) {
    mask[(keyRoot + interval) % 12] = true;
  }
  return mask;
}

export function hzToMidi(hz: number): number {
  if (hz <= 0) return 0;
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteInfo(midi: number): { name: string; octave: number; label: string } {
  const rounded = Math.round(midi);
  const pc = ((rounded % 12) + 12) % 12;
  const octave = Math.floor(rounded / 12) - 1;
  const name = NOTE_NAMES[pc];
  return { name, octave, label: `${name}${octave}` };
}

export function quantizeMidiToMask(
  midi: number,
  enabledNotes: boolean[]
): { targetMidi: number; centsOff: number } {
  const hasAny = enabledNotes.some(Boolean);
  if (!hasAny) {
    const rounded = Math.round(midi);
    return { targetMidi: rounded, centsOff: (midi - rounded) * 100 };
  }

  let bestMidi = Math.round(midi);
  let bestDist = Infinity;
  const center = Math.round(midi);

  for (let candidate = center - 12; candidate <= center + 12; candidate++) {
    const pc = ((candidate % 12) + 12) % 12;
    if (!enabledNotes[pc]) continue;
    const dist = Math.abs(midi - candidate);
    if (dist < bestDist) {
      bestDist = dist;
      bestMidi = candidate;
    }
  }

  return {
    targetMidi: bestMidi,
    centsOff: (midi - bestMidi) * 100,
  };
}

export function dbToGain(db: number): number {
  if (db <= -60) return 0;
  return Math.pow(10, db / 20);
}

export function gainToDb(gain: number): number {
  if (gain <= 0.00001) return -Infinity;
  return 20 * Math.log10(gain);
}

export function formatDb(db: number): string {
  if (!Number.isFinite(db) || db <= -60) return '-∞ dB';
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

export function formatTimeMs(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.floor((safe % 1) * 1000);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

export function formatBarsBeats(
  seconds: number,
  bpm: number,
  numerator = 4
): string {
  const safe = Math.max(0, seconds);
  const beatsPerSecond = bpm / 60;
  const totalBeats = safe * beatsPerSecond;
  const bar = Math.floor(totalBeats / numerator) + 1;
  const beat = (Math.floor(totalBeats) % numerator) + 1;
  const sixteenth = Math.floor((totalBeats % 1) * 4) + 1;
  return `${bar}.${beat}.${sixteenth}`;
}

export function secondsPerBar(bpm: number, numerator = 4): number {
  return (60 / bpm) * numerator;
}

export function snapTimeToGrid(
  time: number,
  bpm: number,
  subdivision = 4 // quarter note = 1, eighth = 2, sixteenth = 4
): number {
  const step = 60 / bpm / subdivision;
  return Math.max(0, Math.round(time / step) * step);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
