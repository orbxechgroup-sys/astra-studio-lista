import type {
  ExportedStemResult,
  ExportOptions,
  StudioProject,
  StudioTrack,
} from '../types/studio';
import { dbToGain } from './pitchMath';
import { processBufferWithAutotuneAsync } from './offlineAutotune';
import { renderMelodyneBufferAsync } from './melodyneEngine';
import {
  analyzeAudioBuffer,
  applySafetyLimiterInPlace,
  encodeAudioBufferToWav,
  normalizeBufferInPlace,
} from './wavEncoder';

export function getProjectDuration(project: StudioProject): number {
  let maxEnd = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const end = clip.startTime + clip.duration;
      if (end > maxEnd) maxEnd = end;
    }
  }
  return maxEnd;
}

function sanitizeFileName(name: string): string {
  return (
    name
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'track'
  );
}

/**
 * Offline studio Noise Gate matching the real-time SonexGateProcessor worklet.
 */
function applyNoiseGateInPlace(buffer: AudioBuffer, thresholdDb: number): AudioBuffer {
  if (thresholdDb <= -71.5) return buffer;
  const sr = buffer.sampleRate;
  const numCh = buffer.numberOfChannels;
  const numFrames = buffer.length;

  const out = new AudioBuffer({ numberOfChannels: numCh, length: numFrames, sampleRate: sr });
  const srcChannels: Float32Array[] = [];
  const dstChannels: Float32Array[] = [];
  for (let c = 0; c < numCh; c++) {
    srcChannels.push(buffer.getChannelData(c));
    dstChannels.push(out.getChannelData(c));
  }

  const openThresh = Math.pow(10, thresholdDb / 20);
  const closeThresh = openThresh * 0.63;
  const envAttack = Math.exp(-1 / (0.003 * sr));
  const envRelease = Math.exp(-1 / (0.06 * sr));
  const attackCoeff = Math.exp(-1 / (0.004 * sr));
  const releaseCoeff = Math.exp(-1 / (0.095 * sr));
  const holdDuration = Math.round(0.08 * sr);

  let env = 0;
  let gateGain = 1;
  let holdSamples = 0;

  for (let i = 0; i < numFrames; i++) {
    let det = 0;
    for (let c = 0; c < numCh; c++) {
      const a = Math.abs(srcChannels[c][i]);
      if (a > det) det = a;
    }

    if (det > env) env = envAttack * env + (1 - envAttack) * det;
    else env = envRelease * env + (1 - envRelease) * det;

    if (env >= openThresh) holdSamples = holdDuration;
    else if (holdSamples > 0) holdSamples--;

    const target = env >= closeThresh || holdSamples > 0 ? 1.0 : 0.0;
    if (target > gateGain) gateGain = attackCoeff * gateGain + (1 - attackCoeff) * target;
    else gateGain = releaseCoeff * gateGain + (1 - releaseCoeff) * target;

    for (let c = 0; c < numCh; c++) {
      dstChannels[c][i] = srcChannels[c][i] * gateGain;
    }
  }

  return out;
}

function createStudioReverbImpulse(ctx: BaseAudioContext, sizePercent: number): AudioBuffer {
  const duration = 0.6 + (sizePercent / 100) * 2.4;
  const decay = 2.0 + (1 - sizePercent / 100) * 2.2;
  const length = Math.max(100, Math.floor(ctx.sampleRate * duration));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    // Deterministic seeded PRNG so exported stems match identically
    let seed = 1337 + ch * 7919;
    for (let i = 0; i < length; i++) {
      seed = (seed * 16807) % 2147483647;
      const noise = seed / 1073741823.5 - 1;
      const env = Math.pow(1 - i / length, decay);
      const pre = i < ctx.sampleRate * 0.015 ? i / (ctx.sampleRate * 0.015) : 1;
      data[i] = noise * env * pre;
    }
  }
  return buffer;
}

