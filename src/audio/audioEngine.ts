import type {
  AudioClip,
  AudioSettings,
  PitchTelemetry,
  StudioProject,
  StudioTrack,
  TrackMeterLevel,
} from '../types/studio';
import { dbToGain } from './pitchMath';
import { generateId } from './defaults';
import { saveAudioBufferToDb } from '../storage/sessionDb';
import autotuneWorkletCode from './worklets/autotune-processor.js?raw';
import recorderWorkletCode from './worklets/recorder-processor.js?raw';
import gateWorkletCode from './worklets/gate-processor.js?raw';

interface TrackGraph {
  input: GainNode;
  trim: GainNode;
  gate: AudioWorkletNode | null;
  highPass: BiquadFilterNode;
  eqLow: BiquadFilterNode;
  eqMid: BiquadFilterNode;
  eqHigh: BiquadFilterNode;
  compressor: DynamicsCompressorNode;
  compMakeup: GainNode;
  autotune: AudioWorkletNode | null;
  reverbSend: GainNode;
  reverb: ConvolverNode;
  reverbReturn: GainNode;
  delaySend: GainNode;
  delay: DelayNode;
  delayFilter: BiquadFilterNode;
  delayFeedback: GainNode;
  delayReturn: GainNode;
  fader: GainNode;
  panner: StereoPannerNode;
  analyser: AnalyserNode;
  lastReverbSize: number;
  lastScaleKey: string;
  clippedAt: number;
}

interface ActiveSource {
  node: AudioBufferSourceNode;
  gain: GainNode;
  trackId: string;
}

export interface LiveRecordingState {
  trackId: string;
  startTime: number;
  currentDuration: number;
  livePeaks: number[];
  revision: number;
}

export class SonexAudioEngine {
  private ctx: AudioContext | null = null;
  private workletsLoaded = false;
  private masterGain: GainNode | null = null;
  private masterLimiter: DynamicsCompressorNode | null = null;
  private masterSplitter: ChannelSplitterNode | null = null;
  private masterAnalyserL: AnalyserNode | null = null;
  private masterAnalyserR: AnalyserNode | null = null;
  private masterClippedAt = 0;
  private masterLimiterBypassed = false;

  private trackGraphs = new Map<string, TrackGraph>();
  private buffers = new Map<string, AudioBuffer>();
  private melodyneBuffers = new Map<string, { revision: number; buffer: AudioBuffer }>();
  private impulseCache = new Map<number, AudioBuffer>();
  private activeSources: ActiveSource[] = [];

  // Mic & recording
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micMonitorGain: GainNode | null = null;
  private recorderNode: AudioWorkletNode | null = null;
  private scriptFallback: ScriptProcessorNode | null = null;
  private recorderSilentSink: GainNode | null = null;
  private currentInputDeviceId = '';
  private currentRawMode = true;
  private currentMonoMode = true;

  // Live capture state
  private isRecordingFlag = false;
  private recTrackId: string | null = null;
  private recStartTime = 0;
  private recChunksL: Float32Array[] = [];
  private recChunksR: Float32Array[] = [];
  private recTotalSamples = 0;
  private livePeaks: number[] = [];
  private peakAccumMax = 0;
  private peakAccumCount = 0;
  private samplesPerPeak = 1024;
  private recSampleRate = 48000;
  private lastLiveEmitMs = 0;
  private liveRecRevision = 0;

  // Transport state
  private isPlayingFlag = false;
  private transportAnchorCtxTime = 0;
  private transportAnchorOffset = 0;
  private currentProject: StudioProject | null = null;
  private metronomeTimer: number | null = null;
  private nextBeatTime = 0;
  private nextBeatIndex = 0;
  private countInAbort = false;

  // Callbacks
  private telemetryListener: ((t: PitchTelemetry) => void) | null = null;
  private liveRecListener: ((state: LiveRecordingState | null) => void) | null = null;
  private transportEndListener: (() => void) | null = null;

  // Reusable meter scratch buffers
  private meterBuf = new Float32Array(512);

  public setTelemetryListener(fn: ((t: PitchTelemetry) => void) | null): void {
    this.telemetryListener = fn;
  }

  public setLiveRecordingListener(fn: ((state: LiveRecordingState | null) => void) | null): void {
    this.liveRecListener = fn;
  }

  public setTransportEndListener(fn: (() => void) | null): void {
    this.transportEndListener = fn;
  }

