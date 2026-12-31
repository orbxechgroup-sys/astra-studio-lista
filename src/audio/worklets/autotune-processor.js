/**
 * SynQ — Real-Time Auto-Tune AudioWorklet Processor
 *
 * Uses:
 * 1) YIN Cumulative Mean Normalized Difference pitch detector over a vocal range (65–1050 Hz)
 *    with parabolic interpolation for sub-sample frequency precision.
 * 2) Voicing confidence, RMS gating, and short hangover so sibilants/breaths pass cleanly
 *    without abrupt pops at phrase endings.
 * 3) Scale quantization with exponential retune-speed smoothing, humanize vibrato relaxation,
 *    and optional semitone transpose (-12..+12).
 * 4) Dual-head Hann-windowed pitch-period-scaled delay-line pitch shifter with smoothed grain
 *    length to prevent zipper clicks.
 */

class SynQAutotuneProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'enabled', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'retuneSpeedMs', defaultValue: 18, minValue: 0, maxValue: 150, automationRate: 'k-rate' },
      { name: 'humanize', defaultValue: 20, minValue: 0, maxValue: 100, automationRate: 'k-rate' },
      { name: 'mix', defaultValue: 100, minValue: 0, maxValue: 100, automationRate: 'k-rate' },
      { name: 'transpose', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();

    this.sr = sampleRate;
    this.enabledNotes = new Array(12).fill(true);

    // Analysis ring buffer (~32 ms at 48 kHz)
    this.analysisSize = 1536;
    this.hopSize = 256;
    this.analysisRing = new Float32Array(this.analysisSize);
    this.analysisFrame = new Float32Array(this.analysisSize);
    this.analysisWrite = 0;
    this.samplesSinceAnalysis = 0;

    // Delay line for dual-head granular pitch shifter (~140 ms headroom)
    this.delaySize = Math.ceil(this.sr * 0.14);
    this.delayBufL = new Float32Array(this.delaySize);
    this.delayBufR = new Float32Array(this.delaySize);
    this.delayWrite = 0;

    // Dual read-head phase (0..1) and smoothed grain window size
    this.phase = 0;
    this.smoothedGrainSamples = Math.floor(this.sr * 0.028);

    // Pitch state
    this.minLag = Math.max(20, Math.floor(this.sr / 1050)); // ~1050 Hz
    this.maxLag = Math.min(Math.floor(this.analysisSize / 2) - 2, Math.floor(this.sr / 65)); // ~65 Hz
    this.diffBuf = new Float32Array(this.maxLag + 2);
    this.cmndBuf = new Float32Array(this.maxLag + 2);

    this.detectedHz = 0;
    this.detectedMidi = 0;
    this.targetMidi = 0;
    this.targetHz = 0;
    this.centsOff = 0;
    this.clarity = 0;
    this.voiced = false;
    this.unvoicedHangover = 0;
    this.rms = 0;

    // Median smoothing buffer of last 5 voiced MIDI readings
    this.midiHist = [];
    this.smoothedRatio = 1.0;
    this.currentShiftSemitones = 0;
    this.prevTargetMidi = 0;
    this.noteHoldTime = 0;

    // Telemetry throttle (~30 fps)
    this.telemetryCounter = 0;
    this.telemetryInterval = Math.floor(this.sr / 30);

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'scale' && Array.isArray(msg.enabledNotes) && msg.enabledNotes.length === 12) {
        this.enabledNotes = msg.enabledNotes.map(Boolean);
      } else if (msg.type === 'reset') {
        this.delayBufL.fill(0);
        this.delayBufR.fill(0);
        this.analysisRing.fill(0);
        this.midiHist = [];
        this.smoothedRatio = 1.0;
        this.currentShiftSemitones = 0;
        this.unvoicedHangover = 0;
        this.noteHoldTime = 0;
      }
    };
  }

  quantizeMidi(midi) {
    let any = false;
    for (let i = 0; i < 12; i++) {
      if (this.enabledNotes[i]) {
        any = true;
        break;
      }
    }
    if (!any) return Math.round(midi);

    const center = Math.round(midi);
    let bestMidi = center;
    let bestDist = 999;
    for (let cand = center - 12; cand <= center + 12; cand++) {
      const pc = ((cand % 12) + 12) % 12;
      if (!this.enabledNotes[pc]) continue;
      const dist = Math.abs(midi - cand);
      if (dist < bestDist) {
        bestDist = dist;
        bestMidi = cand;
      }
    }
    return bestMidi;
  }

  detectPitchYIN(frame) {
    const N = Math.floor(frame.length / 2);
    let energy = 0;
    for (let i = 0; i < frame.length; i++) {
      energy += frame[i] * frame[i];
    }
    const rms = Math.sqrt(energy / frame.length);
    this.rms = rms;

    // Noise/silence gate for pitch detection
    if (rms < 0.0065) {
      return { hz: 0, clarity: 0, voiced: false };
    }

    const minLag = this.minLag;
    const maxLag = this.maxLag;
    const diff = this.diffBuf;
    const cmnd = this.cmndBuf;

    diff[0] = 0;
    cmnd[0] = 1;
    let runningSum = 0;

    for (let tau = 1; tau <= maxLag; tau++) {
      let sum = 0;
      for (let i = 0; i < N; i++) {
        const d = frame[i] - frame[i + tau];
        sum += d * d;
      }
      diff[tau] = sum;
      runningSum += sum;
      cmnd[tau] = runningSum > 0 ? (sum * tau) / runningSum : 1;
    }

    const threshold = 0.16;
    let tauEstimate = -1;

    for (let tau = minLag; tau <= maxLag; tau++) {
      if (cmnd[tau] < threshold) {
        while (tau + 1 <= maxLag && cmnd[tau + 1] < cmnd[tau]) {
          tau++;
        }
        tauEstimate = tau;
        break;
      }
    }

    // Fallback: global minimum if strong enough
    if (tauEstimate === -1) {
      let minVal = 1.0;
      let minIdx = -1;
      for (let tau = minLag; tau <= maxLag; tau++) {
        if (cmnd[tau] < minVal) {
          minVal = cmnd[tau];
          minIdx = tau;
        }
      }
      if (minVal < 0.28 && minIdx > 0) {
        tauEstimate = minIdx;
      }
    }

    if (tauEstimate === -1) {
      return { hz: 0, clarity: 0, voiced: false };
    }

    // Parabolic interpolation around tauEstimate
    let betterTau = tauEstimate;
    if (tauEstimate > 1 && tauEstimate < maxLag) {
      const s0 = cmnd[tauEstimate - 1];
      const s1 = cmnd[tauEstimate];
      const s2 = cmnd[tauEstimate + 1];
      const denom = 2 * (2 * s1 - s2 - s0);
      if (Math.abs(denom) > 1e-6) {
        const adj = (s2 - s0) / denom;
        if (Math.abs(adj) < 1) {
          betterTau = tauEstimate + adj;
        }
      }
    }

    const clarity = Math.max(0, Math.min(1, 1 - cmnd[tauEstimate]));
    const hz = this.sr / betterTau;
    return { hz, clarity, voiced: hz >= 65 && hz <= 1050 && clarity > 0.65 };
  }

  readHermite(buf, index) {
    const size = buf.length;
    let i = Math.floor(index);
    const frac = index - i;
    while (i < 0) i += size;
    i %= size;

    const i0 = (i - 1 + size) % size;
    const i1 = i;
    const i2 = (i + 1) % size;
    const i3 = (i + 2) % size;

    const y0 = buf[i0];
    const y1 = buf[i1];
    const y2 = buf[i2];
    const y3 = buf[i3];

    const c0 = y1;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);

    return ((c3 * frac + c2) * frac + c1) * frac + c0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0 || !output || output.length === 0) {
      return true;
    }

    const inL = input[0];
    const inR = input.length > 1 ? input[1] : inL;
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : outL;

    const enabled = parameters.enabled[0] >= 0.5;
    const retuneSpeedMs = parameters.retuneSpeedMs[0];
    const humanize = parameters.humanize[0] / 100;
    const wetMix = parameters.mix[0] / 100;
    const transpose = Math.round(parameters.transpose[0]);

    const hopSec = this.hopSize / this.sr;
    const size = this.delaySize;
    const frames = inL.length;

    const minGrain = Math.floor(this.sr * 0.018);
    const maxGrain = Math.floor(this.sr * 0.044);
    const grainSmoothCoeff = 0.0025;

    for (let i = 0; i < frames; i++) {
      const sL = inL[i];
      const sR = inR[i];
      const mono = 0.5 * (sL + sR);

      // Write to analysis buffer
      this.analysisRing[this.analysisWrite] = mono;
      this.analysisWrite = (this.analysisWrite + 1) % this.analysisSize;
      this.samplesSinceAnalysis++;

      // Write to delay line
      this.delayBufL[this.delayWrite] = sL;
      this.delayBufR[this.delayWrite] = sR;

      // Run YIN pitch analysis periodically
      if (this.samplesSinceAnalysis >= this.hopSize) {
        this.samplesSinceAnalysis = 0;
        let idx = this.analysisWrite;
        for (let k = 0; k < this.analysisSize; k++) {
          this.analysisFrame[k] = this.analysisRing[idx];
          idx = (idx + 1) % this.analysisSize;
        }

        const result = this.detectPitchYIN(this.analysisFrame);
        this.clarity = result.clarity;
        this.voiced = result.voiced;

        let targetShiftSemitones = this.currentShiftSemitones * 0.65;

        if (result.voiced && result.hz > 0) {
          this.unvoicedHangover = 3;
          const rawMidi = 69 + 12 * Math.log2(result.hz / 440);
          this.midiHist.push(rawMidi);
          if (this.midiHist.length > 5) this.midiHist.shift();

          const sorted = this.midiHist.slice().sort((a, b) => a - b);
          const medMidi = sorted[Math.floor(sorted.length / 2)];
          // Reject wild single-frame octave glitches
          const useMidi = Math.abs(rawMidi - medMidi) > 7 ? medMidi : rawMidi;

          const qMidi = this.quantizeMidi(useMidi);
          const finalTargetMidi = qMidi + transpose;
          this.detectedHz = result.hz;
          this.detectedMidi = useMidi;
          this.targetMidi = qMidi;
          this.targetHz = 440 * Math.pow(2, (qMidi - 69) / 12);
          this.centsOff = (useMidi - qMidi) * 100;

          if (Math.round(qMidi) === Math.round(this.prevTargetMidi)) {
            this.noteHoldTime += hopSec;
          } else {
            this.noteHoldTime = 0;
            this.prevTargetMidi = qMidi;
          }

          let diff = finalTargetMidi - useMidi;
          // Guard extreme glitches while still allowing full +/-12 transpose
          if (Math.abs(qMidi - useMidi) > 7) diff = transpose;

          // Humanize relaxes correction on sustained steady notes (preserves natural vibrato)
          const holdFactor = Math.min(1, this.noteHoldTime / 0.14);
          const humanizeRelax = 1 - humanize * 0.42 * holdFactor;
          const correction = (qMidi - useMidi) * humanizeRelax;
          targetShiftSemitones = Math.abs(qMidi - useMidi) > 7 ? transpose : correction + transpose;
          void diff;
        } else {
          // Hangover prevents abrupt resets on brief consonant dips
          if (this.unvoicedHangover > 0) {
            this.unvoicedHangover--;
          } else {
            this.midiHist = [];
            this.noteHoldTime = 0;
            targetShiftSemitones = 0;
          }
        }

        // Retune speed smoothing (0ms = near-instant snap)
        const tauSec = Math.max(0.002, retuneSpeedMs / 1000);
        const alpha =
          result.voiced && retuneSpeedMs <= 0.5
            ? 1.0
            : result.voiced
              ? 1.0 - Math.exp(-hopSec / tauSec)
              : 0.25; // smooth release back to unity on unvoiced segments
        this.currentShiftSemitones += (targetShiftSemitones - this.currentShiftSemitones) * alpha;
        if (Math.abs(this.currentShiftSemitones) < 0.002 && !result.voiced && this.unvoicedHangover === 0) {
          this.currentShiftSemitones = 0;
        }
        this.smoothedRatio = Math.pow(2, this.currentShiftSemitones / 12);
      }

      if (!enabled || wetMix <= 0.001) {
        outL[i] = sL;
        outR[i] = sR;
      } else {
        // Smoothly track pitch-period-scaled grain window to prevent zipper clicks
        const periodSamples =
          this.voiced && this.detectedHz > 75
            ? this.sr / this.detectedHz
            : this.sr / 180;
        const targetGrain = Math.max(minGrain, Math.min(maxGrain, Math.round(periodSamples * 4.5)));
        this.smoothedGrainSamples += (targetGrain - this.smoothedGrainSamples) * grainSmoothCoeff;
        const grainSamples = this.smoothedGrainSamples;

        // Smoothly glide ratio even through unvoiced tails (no hard snap to 1.0)
        const ratio = this.smoothedRatio;
        const speed = 1.0 - ratio;
        this.phase += speed / grainSamples;
        this.phase = this.phase - Math.floor(this.phase);

        const phaseA = this.phase;
        const phaseB = (this.phase + 0.5) % 1.0;

        // Raised-cosine Hann crossfade weights sum strictly to 1.0
        const wA = 0.5 * (1.0 - Math.cos(2.0 * Math.PI * phaseA));
        const wB = 1.0 - wA;

        const baseOffset = 64;
        const readPosA = this.delayWrite - (baseOffset + phaseA * grainSamples);
        const readPosB = this.delayWrite - (baseOffset + phaseB * grainSamples);

        const wetL =
          wA * this.readHermite(this.delayBufL, readPosA) +
          wB * this.readHermite(this.delayBufL, readPosB);
        const wetR =
          inR === inL
            ? wetL
            : wA * this.readHermite(this.delayBufR, readPosA) +
              wB * this.readHermite(this.delayBufR, readPosB);

        const dryMix = 1.0 - wetMix;
        outL[i] = sL * dryMix + wetL * wetMix;
        outR[i] = sR * dryMix + wetR * wetMix;
      }

      this.delayWrite = (this.delayWrite + 1) % size;

      // Telemetry posting at ~30 fps
      this.telemetryCounter++;
      if (this.telemetryCounter >= this.telemetryInterval) {
        this.telemetryCounter = 0;
        this.port.postMessage({
          type: 'telemetry',
          detectedHz: this.detectedHz,
          detectedMidi: this.detectedMidi,
          targetMidi: this.targetMidi,
          targetHz: this.targetHz,
          centsOff: this.centsOff,
          appliedShiftSemitones: this.currentShiftSemitones,
          voiced: this.voiced,
          clarity: this.clarity,
          rms: this.rms,
        });
      }
    }

    return true;
  }
}

registerProcessor('synq-autotune-processor', SynQAutotuneProcessor);
