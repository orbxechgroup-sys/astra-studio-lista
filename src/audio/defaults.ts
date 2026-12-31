import type {
  AppSettings,
  AudioSettings,
  AutoTuneSettings,
  ChannelStripSettings,
  SleeveColorId,
  StudioFolder,
  StudioProject,
  StudioTrack,
} from '../types/studio';
import { buildScaleMask } from './pitchMath';

export const TRACK_COLORS = [
  '#2563eb', // Instrumental cobalt
  '#ea582b', // Lead vocal coral
  '#0d9488', // Double teal
  '#d97706', // Ad-libs amber
  '#475569', // Harmony slate
  '#be123c', // Backing rose
];

export const SLEEVE_THEMES: Record<
  SleeveColorId,
  { label: string; bg: string; front: string; glow: string; accent: string }
> = {
  coral: {
    label: 'Tangerine',
    bg: '#f6d4c3',
    front: 'rgba(234, 98, 53, 0.72)',
    glow: '#ea582b',
    accent: '#c2410c',
  },
  cobalt: {
    label: 'Cobalt',
    bg: '#c7d7f7',
    front: 'rgba(59, 108, 224, 0.74)',
    glow: '#2563eb',
    accent: '#1d4ed8',
  },
  sky: {
    label: 'Cerulean',
    bg: '#c8e8f8',
    front: 'rgba(34, 155, 224, 0.72)',
    glow: '#0ea5e9',
    accent: '#0369a1',
  },
  amber: {
    label: 'Honey',
    bg: '#f7e5bc',
    front: 'rgba(224, 162, 42, 0.76)',
    glow: '#d97706',
    accent: '#b45309',
  },
  sage: {
    label: 'Mint',
    bg: '#c9e8d7',
    front: 'rgba(42, 168, 109, 0.7)',
    glow: '#10b981',
    accent: '#047857',
  },
  slate: {
    label: 'Graphite',
    bg: '#d7dde6',
    front: 'rgba(71, 85, 105, 0.74)',
    glow: '#475569',
    accent: '#334155',
  },
  rose: {
    label: 'Rose',
    bg: '#f2d0d8',
    front: 'rgba(212, 82, 118, 0.7)',
    glow: '#e11d48',
    accent: '#be123c',
  },
};

export const SLEEVE_COLOR_KEYS = Object.keys(SLEEVE_THEMES) as SleeveColorId[];

export function createDefaultAutoTune(
  keyRoot = 9,
  scale: AutoTuneSettings['scale'] = 'minor',
  overrides?: Partial<AutoTuneSettings>
): AutoTuneSettings {
  return {
    enabled: true,
    keyRoot,
    scale,
    enabledNotes: buildScaleMask(keyRoot, scale),
    retuneSpeedMs: 18,
    humanize: 20,
    mix: 100,
    ...overrides,
  };
}

export function createDefaultChannelStrip(kind: StudioTrack['kind']): ChannelStripSettings {
  if (kind === 'instrumental') {
    return {
      inputGainDb: 0,
      highPassEnabled: false,
      highPassHz: 30,
      eqLowDb: 0,
      eqMidDb: 0,
      eqHighDb: 0,
      compAmount: 0,
      gateThresholdDb: -72,
      reverbMix: 0,
      reverbSize: 35,
      delayMix: 0,
      delayDivision: 0.5,
      delayFeedback: 25,
    };
  }
  return {
    inputGainDb: 0,
    highPassEnabled: true,
    highPassHz: 85,
    eqLowDb: 0,
    eqMidDb: 0,
    eqHighDb: 0,
    compAmount: 25,
    gateThresholdDb: -72,
    reverbMix: 10,
    reverbSize: 40,
    delayMix: 0,
    delayDivision: 0.5,
    delayFeedback: 28,
  };
}

export function createTrack(
  kind: StudioTrack['kind'],
  name: string,
  colorIndex: number,
  options?: Partial<StudioTrack>,
  settings?: AppSettings
): StudioTrack {
  const keyRoot = settings?.defaultKeyRoot ?? 9;
  const scale = settings?.defaultScale ?? 'minor';
  return {
    id: generateId(kind === 'instrumental' ? 'inst' : 'vox'),
    name,
    kind,
    color: TRACK_COLORS[colorIndex % TRACK_COLORS.length],
    volumeDb: kind === 'instrumental' ? -2.0 : 0.0,
    pan: 0,
    muted: false,
    solo: false,
    armed: kind === 'vocal' && colorIndex === 1,
    monitor: false,
    autoTune:
      kind === 'vocal'
        ? createDefaultAutoTune(keyRoot, scale, {
            retuneSpeedMs: settings?.defaultRetuneSpeedMs ?? 18,
            humanize: settings?.defaultHumanize ?? 20,
            mix: settings?.defaultAutoTuneMix ?? 100,
          })
        : { ...createDefaultAutoTune(0, 'chromatic'), enabled: false },
    channel: createDefaultChannelStrip(kind),
    clips: [],
    ...options,
  };
}

export function createNewProject(
  overrides?: Partial<StudioProject>,
  settings?: AppSettings
): StudioProject {
  const inst = createTrack(
    'instrumental',
    'Instrumental',
    0,
    { armed: false, monitor: false },
    settings
  );
  const lead = createTrack(
    'vocal',
    'Lead Vocal',
    1,
    { armed: true, monitor: false },
    settings
  );
  const doubles = createTrack(
    'vocal',
    'Doubles / Ad-libs',
    2,
    { armed: false, monitor: false, volumeDb: -2.5 },
    settings
  );

  const now = Date.now();
  return {
    id: generateId('proj'),
    name: 'Untitled Session',
    folderId: null,
    sleeveColor: 'coral',
    favorite: false,
    archived: false,
    bpm: settings?.defaultBpm ?? 96,
    timeSignatureNumerator: 4,
    timeSignatureDenominator: 4,
    sampleRate: settings?.defaultSampleRate ?? 48000,
    metronomeEnabled: false,
    countInBars: settings?.defaultCountInBars ?? 1,
    snapEnabled: settings?.defaultSnapEnabled ?? true,
    loop: {
      enabled: false,
      start: 0,
      end: 20,
    },
    tracks: [inst, lead, doubles],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export function createNewFolder(name: string, color: SleeveColorId = 'slate'): StudioFolder {
  const now = Date.now();
  return {
    id: generateId('fld'),
    name: name.trim() || 'New Folder',
    color,
    createdAt: now,
    updatedAt: now,
  };
}

export function createDefaultAudioSettings(): AudioSettings {
  return {
    inputDeviceId: '',
    latencyCompensationMs: 0,
    rawStudioMicMode: true,
    monoCapture: true,
  };
}

export function createDefaultAppSettings(): AppSettings {
  return {
    ...createDefaultAudioSettings(),
    defaultSampleRate: 48000,
    defaultBitDepth: 24,
    defaultBpm: 96,
    defaultCountInBars: 1,
    defaultSnapEnabled: true,
    defaultKeyRoot: 9, // A
    defaultScale: 'minor',
    defaultRetuneSpeedMs: 18,
    defaultHumanize: 20,
    defaultAutoTuneMix: 100,
    autoSaveEnabled: true,
  };
}

export function generateId(prefix = 'id'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}