  public getMeasuredLatencyMs(): number {
    if (!this.ctx) return 0;
    const base = typeof this.ctx.baseLatency === 'number' ? this.ctx.baseLatency : 0;
    const out =
      typeof (this.ctx as AudioContext & { outputLatency?: number }).outputLatency === 'number'
        ? (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0
        : 0;
    return Math.round((base + out) * 1000);
  }

  public resetMasterClip(): void {
    this.masterClippedAt = 0;
  }

  public async ensureContext(preferredSampleRate = 48000): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      try {
        this.ctx = new AudioCtx({
          sampleRate: preferredSampleRate,
          latencyHint: 'interactive',
        });
      } catch {
        this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      }

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 1.0;

      // Master brickwall safety limiter
      this.masterLimiter = this.ctx.createDynamicsCompressor();
      this.masterLimiter.threshold.value = -0.8;
      this.masterLimiter.knee.value = 0;
      this.masterLimiter.ratio.value = 20;
      this.masterLimiter.attack.value = 0.001;
      this.masterLimiter.release.value = 0.08;

      this.masterSplitter = this.ctx.createChannelSplitter(2);
      this.masterAnalyserL = this.ctx.createAnalyser();
      this.masterAnalyserR = this.ctx.createAnalyser();
      this.masterAnalyserL.fftSize = 512;
      this.masterAnalyserR.fftSize = 512;

      this.masterGain.connect(this.masterLimiter);
      this.masterLimiter.connect(this.ctx.destination);
      this.masterLimiter.connect(this.masterSplitter);
      this.masterSplitter.connect(this.masterAnalyserL, 0);
      this.masterSplitter.connect(this.masterAnalyserR, 1);

      this.recSampleRate = this.ctx.sampleRate;
      this.samplesPerPeak = Math.max(256, Math.round(this.ctx.sampleRate / 45));
    }

    if (this.ctx.state !== 'running') {
      await this.ctx.resume().catch(() => {});
    }

    if (!this.workletsLoaded && this.ctx.audioWorklet) {
      try {
        const atUrl = URL.createObjectURL(
          new Blob([autotuneWorkletCode], { type: 'application/javascript' })
        );
        const recUrl = URL.createObjectURL(
          new Blob([recorderWorkletCode], { type: 'application/javascript' })
        );
        const gateUrl = URL.createObjectURL(
          new Blob([gateWorkletCode], { type: 'application/javascript' })
        );
        await Promise.all([
          this.ctx.audioWorklet.addModule(atUrl),
          this.ctx.audioWorklet.addModule(recUrl),
          this.ctx.audioWorklet.addModule(gateUrl),
        ]);
        URL.revokeObjectURL(atUrl);
        URL.revokeObjectURL(recUrl);
        URL.revokeObjectURL(gateUrl);
        this.workletsLoaded = true;
      } catch (err) {
        console.warn('Sonex: AudioWorklet failed to load, continuing with fallback', err);
      }
    }