async function scheduleTrackClips(
  ctx: OfflineAudioContext,
  track: StudioTrack,
  buffers: Map<string, AudioBuffer>,
  processedCache: Map<string, AudioBuffer>,
  rangeStart: number,
  rangeEnd: number,
  destination: AudioNode,
  applyAutotune: boolean,
  applyChannelStrip: boolean,
  bpm: number
): Promise<boolean> {
  const activeClips = track.clips.filter(
    (c) =>
      buffers.has(c.bufferId) &&
      c.startTime + c.duration > rangeStart &&
      c.startTime < rangeEnd
  );
  if (activeClips.length === 0) return false;

  const trackInput = ctx.createGain();
  trackInput.gain.value = 1;

  let currentNode: AudioNode = trackInput;

  if (applyChannelStrip) {
    const ch = track.channel;

    // Input Trim Gain
    const trim = ctx.createGain();
    trim.gain.value = dbToGain(ch.inputGainDb);
    currentNode.connect(trim);
    currentNode = trim;

    // High-pass low-cut filter
    if (ch.highPassEnabled) {
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = ch.highPassHz;
      hp.Q.value = 0.707;
      currentNode.connect(hp);
      currentNode = hp;
    }

    // 3-band transparent EQ
    if (Math.abs(ch.eqLowDb) > 0.05) {
      const low = ctx.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 160;
      low.gain.value = ch.eqLowDb;
      currentNode.connect(low);
      currentNode = low;
    }
    if (Math.abs(ch.eqMidDb) > 0.05) {
      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 2600;
      mid.Q.value = 0.9;
      mid.gain.value = ch.eqMidDb;
      currentNode.connect(mid);
      currentNode = mid;
    }
    if (Math.abs(ch.eqHighDb) > 0.05) {
      const high = ctx.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = 8500;
      high.gain.value = ch.eqHighDb;
      currentNode.connect(high);
      currentNode = high;
    }

    // Compressor
    if (ch.compAmount > 0.5) {
      const comp = ctx.createDynamicsCompressor();
      const amt = ch.compAmount / 100;
      comp.threshold.value = -8 - amt * 26;
      comp.knee.value = 12;
      comp.ratio.value = 1.8 + amt * 5.2;
      comp.attack.value = 0.006;
      comp.release.value = 0.11;
      const makeup = ctx.createGain();
      makeup.gain.value = dbToGain(amt * 4.5);
      currentNode.connect(comp);
      comp.connect(makeup);
      currentNode = makeup;
    }
  }

  // Output fader & pan (post-fader sends match real-time SonexAudioEngine!)
  const fader = ctx.createGain();
  fader.gain.value = dbToGain(track.volumeDb);
  const panner = ctx.createStereoPanner();
  panner.pan.value = track.pan;

  currentNode.connect(fader);
  fader.connect(panner);
  panner.connect(destination);

  // Post-fader Send FX (only when processed)
  if (applyChannelStrip) {
    const ch = track.channel;
    if (ch.reverbMix > 0.5) {
      const rev = ctx.createConvolver();
      rev.buffer = createStudioReverbImpulse(ctx, ch.reverbSize);
      const revGain = ctx.createGain();
      revGain.gain.value = (ch.reverbMix / 100) * 0.65;
      fader.connect(rev);
      rev.connect(revGain);
      revGain.connect(panner);
    }

    if (ch.delayMix > 0.5) {
      const delaySec = Math.max(0.05, Math.min(1.5, (60 / bpm) * ch.delayDivision));
      const delay = ctx.createDelay(2.0);
      delay.delayTime.value = delaySec;
      const fb = ctx.createGain();
      fb.gain.value = Math.min(0.75, ch.delayFeedback / 100);
      const dFilter = ctx.createBiquadFilter();
      dFilter.type = 'lowpass';
      dFilter.frequency.value = 3200;
      const dMix = ctx.createGain();
      dMix.gain.value = (ch.delayMix / 100) * 0.55;

      fader.connect(delay);
      delay.connect(dFilter);
      dFilter.connect(fb);
      fb.connect(delay);
      dFilter.connect(dMix);
      dMix.connect(panner);
    }
  }

  for (const clip of activeClips) {
    const rawBuf = buffers.get(clip.bufferId);
    if (!rawBuf) continue;

    // Cache melodyne + gate + autotune buffers so Mixdown reuses Tuned Vocal stems (2x faster export!)
    let processedBuf = rawBuf;
    const hasMelodyne = Boolean(
      applyAutotune &&
        track.kind === 'vocal' &&
        clip.melodyne?.enabled &&
        clip.melodyne.notes.length > 0
    );
    const needsGate = applyChannelStrip && track.kind === 'vocal' && (track.channel.gateThresholdDb ?? -72) > -71.5;
    const needsTune = applyAutotune && track.kind === 'vocal' && track.autoTune.enabled;

    if (hasMelodyne || needsGate || needsTune) {
      const cacheKey = [
        clip.bufferId,
        hasMelodyne ? `m${clip.id}_${clip.melodyne!.revision}` : 'm0',
        needsGate ? `g${track.channel.gateThresholdDb}` : 'g0',
        needsTune
          ? `t${track.autoTune.retuneSpeedMs}_${track.autoTune.humanize}_${track.autoTune.mix}_${track.autoTune.transposeSemitones ?? 0}_${track.autoTune.enabledNotes.map((b) => (b ? 1 : 0)).join('')}`
          : 't0',
      ].join('|');

      const cached = processedCache.get(cacheKey);
      if (cached) {
        processedBuf = cached;
      } else {
        if (hasMelodyne && clip.melodyne) {
          processedBuf = await renderMelodyneBufferAsync(processedBuf, clip.melodyne);
        }
        if (needsGate) {
          processedBuf = applyNoiseGateInPlace(processedBuf, track.channel.gateThresholdDb);
        }
        if (needsTune) {
          processedBuf = await processBufferWithAutotuneAsync(processedBuf, track.autoTune);
        }
        processedCache.set(cacheKey, processedBuf);
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = processedBuf;

    const clipGain = ctx.createGain();
    const baseGain = clip.gain;

    const relStart = clip.startTime - rangeStart;
    const when = Math.max(0, relStart);
    const clipTrimFront = Math.max(0, rangeStart - clip.startTime);
    const bufferOffset = clip.offset + clipTrimFront;
    const maxPlayable = Math.min(
      clip.duration - clipTrimFront,
      rangeEnd - Math.max(rangeStart, clip.startTime)
    );

    if (maxPlayable <= 0.001 || bufferOffset >= processedBuf.duration) continue;

    const fadeIn = Math.min(clip.fadeIn, maxPlayable * 0.45);
    const fadeOut = Math.min(clip.fadeOut, maxPlayable * 0.45);

    if (fadeIn > 0.002 && clipTrimFront < fadeIn) {
      const remainingFadeIn = Math.max(0.001, fadeIn - clipTrimFront);
      const startLevel = Math.max(0.0001, (clipTrimFront / fadeIn) * baseGain);
      clipGain.gain.setValueAtTime(startLevel, when);
      clipGain.gain.linearRampToValueAtTime(baseGain, when + remainingFadeIn);
    } else {
      clipGain.gain.setValueAtTime(baseGain, when);
    }

    if (fadeOut > 0.002) {
      const fadeStart = Math.max(when + 0.001, Math.min(when + maxPlayable - 0.001, when + maxPlayable - fadeOut));
      clipGain.gain.setValueAtTime(baseGain, fadeStart);
      clipGain.gain.linearRampToValueAtTime(0.0001, when + maxPlayable);
    }

    src.connect(clipGain);
    clipGain.connect(trackInput);
    src.start(when, bufferOffset, maxPlayable);
  }

  return true;
}

export async function renderStudioStems(
  project: StudioProject,
  buffers: Map<string, AudioBuffer>,
  options: ExportOptions,
  onProgress?: (label: string, fraction: number) => void
): Promise<ExportedStemResult[]> {
  const fullDur = getProjectDuration(project);
  const rangeStart =
    options.rangeMode === 'loop' && project.loop.end > project.loop.start
      ? project.loop.start
      : 0;
  const rangeEnd =
    options.rangeMode === 'loop' && project.loop.end > project.loop.start
      ? project.loop.end
      : Math.max(1, fullDur);

  const durationSec = Math.max(0.5, rangeEnd - rangeStart);
  const sampleRate = options.sampleRate || project.sampleRate || 48000;
  const numFrames = Math.ceil(durationSec * sampleRate);
  const prefix = sanitizeFileName(project.name);
  const processedCache = new Map<string, AudioBuffer>();

  type Task = {
    label: string;
    filename: string;
    category: ExportedStemResult['category'];
    render: () => Promise<AudioBuffer>;
    isMixdown?: boolean;
  };

  const tasks: Task[] = [];

  for (const track of project.tracks) {
    if (!options.selectedTrackIds.includes(track.id)) continue;
    const hasClips = track.clips.some(
      (c) =>
        buffers.has(c.bufferId) &&
        c.startTime + c.duration > rangeStart &&
        c.startTime < rangeEnd
    );
    if (!hasClips) continue;

    const trackSlug = sanitizeFileName(track.name);

    if (track.kind === 'instrumental' && options.includeInstrumental) {
      tasks.push({
        label: `${track.name} (Instrumental Stem)`,
        filename: `${prefix}_${trackSlug}_Instrumental_${options.bitDepth}bit.wav`,
        category: 'instrumental',
        render: async () => {
          const ctx = new OfflineAudioContext(2, numFrames, sampleRate);
          const stemTrack: StudioTrack = { ...track, volumeDb: 0, pan: 0 };
          await scheduleTrackClips(
            ctx,
            stemTrack,
            buffers,
            processedCache,
            rangeStart,
            rangeEnd,
            ctx.destination,
            false,
            false,
            project.bpm
          );
          return ctx.startRendering();
        },
      });
    }

    if (track.kind === 'vocal') {
      if (options.includeRawVocals) {
        tasks.push({
          label: `${track.name} (Raw Dry Vocal)`,
          filename: `${prefix}_${trackSlug}_RAW_${options.bitDepth}bit.wav`,
          category: 'raw',
          render: async () => {
            const ctx = new OfflineAudioContext(2, numFrames, sampleRate);
            const rawTrack: StudioTrack = { ...track, volumeDb: 0, pan: 0 };
            await scheduleTrackClips(
              ctx,
              rawTrack,
              buffers,
              processedCache,
              rangeStart,
              rangeEnd,
              ctx.destination,
              false,
              false,
              project.bpm
            );
            return ctx.startRendering();
          },
        });
      }

      if (options.includeTunedVocals) {
        tasks.push({
          label: `${track.name} (Auto-Tune + Studio Chain)`,
          filename: `${prefix}_${trackSlug}_TUNED_${options.bitDepth}bit.wav`,
          category: 'tuned',
          render: async () => {
            const ctx = new OfflineAudioContext(2, numFrames, sampleRate);
            const tunedTrack: StudioTrack = { ...track, volumeDb: 0, pan: track.pan };
            await scheduleTrackClips(
              ctx,
              tunedTrack,
              buffers,
              processedCache,
              rangeStart,
              rangeEnd,
              ctx.destination,
              true,
              true,
              project.bpm
            );
            return ctx.startRendering();
          },
        });
      }
    }
  }

  if (options.includeMixdown) {
    tasks.push({
      label: 'Full Mixdown (Stereo Master)',
      filename: `${prefix}_MIXDOWN_${options.bitDepth}bit.wav`,
      category: 'mixdown',
      isMixdown: true,
      render: async () => {
        const ctx = new OfflineAudioContext(2, numFrames, sampleRate);
        const masterBus = ctx.createGain();
        masterBus.gain.value = dbToGain(project.masterVolumeDb ?? 0);
        masterBus.connect(ctx.destination);

        const anySolo = project.tracks.some((t) => t.solo);
        for (const track of project.tracks) {
          if (track.muted) continue;
          if (anySolo && !track.solo) continue;
          await scheduleTrackClips(
            ctx,
            track,
            buffers,
            processedCache,
            rangeStart,
            rangeEnd,
            masterBus,
            track.kind === 'vocal',
            track.kind === 'vocal',
            project.bpm
          );
        }
        return ctx.startRendering();
      },
    });
  }

  const results: ExportedStemResult[] = [];
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    onProgress?.(`Rendering ${task.label}…`, i / Math.max(1, tasks.length));
    await new Promise((r) => setTimeout(r, 15));

    const rendered = await task.render();

    if (options.normalizeMode === 'normalize-1db') {
      normalizeBufferInPlace(rendered, -1.0);
    }
    if (task.isMixdown && options.limiterOnMixdown) {
      applySafetyLimiterInPlace(rendered, -0.5);
    }

    const stats = analyzeAudioBuffer(rendered);
    const wavBlob = encodeAudioBufferToWav(rendered, options.bitDepth);
    const url = URL.createObjectURL(wavBlob);

    results.push({
      filename: task.filename,
      label: task.label,
      category: task.category,
      blob: wavBlob,
      url,
      sizeBytes: wavBlob.size,
      durationSec: rendered.duration,
      sampleRate: rendered.sampleRate,
      bitDepth: options.bitDepth,
      peakDb: stats.peakDb,
      rmsDb: stats.rmsDb,
    });
  }

  onProgress?.('Export complete', 1);
  return results;
}

export async function bundleStemsAsZip(
  projectName: string,
  stems: ExportedStemResult[]
): Promise<{ blob: Blob; filename: string }> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const folderName = `${sanitizeFileName(projectName)}_Sonex_Stems`;
  const folder = zip.folder(folderName) ?? zip;
  for (const stem of stems) {
    folder.file(stem.filename, stem.blob);
  }
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
  return {
    blob,
    filename: `${folderName}.zip`,
  };
}
