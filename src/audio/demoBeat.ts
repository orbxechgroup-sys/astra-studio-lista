import { midiToHz } from './pitchMath';

/**
 * Synthesizes a clean, warm 8-bar R&B / Lo-Fi Trap instrumental locally using
 * OfflineAudioContext so users can audition Astra Studio Lista immediately
 * without importing an external file.
 * Key: A Minor | Tempo: 96 BPM | 8 bars (~20 seconds loopable)
 */
export async function generateDemoInstrumental(
  sampleRate = 48000,
  bpm = 96
): Promise<{ buffer: AudioBuffer; name: string; bpm: number; keyRoot: number }> {
  const bars = 8;
  const beatsPerBar = 4;
  const beatSec = 60 / bpm;
  const totalSec = bars * beatsPerBar * beatSec;
  const length = Math.ceil(totalSec * sampleRate);

  const ctx = new OfflineAudioContext(2, length, sampleRate);

  // Master gentle bus compressor
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 18;
  comp.ratio.value = 3;
  comp.attack.value = 0.008;
  comp.release.value = 0.12;

  const master = ctx.createGain();
  master.gain.value = 0.85;
  comp.connect(master);
  master.connect(ctx.destination);

  // Subtle room reverb impulse
  const reverbBuffer = createRoomImpulse(ctx, 1.35, 2.2);
  const reverb = ctx.createConvolver();
  reverb.buffer = reverbBuffer;
  const revGain = ctx.createGain();
  revGain.gain.value = 0.22;
  reverb.connect(revGain);
  revGain.connect(comp);

  // Chord progression in A Minor: Am9 -> Fmaj7 -> Dm9 -> Em7
  const chords = [
    [57, 60, 64, 67, 71], // Am9
    [53, 57, 60, 64, 67], // Fmaj7
    [50, 53, 57, 60, 64], // Dm9
    [52, 55, 59, 62, 64], // Em7
  ];
  const bassNotes = [33, 29, 26, 28]; // A1, F1, D1, E1

  // Warm Electric Piano / Pad Chords
  for (let bar = 0; bar < bars; bar++) {
    const chord = chords[bar % chords.length];
    const startTime = bar * beatsPerBar * beatSec;
    const dur = beatsPerBar * beatSec;

    for (const midi of chord) {
      const freq = midiToHz(midi);
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      osc1.type = 'triangle';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(freq, startTime);
      osc2.frequency.setValueAtTime(freq * 2, startTime);
      osc1.detune.setValueAtTime((Math.random() - 0.5) * 4, startTime);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1400, startTime);
      filter.frequency.exponentialRampToValueAtTime(620, startTime + dur * 0.9);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(0.055, startTime + 0.04);
      env.gain.exponentialRampToValueAtTime(0.025, startTime + dur * 0.6);
      env.gain.exponentialRampToValueAtTime(0.0001, startTime + dur * 0.98);

      const overtoneGain = ctx.createGain();
      overtoneGain.gain.value = 0.16;

      osc1.connect(filter);
      osc2.connect(overtoneGain);
      overtoneGain.connect(filter);
      filter.connect(env);
      env.connect(comp);
      env.connect(reverb);

      osc1.start(startTime);
      osc2.start(startTime);
      osc1.stop(startTime + dur);
      osc2.stop(startTime + dur);
    }

    // Sub 808 Bass
    const bassMidi = bassNotes[bar % bassNotes.length];
    const bassFreq = midiToHz(bassMidi);
    const hits = bar % 2 === 0 ? [0, 2.5] : [0, 1.5, 3];
    for (const h of hits) {
      const t = startTime + h * beatSec;
      const bOsc = ctx.createOscillator();
      bOsc.type = 'sine';
      bOsc.frequency.setValueAtTime(bassFreq * 1.4, t);
      bOsc.frequency.exponentialRampToValueAtTime(bassFreq, t + 0.055);

      const bEnv = ctx.createGain();
      bEnv.gain.setValueAtTime(0.0001, t);
      bEnv.gain.linearRampToValueAtTime(0.32, t + 0.015);
      bEnv.gain.exponentialRampToValueAtTime(0.0001, t + beatSec * 1.3);

      bOsc.connect(bEnv);
      bEnv.connect(comp);
      bOsc.start(t);
      bOsc.stop(t + beatSec * 1.35);
    }

    // Kick Drum
    const kicks = bar % 2 === 0 ? [0, 2.5] : [0, 1.75, 2.5];
    for (const k of kicks) {
      scheduleKick(ctx, comp, startTime + k * beatSec);
    }

    // Snare / Clap on beats 2 & 4 (indices 1 & 3)
    scheduleSnare(ctx, comp, reverb, startTime + 1 * beatSec);
    scheduleSnare(ctx, comp, reverb, startTime + 3 * beatSec);

    // Crisp Hi-Hats (8th notes with subtle trap roll on bar 4 & 8)
    for (let step = 0; step < 8; step++) {
      const t = startTime + step * 0.5 * beatSec;
      const accent = step % 2 === 0 ? 0.1 : 0.055;
      scheduleHat(ctx, comp, t, accent);
      if ((bar === 3 || bar === 7) && step === 6) {
        scheduleHat(ctx, comp, t + 0.125 * beatSec, 0.06);
        scheduleHat(ctx, comp, t + 0.25 * beatSec, 0.075);
        scheduleHat(ctx, comp, t + 0.375 * beatSec, 0.05);
      }
    }
  }

  const buffer = await ctx.startRendering();
  return {
    buffer,
    name: 'Demo_Beat_Am_96BPM',
    bpm,
    keyRoot: 9, // A
  };
}