    return this.ctx;
  }

  public unlockAudio(): void {
    if (this.ctx && this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => {});
    }
  }

  public getSampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  public getBuffer(bufferId: string): AudioBuffer | undefined {
    return this.buffers.get(bufferId);
  }

  public getBuffersMap(): Map<string, AudioBuffer> {
    return this.buffers;
  }

  public setBuffer(bufferId: string, buffer: AudioBuffer): void {
    this.buffers.set(bufferId, buffer);
  }

  public deleteBuffer(bufferId: string): void {
    this.buffers.delete(bufferId);
  }

  public setMelodyneBuffer(clipId: string, revision: number, buffer: AudioBuffer): void {
    this.melodyneBuffers.set(clipId, { revision, buffer });
  }

  public clearMelodyneBuffer(clipId: string): void {
    this.melodyneBuffers.delete(clipId);
  }

  public getEffectiveClipBuffer(clip: AudioClip): AudioBuffer | undefined {
    if (clip.melodyne?.enabled && clip.melodyne.notes.length > 0) {
      const cached = this.melodyneBuffers.get(clip.id);
      if (cached && cached.revision === clip.melodyne.revision) {
        return cached.buffer;
      }
    }
    return this.buffers.get(clip.bufferId);
  }

  public async decodeAudioFile(file: File): Promise<AudioBuffer> {
    const ctx = await this.ensureContext();
    const arrayBuffer = await file.arrayBuffer();
    return ctx.decodeAudioData(arrayBuffer);
  }

  public async listInputDevices(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'audioinput');
  }

  public async ensureMicrophone(settings: AudioSettings): Promise<MediaStream> {
    const ctx = await this.ensureContext();

    const needsReconnect =
      !this.micStream ||
      !this.micStream.active ||
      this.currentInputDeviceId !== settings.inputDeviceId ||
      this.currentRawMode !== settings.rawStudioMicMode ||
      this.currentMonoMode !== settings.monoCapture;

    if (!needsReconnect && this.micStream) {
      return this.micStream;
    }

    this.releaseMicrophone();

    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: !settings.rawStudioMicMode,
      noiseSuppression: !settings.rawStudioMicMode,
      autoGainControl: !settings.rawStudioMicMode,
      channelCount: settings.monoCapture ? 1 : 2,
      sampleRate: { ideal: ctx.sampleRate },
    };
    if (settings.inputDeviceId) {
      audioConstraints.deviceId = { exact: settings.inputDeviceId };
    }

    const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    this.micStream = stream;
    this.currentInputDeviceId = settings.inputDeviceId;
    this.currentRawMode = settings.rawStudioMicMode;
    this.currentMonoMode = settings.monoCapture;

    this.micSource = ctx.createMediaStreamSource(stream);
    this.micAnalyser = ctx.createAnalyser();
    this.micAnalyser.fftSize = 512;
    this.micSource.connect(this.micAnalyser);

    this.micMonitorGain = ctx.createGain();
    this.micMonitorGain.gain.value = 1;
    this.micSource.connect(this.micMonitorGain);

    // Silent sink keeps AudioWorklet / ScriptProcessor pulling samples without leaking dry mic to speakers
    this.recorderSilentSink = ctx.createGain();
    this.recorderSilentSink.gain.value = 0;
    this.recorderSilentSink.connect(ctx.destination);

    if (this.workletsLoaded && ctx.audioWorklet) {
      try {
        this.recorderNode = new AudioWorkletNode(ctx, 'sonex-recorder-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        });
        this.recorderNode.port.onmessage = (event) => {
          const msg = event.data;
          if (msg && msg.type === 'chunk') {
            this.handleRecorderChunk(msg.left, msg.right);
          }
        };
        this.micSource.connect(this.recorderNode);
        this.recorderNode.connect(this.recorderSilentSink);
      } catch (err) {
        console.warn('Sonex: falling back to ScriptProcessor recorder', err);
        this.setupScriptFallback(ctx);
      }
    } else {
      this.setupScriptFallback(ctx);
    }

    this.updateMonitorRouting();
    return stream;
  }

  private setupScriptFallback(ctx: AudioContext): void {
    if (!this.micSource || !this.recorderSilentSink) return;
    const proc = ctx.createScriptProcessor(2048, 2, 1);
    proc.onaudioprocess = (ev) => {
      if (!this.isRecordingFlag) return;
      const inL = ev.inputBuffer.getChannelData(0);
      const inR = ev.inputBuffer.numberOfChannels > 1 ? ev.inputBuffer.getChannelData(1) : null;
      this.handleRecorderChunk(new Float32Array(inL), inR ? new Float32Array(inR) : undefined);
    };
    this.micSource.connect(proc);
    proc.connect(this.recorderSilentSink);
    this.scriptFallback = proc;
  }

  public releaseMicrophone(): void {
    if (this.recorderNode) {
      this.recorderNode.port.close();
      this.recorderNode.disconnect();
      this.recorderNode = null;
    }
    if (this.scriptFallback) {
      this.scriptFallback.disconnect();
      this.scriptFallback = null;
    }
    if (this.micMonitorGain) {
      this.micMonitorGain.disconnect();
      this.micMonitorGain = null;
    }
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    if (this.micAnalyser) {
      this.micAnalyser.disconnect();
      this.micAnalyser = null;
    }
    if (this.recorderSilentSink) {
      this.recorderSilentSink.disconnect();
      this.recorderSilentSink = null;
    }
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) {
        t.stop();
      }
      this.micStream = null;
    }
  }

  public isMicActive(): boolean {
    return Boolean(this.micStream && this.micStream.active);
  }

  private handleRecorderChunk(left: Float32Array, right?: Float32Array): void {
    if (!this.isRecordingFlag) return;

    this.recChunksL.push(left);
    if (right && !this.currentMonoMode) {
      this.recChunksR.push(right);
    }
    this.recTotalSamples += left.length;

    // Accumulate live waveform peak points (~45 pts/sec)
    for (let i = 0; i < left.length; i++) {
      const a = Math.abs(left[i]);
      if (a > this.peakAccumMax) this.peakAccumMax = a;
      this.peakAccumCount++;
      if (this.peakAccumCount >= this.samplesPerPeak) {
        this.livePeaks.push(this.peakAccumMax);
        this.peakAccumMax = 0;
        this.peakAccumCount = 0;
      }
    }

    // Throttle React state updates to ~30 fps instead of 375 Hz render quanta!
    const now = performance.now();
    if (this.recTrackId && this.liveRecListener && now - this.lastLiveEmitMs >= 33) {
      this.lastLiveEmitMs = now;
      this.liveRecRevision++;
      this.liveRecListener({
        trackId: this.recTrackId,
        startTime: this.recStartTime,
        currentDuration: this.recTotalSamples / this.recSampleRate,
        livePeaks: this.livePeaks,
        revision: this.liveRecRevision,
      });
    }
  }

  public syncProject(project: StudioProject): void {
    this.currentProject = project;
    if (!this.ctx || !this.masterGain) return;

    const now = this.ctx.currentTime;

    // Master bus fader & limiter toggle
    const masterDb = project.masterVolumeDb ?? 0;
    this.masterGain.gain.setTargetAtTime(dbToGain(masterDb), now, 0.015);
    const limiterOn = project.masterLimiterEnabled !== false;
    if (this.masterLimiter && this.masterLimiterBypassed !== !limiterOn) {
      this.masterLimiterBypassed = !limiterOn;
      this.masterLimiter.threshold.setTargetAtTime(limiterOn ? -0.8 : 0, now, 0.02);
      this.masterLimiter.ratio.setTargetAtTime(limiterOn ? 20 : 1, now, 0.02);
    }

    const existingIds = new Set(this.trackGraphs.keys());
    const anySolo = project.tracks.some((t) => t.solo);

    for (const track of project.tracks) {
      existingIds.delete(track.id);
      let graph = this.trackGraphs.get(track.id);
      if (!graph) {
        graph = this.createTrackGraph(track);
        this.trackGraphs.set(track.id, graph);
      }
      this.applyTrackParams(graph, track, project.bpm, anySolo);
    }

    // Cleanly disconnect all removed track nodes
    for (const removedId of existingIds) {
      const g = this.trackGraphs.get(removedId);
      if (g) {
        this.disposeTrackGraph(g);
        this.trackGraphs.delete(removedId);
      }
    }

    this.updateMonitorRouting();
  }

  private disposeTrackGraph(g: TrackGraph): void {
    try {
      g.input.disconnect();
      g.trim.disconnect();
      g.gate?.disconnect();
      g.highPass.disconnect();
      g.eqLow.disconnect();
      g.eqMid.disconnect();
      g.eqHigh.disconnect();
      g.compressor.disconnect();
      g.compMakeup.disconnect();
      if (g.autotune) {
        g.autotune.port.close();
        g.autotune.disconnect();
      }
      g.reverbSend.disconnect();
      g.reverb.disconnect();
      g.reverbReturn.disconnect();
      g.delaySend.disconnect();
      g.delay.disconnect();
      g.delayFilter.disconnect();
      g.delayFeedback.disconnect();
      g.delayReturn.disconnect();
      g.fader.disconnect();
      g.panner.disconnect();
      g.analyser.disconnect();
    } catch {
      // ignore disconnect errors
    }
  }

  private createTrackGraph(track: StudioTrack): TrackGraph {
    const ctx = this.ctx!;
    const input = ctx.createGain();
    const trim = ctx.createGain();

    let gate: AudioWorkletNode | null = null;
    if (this.workletsLoaded && ctx.audioWorklet && track.kind === 'vocal') {
      try {
        gate = new AudioWorkletNode(ctx, 'sonex-gate-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
      } catch {
        gate = null;
      }
    }

    const highPass = ctx.createBiquadFilter();
    highPass.type = 'highpass';
    highPass.Q.value = 0.707;

    const eqLow = ctx.createBiquadFilter();
    eqLow.type = 'lowshelf';
    eqLow.frequency.value = 160;

    const eqMid = ctx.createBiquadFilter();
    eqMid.type = 'peaking';
    eqMid.frequency.value = 2600;
    eqMid.Q.value = 0.9;

    const eqHigh = ctx.createBiquadFilter();
    eqHigh.type = 'highshelf';
    eqHigh.frequency.value = 8500;

    const compressor = ctx.createDynamicsCompressor();
    compressor.knee.value = 12;
    compressor.attack.value = 0.006;
    compressor.release.value = 0.11;
    const compMakeup = ctx.createGain();

    let autotune: AudioWorkletNode | null = null;
    if (this.workletsLoaded && ctx.audioWorklet && track.kind === 'vocal') {
      try {
        autotune = new AudioWorkletNode(ctx, 'sonex-autotune-processor', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        autotune.port.onmessage = (event) => {
          const msg = event.data;
          if (msg && msg.type === 'telemetry' && this.telemetryListener) {
            this.telemetryListener({
              trackId: track.id,
              detectedHz: msg.detectedHz,
              detectedMidi: msg.detectedMidi,
              targetMidi: msg.targetMidi,
              targetHz: msg.targetHz,
              centsOff: msg.centsOff,
              appliedShiftSemitones: msg.appliedShiftSemitones,
              voiced: msg.voiced,
              clarity: msg.clarity,
              rms: msg.rms,
              timestamp: performance.now(),
            });
          }
        };
      } catch (err) {
        console.warn('Sonex: autotune worklet node creation failed', err);
      }
    }

    // Reverb send (cached impulse eliminates main-thread stutter!)
    const reverbSend = ctx.createGain();
    const reverb = ctx.createConvolver();
    reverb.buffer = this.getCachedImpulse(ctx, track.channel.reverbSize);
    const reverbReturn = ctx.createGain();

    // Delay send
    const delaySend = ctx.createGain();
    const delay = ctx.createDelay(2.0);
    const delayFilter = ctx.createBiquadFilter();
    delayFilter.type = 'lowpass';
    delayFilter.frequency.value = 3200;
    const delayFeedback = ctx.createGain();
    const delayReturn = ctx.createGain();

    const fader = ctx.createGain();
    const panner = ctx.createStereoPanner();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;

    // Wire serial chain: input -> trim -> [gate] -> highPass -> eq -> comp -> makeup -> [autotune] -> fader
    input.connect(trim);
    if (gate) {
      trim.connect(gate);
      gate.connect(highPass);
    } else {
      trim.connect(highPass);
    }
    highPass.connect(eqLow);
    eqLow.connect(eqMid);
    eqMid.connect(eqHigh);
    eqHigh.connect(compressor);
    compressor.connect(compMakeup);

    const postStrip: AudioNode = autotune ?? compMakeup;
    if (autotune) {
      compMakeup.connect(autotune);
    }

    // Post-fader routing ensures Mute / Solo / Fader-down silences FX tails cleanly too!
    postStrip.connect(fader);
    fader.connect(panner);

    fader.connect(reverbSend);
    reverbSend.connect(reverb);
    reverb.connect(reverbReturn);
    reverbReturn.connect(panner);

    fader.connect(delaySend);
    delaySend.connect(delay);
    delay.connect(delayFilter);
    delayFilter.connect(delayFeedback);
    delayFeedback.connect(delay);
    delayFilter.connect(delayReturn);
    delayReturn.connect(panner);

    panner.connect(analyser);
    analyser.connect(this.masterGain!);

    return {
      input,
      trim,
      gate,
      highPass,
      eqLow,
      eqMid,
      eqHigh,
      compressor,
      compMakeup,
      autotune,
      reverbSend,
      reverb,
      reverbReturn,
      delaySend,
      delay,
      delayFilter,
      delayFeedback,
      delayReturn,
      fader,
      panner,
      analyser,
      lastReverbSize: track.channel.reverbSize,
      lastScaleKey: '',
      clippedAt: 0,
    };
  }

  private applyTrackParams(
    g: TrackGraph,
    track: StudioTrack,
    bpm: number,
    anySolo: boolean
  ): void {
    const now = this.ctx!.currentTime;
    const ch = track.channel;

    g.trim.gain.setTargetAtTime(dbToGain(ch.inputGainDb), now, 0.015);
    if (g.gate) {
      const gateParams = g.gate.parameters as unknown as Map<string, AudioParam>;
      gateParams.get('thresholdDb')?.setValueAtTime(ch.gateThresholdDb ?? -72, now);
    }
    g.highPass.frequency.setTargetAtTime(ch.highPassEnabled ? ch.highPassHz : 10, now, 0.02);
    g.eqLow.gain.setTargetAtTime(ch.eqLowDb, now, 0.02);
    g.eqMid.gain.setTargetAtTime(ch.eqMidDb, now, 0.02);
    g.eqHigh.gain.setTargetAtTime(ch.eqHighDb, now, 0.02);

    const compAmt = ch.compAmount / 100;
    if (compAmt > 0.005) {
      g.compressor.threshold.setTargetAtTime(-8 - compAmt * 26, now, 0.02);
      g.compressor.ratio.setTargetAtTime(1.8 + compAmt * 5.2, now, 0.02);
      g.compMakeup.gain.setTargetAtTime(dbToGain(compAmt * 4.5), now, 0.02);
    } else {
      g.compressor.threshold.setTargetAtTime(0, now, 0.02);
      g.compressor.ratio.setTargetAtTime(1, now, 0.02);
      g.compMakeup.gain.setTargetAtTime(1, now, 0.02);
    }

    if (g.autotune) {
      const at = track.autoTune;
      const params = g.autotune.parameters as unknown as Map<string, AudioParam>;
      params.get('enabled')?.setValueAtTime(at.enabled ? 1 : 0, now);
      params.get('retuneSpeedMs')?.setValueAtTime(at.retuneSpeedMs, now);
      params.get('humanize')?.setValueAtTime(at.humanize, now);
      params.get('mix')?.setValueAtTime(at.mix, now);
      params.get('transpose')?.setValueAtTime(at.transposeSemitones ?? 0, now);

      // Only post scale mask when it actually changes
      const scaleKey = at.enabledNotes.map((b) => (b ? '1' : '0')).join('');
      if (scaleKey !== g.lastScaleKey) {
        g.lastScaleKey = scaleKey;
        g.autotune.port.postMessage({
          type: 'scale',
          enabledNotes: at.enabledNotes,
        });
      }
    }

    if (Math.abs(ch.reverbSize - g.lastReverbSize) >= 10 && this.ctx) {
      g.reverb.buffer = this.getCachedImpulse(this.ctx, ch.reverbSize);
      g.lastReverbSize = ch.reverbSize;
    }

    g.reverbSend.gain.setTargetAtTime((ch.reverbMix / 100) * 0.65, now, 0.02);
    g.reverbReturn.gain.setTargetAtTime(1, now, 0.02);

    const delaySec = Math.max(0.05, Math.min(1.5, (60 / bpm) * ch.delayDivision));
    g.delay.delayTime.setTargetAtTime(delaySec, now, 0.03);
    g.delayFeedback.gain.setTargetAtTime(Math.min(0.75, ch.delayFeedback / 100), now, 0.02);
    g.delaySend.gain.setTargetAtTime((ch.delayMix / 100) * 0.55, now, 0.02);
    g.delayReturn.gain.setTargetAtTime(1, now, 0.02);

    const isAudible = !track.muted && (!anySolo || track.solo);
    g.fader.gain.setTargetAtTime(isAudible ? dbToGain(track.volumeDb) : 0, now, 0.015);
    g.panner.pan.setTargetAtTime(track.pan, now, 0.015);
  }

  private updateMonitorRouting(): void {
    if (!this.micMonitorGain || !this.currentProject) return;
    try {
      this.micMonitorGain.disconnect();
    } catch {
      // ignore
    }
    for (const track of this.currentProject.tracks) {
      if (track.kind === 'vocal' && track.armed && track.monitor) {
        const g = this.trackGraphs.get(track.id);
        if (g) {
          this.micMonitorGain.connect(g.input);
        }
      }
    }
  }

  public getCurrentTime(): number {
    if (!this.ctx || !this.isPlayingFlag) {
      return this.transportAnchorOffset;
    }
    const elapsed = this.ctx.currentTime - this.transportAnchorCtxTime;
    const raw = Math.max(0, this.transportAnchorOffset + elapsed);
    const proj = this.currentProject;
    if (
      proj &&
      !this.isRecordingFlag &&
      proj.loop.enabled &&
      proj.loop.end > proj.loop.start + 0.25 &&
      raw >= proj.loop.end
    ) {
      const loopLen = proj.loop.end - proj.loop.start;
      return proj.loop.start + ((raw - proj.loop.start) % loopLen);
    }
    return raw;
  }

  public getSongEndTime(): number {
    if (!this.currentProject) return 0;
    let maxEnd = 0;
    for (const t of this.currentProject.tracks) {
      for (const c of t.clips) {
        const end = c.startTime + c.duration;
        if (end > maxEnd) maxEnd = end;
      }
    }
    return maxEnd;
  }

  public isPlaying(): boolean {
    return this.isPlayingFlag;
  }

  public isRecording(): boolean {
    return this.isRecordingFlag;
  }

  public seekTo(timeSec: number): void {
    const safe = Math.max(0, timeSec);
    if (this.isPlayingFlag && !this.isRecordingFlag) {
      this.restartPlaybackAt(safe);
    } else {
      this.transportAnchorOffset = safe;
    }
  }

  public async play(project: StudioProject, fromTimeSec: number): Promise<void> {
    await this.ensureContext(project.sampleRate);
    this.syncProject(project);
    this.restartPlaybackAt(Math.max(0, fromTimeSec));
    this.startMetronomeScheduler();
  }

  private restartPlaybackAt(offsetSec: number): void {
    if (!this.ctx || !this.currentProject) return;
    this.stopScheduledSources();

    const now = this.ctx.currentTime;
    this.transportAnchorCtxTime = now;
    this.transportAnchorOffset = Math.max(0, offsetSec);
    this.isPlayingFlag = true;

    for (const track of this.currentProject.tracks) {
      const graph = this.trackGraphs.get(track.id);
      if (!graph) continue;

      for (const clip of track.clips) {
        const buffer = this.getEffectiveClipBuffer(clip);
        if (!buffer) continue;

        const clipEnd = clip.startTime + clip.duration;
        if (clipEnd <= offsetSec) continue;

        const src = this.ctx.createBufferSource();
        src.buffer = buffer;

        const clipGain = this.ctx.createGain();
        const baseGain = clip.gain;

        let when = now;
        let bufferOffset = clip.offset;
        let playDuration = clip.duration;

        if (clip.startTime >= offsetSec) {
          when = now + (clip.startTime - offsetSec);
        } else {
          const skip = offsetSec - clip.startTime;
          bufferOffset += skip;
          playDuration -= skip;
        }

        if (playDuration <= 0.005 || bufferOffset >= buffer.duration) continue;

        const fadeIn = Math.min(clip.fadeIn, clip.duration * 0.45);
        const fadeOut = Math.min(clip.fadeOut, clip.duration * 0.45);
        const elapsedIntoClip = Math.max(0, offsetSec - clip.startTime);

        if (fadeIn > 0.002 && elapsedIntoClip < fadeIn) {
          const startLevel = (elapsedIntoClip / fadeIn) * baseGain;
          clipGain.gain.setValueAtTime(Math.max(0.0001, startLevel), when);
          clipGain.gain.linearRampToValueAtTime(baseGain, when + (fadeIn - elapsedIntoClip));
        } else {
          clipGain.gain.setValueAtTime(baseGain, when);
        }

        if (fadeOut > 0.002) {
          const fadeOutStartFromClipStart = clip.duration - fadeOut;
          const timeUntilFadeOut = fadeOutStartFromClipStart - elapsedIntoClip;
          if (timeUntilFadeOut > 0) {
            clipGain.gain.setValueAtTime(baseGain, when + timeUntilFadeOut);
            clipGain.gain.linearRampToValueAtTime(0.0001, when + playDuration);
          } else {
            const prog = Math.min(1, Math.max(0, -timeUntilFadeOut / fadeOut));
            clipGain.gain.setValueAtTime(Math.max(0.0001, baseGain * (1 - prog)), when);
            clipGain.gain.linearRampToValueAtTime(0.0001, when + playDuration);
          }
        }

        src.connect(clipGain);
        clipGain.connect(graph.input);
        src.start(when, bufferOffset, playDuration);
        this.activeSources.push({ node: src, gain: clipGain, trackId: track.id });
      }
    }
  }

  public stop(): number {
    this.countInAbort = true;
    this.stopMetronomeScheduler();
    const pos = this.getCurrentTime();
    this.stopScheduledSources();
    this.isPlayingFlag = false;
    this.transportAnchorOffset = pos;
    return pos;
  }

  public cancelCountIn(): void {
    this.countInAbort = true;
  }

  public async runCountIn(
    bpm: number,
    bars: number,
    numerator = 4,
    onBeat?: (beatRemaining: number) => void
  ): Promise<boolean> {
    if (bars <= 0) return true;
    const ctx = await this.ensureContext();
    this.countInAbort = false;
    const totalBeats = bars * numerator;
    const beatSec = 60 / bpm;
    const beatMs = beatSec * 1000;
    const startAudioTime = ctx.currentTime + 0.03;

    for (let i = 0; i < totalBeats; i++) {
      if (this.countInAbort) return false;
      const isDownbeat = i % numerator === 0;
      const beatTime = startAudioTime + i * beatSec;
      this.triggerClick(ctx, Math.max(ctx.currentTime + 0.005, beatTime), isDownbeat);
      onBeat?.(totalBeats - i);

      const waitMs = Math.max(0, (startAudioTime + (i + 1) * beatSec - ctx.currentTime) * 1000);
      await new Promise<void>((resolve) => {
        const endAt = performance.now() + Math.min(waitMs, beatMs + 40);
        const timer = window.setInterval(() => {
          if (this.countInAbort || performance.now() >= endAt) {
            window.clearInterval(timer);
            resolve();
          }
        }, 25);
      });
    }
    onBeat?.(0);
    return !this.countInAbort;
  }

  public async startRecording(
    project: StudioProject,
    trackId: string,
    fromTimeSec: number,
    settings: AudioSettings
  ): Promise<void> {
    await this.ensureContext(project.sampleRate);
    await this.ensureMicrophone(settings);
    this.syncProject(project);

    this.recChunksL = [];
    this.recChunksR = [];
    this.recTotalSamples = 0;
    this.livePeaks = [];
    this.peakAccumMax = 0;
    this.peakAccumCount = 0;
    this.lastLiveEmitMs = 0;
    this.liveRecRevision = 0;
    this.recTrackId = trackId;
    this.recStartTime = Math.max(0, fromTimeSec);
    this.recSampleRate = this.ctx!.sampleRate;
    this.samplesPerPeak = Math.max(256, Math.round(this.recSampleRate / 45));
    this.isRecordingFlag = true;

    if (this.recorderNode) {
      this.recorderNode.port.postMessage({ type: 'setRecording', value: true });
    }

    this.restartPlaybackAt(this.recStartTime);
    this.startMetronomeScheduler();
  }

  public async stopRecording(settings: AudioSettings): Promise<AudioClip | null> {
    if (!this.isRecordingFlag || !this.recTrackId || !this.ctx) {
      return null;
    }

    this.isRecordingFlag = false;
    if (this.recorderNode) {
      this.recorderNode.port.postMessage({ type: 'setRecording', value: false });
    }

    const trackId = this.recTrackId;
    const rawStart = this.recStartTime;
    const sampleRate = this.recSampleRate;
    const totalSamples = this.recTotalSamples;
    const chunksL = this.recChunksL;
    const chunksR = this.recChunksR;

    this.stop();
    this.liveRecListener?.(null);
    this.recTrackId = null;

    if (totalSamples < Math.floor(sampleRate * 0.08)) {
      return null;
    }

    // Assemble lossless AudioBuffer
    const hasStereo = chunksR.length > 0 && !this.currentMonoMode;
    const buffer = this.ctx.createBuffer(hasStereo ? 2 : 1, totalSamples, sampleRate);
    const outL = buffer.getChannelData(0);
    let offset = 0;
    for (const chunk of chunksL) {
      outL.set(chunk, offset);
      offset += chunk.length;
    }
    if (hasStereo) {
      const outR = buffer.getChannelData(1);
      let offsetR = 0;
      for (const chunk of chunksR) {
        outR.set(chunk, offsetR);
        offsetR += chunk.length;
      }
    }

    const bufferId = generateId('rec');
    this.buffers.set(bufferId, buffer);
    await saveAudioBufferToDb(bufferId, buffer);

    // Latency compensation shifts recorded clip earlier so vocals sit dead on the beat
    const compSec = Math.max(0, settings.latencyCompensationMs / 1000);
    const adjustedStart = Math.max(0, rawStart - compSec);
    const trimFront = Math.max(0, compSec - rawStart);
    const duration = Math.max(0.05, buffer.duration - trimFront);

    const track = this.currentProject?.tracks.find((t) => t.id === trackId);
    const takeNum = (track?.clips.length ?? 0) + 1;

    return {
      id: generateId('clip'),
      trackId,
      name: `${track?.name ?? 'Vocal'} Take ${takeNum}`,
      bufferId,
      startTime: adjustedStart,
      offset: trimFront,
      duration,
      sourceDuration: buffer.duration,
      gain: 1.0,
      fadeIn: 0.012,
      fadeOut: 0.015,
      createdAt: Date.now(),
    };
  }

  private stopScheduledSources(): void {
    for (const s of this.activeSources) {
      try {
        s.node.stop();
        s.node.disconnect();
        s.gain.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeSources = [];
  }

  private startMetronomeScheduler(): void {
    this.stopMetronomeScheduler();
    if (!this.ctx || !this.currentProject) return;

    const beatSec = 60 / this.currentProject.bpm;
    const pos = this.getCurrentTime();
    this.nextBeatIndex = Math.ceil(pos / beatSec);
    this.nextBeatTime = this.ctx.currentTime + (this.nextBeatIndex * beatSec - pos);

    this.metronomeTimer = window.setInterval(() => {
      if (!this.ctx || !this.currentProject || !this.isPlayingFlag) return;

      if (this.currentProject.metronomeEnabled) {
        const lookahead = 0.12;
        const bSec = 60 / this.currentProject.bpm;
        const num = this.currentProject.timeSignatureNumerator || 4;

        while (this.nextBeatTime < this.ctx.currentTime + lookahead) {
          const isDownbeat = this.nextBeatIndex % num === 0;
          this.triggerClick(this.ctx, this.nextBeatTime, isDownbeat);
          this.nextBeatIndex++;
          this.nextBeatTime += bSec;
        }
      }

      // Single-authority smooth loop wrap (keeps getCurrentTime() pure & glitch-free)
      if (
        !this.isRecordingFlag &&
        this.currentProject.loop.enabled &&
        this.currentProject.loop.end > this.currentProject.loop.start + 0.25
      ) {
        const raw = this.transportAnchorOffset + (this.ctx.currentTime - this.transportAnchorCtxTime);
        if (raw >= this.currentProject.loop.end) {
          const loopLen = this.currentProject.loop.end - this.currentProject.loop.start;
          const wrapped = this.currentProject.loop.start + ((raw - this.currentProject.loop.start) % loopLen);
          this.restartPlaybackAt(wrapped);
          const bSec = 60 / this.currentProject.bpm;
          this.nextBeatIndex = Math.ceil(wrapped / bSec);
          this.nextBeatTime = this.ctx.currentTime + (this.nextBeatIndex * bSec - wrapped);
          return;
        }
      }

      // Auto-stop when non-looping playback reaches past the end of all audio clips
      if (!this.isRecordingFlag && !this.currentProject.loop.enabled) {
        const songEnd = this.getSongEndTime();
        const cur = this.getCurrentTime();
        if (songEnd > 0.25 && cur >= songEnd + 0.6) {
          this.stop();
          this.transportAnchorOffset = songEnd;
          this.transportEndListener?.();
        }
      }
    }, 25);
  }

  private stopMetronomeScheduler(): void {
    if (this.metronomeTimer !== null) {
      window.clearInterval(this.metronomeTimer);
      this.metronomeTimer = null;
    }
  }

  private triggerClick(ctx: AudioContext, time: number, accent: boolean): void {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1560 : 1040, time);
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(accent ? 0.24 : 0.14, time + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
    osc.connect(env);
    env.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.05);
  }

  public getTrackMeter(trackId: string): TrackMeterLevel {
    const g = this.trackGraphs.get(trackId);
    if (!g) return { peak: 0, rms: 0, peakL: 0, peakR: 0, clipped: false };
    const { peak, rms } = this.readAnalyser(g.analyser);
    if (peak >= 0.99) g.clippedAt = performance.now();
    return {
      peak,
      rms,
      peakL: peak,
      peakR: peak,
      clipped: performance.now() - g.clippedAt < 1800,
    };
  }

  public getCompressorReduction(trackId: string): number {
    const g = this.trackGraphs.get(trackId);
    if (!g) return 0;
    return Math.min(0, g.compressor.reduction);
  }

  public getMasterMeter(): TrackMeterLevel {
    if (!this.masterAnalyserL || !this.masterAnalyserR) {
      return { peak: 0, rms: 0, peakL: 0, peakR: 0, clipped: false };
    }
    const l = this.readAnalyser(this.masterAnalyserL);
    const r = this.readAnalyser(this.masterAnalyserR);
    const peak = Math.max(l.peak, r.peak);
    if (peak >= 0.985) this.masterClippedAt = performance.now();
    return {
      peak,
      rms: 0.5 * (l.rms + r.rms),
      peakL: l.peak,
      peakR: r.peak,
      clipped: this.masterClippedAt > 0 && performance.now() - this.masterClippedAt < 2000,
    };
  }

  public getInputMeter(): TrackMeterLevel {
    if (!this.micAnalyser) return { peak: 0, rms: 0, peakL: 0, peakR: 0, clipped: false };
    const { peak, rms } = this.readAnalyser(this.micAnalyser);
    return { peak, rms, peakL: peak, peakR: peak, clipped: peak >= 0.99 };
  }

  private readAnalyser(analyser: AnalyserNode): { peak: number; rms: number } {
    analyser.getFloatTimeDomainData(this.meterBuf);
    let peak = 0;
    let sumSq = 0;
    const n = this.meterBuf.length;
    for (let i = 0; i < n; i++) {
      const s = this.meterBuf[i];
      const a = Math.abs(s);
      if (a > peak) peak = a;
      sumSq += s * s;
    }
    return { peak, rms: Math.sqrt(sumSq / n) };
  }

  private getCachedImpulse(ctx: AudioContext, sizePercent: number): AudioBuffer {
    const bucket = Math.round(sizePercent / 10) * 10;
    const existing = this.impulseCache.get(bucket);
    if (existing && existing.sampleRate === ctx.sampleRate) {
      return existing;
    }
    const buf = this.createImpulse(ctx, bucket);
    this.impulseCache.set(bucket, buf);
    return buf;
  }

  private createImpulse(ctx: AudioContext, sizePercent: number): AudioBuffer {
    const duration = 0.6 + (sizePercent / 100) * 2.4;
    const decay = 2.0 + (1 - sizePercent / 100) * 2.2;
    const length = Math.max(100, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let seed = 1337 + ch * 7919;
      for (let i = 0; i < length; i++) {
        seed = (seed * 16807) % 2147483647;
        const noise = seed / 1073741823.5 - 1;
        const pre = i < ctx.sampleRate * 0.015 ? i / (ctx.sampleRate * 0.015) : 1;
        data[i] = noise * Math.pow(1 - i / length, decay) * pre;
      }
    }
    return buffer;
  }

  public dispose(): void {
    this.stop();
    this.releaseMicrophone();
    for (const g of this.trackGraphs.values()) {
      this.disposeTrackGraph(g);
    }
    this.trackGraphs.clear();
    this.melodyneBuffers.clear();
    this.impulseCache.clear();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

export const studioAudio = new SonexAudioEngine();
