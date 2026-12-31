export type TrackKind = 'instrumental' | 'vocal';

export type ScaleId =
  | 'chromatic'
  | 'major'
  | 'minor'
  | 'harmonicMinor'
  | 'dorian'
  | 'pentatonicMajor'
  | 'pentatonicMinor';

export type SleeveColorId =
  | 'coral'
  | 'cobalt'
  | 'sky'
  | 'amber'
  | 'sage'
  | 'slate'
  | 'rose';

export interface AutoTuneSettings {
  enabled: boolean;
  keyRoot: number; // 0 = C, 1 = C#, ..., 11 = B
  scale: ScaleId;
  /** Custom mask of enabled pitch classes (0..11, relative to C) */
  enabledNotes: boolean[];
  /** 0 (hard robotic snap) .. 120 ms (natural glide) */
  retuneSpeedMs: number;
  /** 0..100 — relaxes correction on steady sustained notes / vibrato */
  humanize: number;
  /** 0..100 — dry/wet mix percentage */
  mix: number;
  /** -12..+12 semitone pitch shift applied after scale quantization */
  transposeSemitones?: number;
}

export interface ChannelStripSettings {
  inputGainDb: number;
  highPassEnabled: boolean;
  highPassHz: number;
  eqLowDb: number;
  eqMidDb: number;
  eqHighDb: number;
  compAmount: number;
  gateThresholdDb: number;
  reverbMix: number;
  reverbSize: number;
  delayMix: number;
  delayDivision: number;
  delayFeedback: number;
}

export interface AudioClip {
  id: string;
  trackId: string;
  name: string;
  bufferId: string;
  startTime: number;
  offset: number;
  duration: number;
  sourceDuration: number;
  gain: number;
  fadeIn: number;
  fadeOut: number;
  createdAt: number;
}

export interface StudioTrack {
  id: string;
  name: string;
  kind: TrackKind;
  color: string;
  volumeDb: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  armed: boolean;
  monitor: boolean;
  autoTune: AutoTuneSettings;
  channel: ChannelStripSettings;
  clips: AudioClip[];
}

export interface LoopRegion {
  enabled: boolean;
  start: number;
  end: number;
}

export interface StudioFolder {
  id: string;
  name: string;
  color: SleeveColorId;
  createdAt: number;
  updatedAt: number;
}

export interface StudioProject {
  id: string;
  name: string;
  folderId: string | null;
  sleeveColor: SleeveColorId;
  favorite: boolean;
  archived: boolean;
  bpm: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: number;
  sampleRate: number;
  metronomeEnabled: boolean;
  countInBars: 0 | 1 | 2;
  snapEnabled: boolean;
  masterVolumeDb?: number;
  masterLimiterEnabled?: boolean;
  loop: LoopRegion;
  tracks: StudioTrack[];
  createdAt: number;
  updatedAt: number;
}

export interface PitchTelemetry {
  trackId: string;
  detectedHz: number;
  detectedMidi: number;
  targetMidi: number;
  targetHz: number;
  centsOff: number;
  appliedShiftSemitones: number;
  voiced: boolean;
  clarity: number;
  rms: number;
  timestamp: number;
}

export interface TrackMeterLevel {
  peak: number;
  rms: number;
  peakL: number;
  peakR: number;
  clipped: boolean;
}

export interface AudioSettings {
  inputDeviceId: string;
  latencyCompensationMs: number;
  rawStudioMicMode: boolean;
  monoCapture: boolean;
}

export type WavBitDepth = 16 | 24 | 32;

export interface AppSettings extends AudioSettings {
  defaultSampleRate: 44100 | 48000;
  defaultBitDepth: WavBitDepth;
  defaultBpm: number;
  defaultCountInBars: 0 | 1 | 2;
  defaultSnapEnabled: boolean;
  defaultKeyRoot: number;
  defaultScale: ScaleId;
  defaultRetuneSpeedMs: number;
  defaultHumanize: number;
  defaultAutoTuneMix: number;
  autoSaveEnabled: boolean;
}

export interface ExportOptions {
  bitDepth: WavBitDepth;
  sampleRate: number;
  rangeMode: 'full' | 'loop';
  includeInstrumental: boolean;
  includeRawVocals: boolean;
  includeTunedVocals: boolean;
  includeMixdown: boolean;
  selectedTrackIds: string[];
  normalizeMode: 'unity' | 'normalize-1db';
  limiterOnMixdown: boolean;
}

export interface ExportedStemResult {
  filename: string;
  label: string;
  category: 'instrumental' | 'raw' | 'tuned' | 'mixdown';
  blob: Blob;
  url: string;
  sizeBytes: number;
  durationSec: number;
  sampleRate: number;
  bitDepth: WavBitDepth;
  peakDb: number;
  rmsDb: number;
}