function scheduleKick(ctx: OfflineAudioContext, dest: AudioNode, t: number): void {
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(145, t);
  osc.frequency.exponentialRampToValueAtTime(44, t + 0.09);

  env.gain.setValueAtTime(0.001, t);
  env.gain.linearRampToValueAtTime(0.62, t + 0.006);
  env.gain.exponentialRampToValueAtTime(0.001, t + 0.28);

  osc.connect(env);
  env.connect(dest);
  osc.start(t);
  osc.stop(t + 0.3);
}

function scheduleSnare(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  reverb: AudioNode,
  t: number
): void {
  const noiseBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.18), ctx.sampleRate);
  const data = noiseBuf.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.045));
  }

  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuf;

  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 1850;
  filter.Q.value = 0.85;

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.28, t);
  env.gain.exponentialRampToValueAtTime(0.001, t + 0.17);

  noise.connect(filter);
  filter.connect(env);
  env.connect(dest);
  env.connect(reverb);
  noise.start(t);

  // Body tone
  const body = ctx.createOscillator();
  body.type = 'triangle';
  body.frequency.setValueAtTime(210, t);
  body.frequency.exponentialRampToValueAtTime(120, t + 0.06);
  const bEnv = ctx.createGain();
  bEnv.gain.setValueAtTime(0.18, t);
  bEnv.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
  body.connect(bEnv);
  bEnv.connect(dest);
  body.start(t);
  body.stop(t + 0.09);
}

function scheduleHat(
  ctx: OfflineAudioContext,
  dest: AudioNode,
  t: number,
  amp: number
): void {
  const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.06), ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.014));
  }
  const src = ctx.createBufferSource();
  src.buffer = buf;

  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 7200;

  const env = ctx.createGain();
  env.gain.setValueAtTime(amp, t);
  env.gain.exponentialRampToValueAtTime(0.001, t + 0.055);

  src.connect(hp);
  hp.connect(env);
  env.connect(dest);
  src.start(t);
}

function createRoomImpulse(ctx: BaseAudioContext, duration: number, decay: number): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * duration);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const channel = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      channel[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return impulse;
}
