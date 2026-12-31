/**
 * SynQ — Real-Time Studio Noise Gate AudioWorklet
 * Smooth RMS/peak follower with hysteresis and soft attack/release so breath
 * and room hiss are silenced cleanly between vocal phrases without chattering.
 */
class SynQGateProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'thresholdDb', defaultValue: -72, minValue: -72, maxValue: -10, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    this.sr = sampleRate;
    this.env = 0;
    this.gateGain = 1;
    this.holdSamples = 0;
    this.attackCoeff = Math.exp(-1 / (0.004 * this.sr));
    this.releaseCoeff = Math.exp(-1 / (0.095 * this.sr));
    this.envAttack = Math.exp(-1 / (0.003 * this.sr));
    this.envRelease = Math.exp(-1 / (0.06 * this.sr));
    this.holdDurationSamples = Math.round(0.08 * this.sr);
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || input.length === 0 || !output || output.length === 0) {
      return true;
    }

    const thresholdDb = parameters.thresholdDb[0];
    const bypassed = thresholdDb <= -71.5;

    const inL = input[0];
    const inR = input.length > 1 ? input[1] : inL;
    const outL = output[0];
    const outR = output.length > 1 ? output[1] : outL;
    const frames = inL.length;

    if (bypassed) {
      for (let i = 0; i < frames; i++) {
        outL[i] = inL[i];
        if (outR !== outL) outR[i] = inR[i];
      }
      this.gateGain = 1;
      return true;
    }

    const openThresh = Math.pow(10, thresholdDb / 20);
    const closeThresh = openThresh * 0.63; // ~4 dB hysteresis

    for (let i = 0; i < frames; i++) {
      const sL = inL[i];
      const sR = inR[i];
      const det = Math.max(Math.abs(sL), Math.abs(sR));

      if (det > this.env) {
        this.env = this.envAttack * this.env + (1 - this.envAttack) * det;
      } else {
        this.env = this.envRelease * this.env + (1 - this.envRelease) * det;
      }

      if (this.env >= openThresh) {
        this.holdSamples = this.holdDurationSamples;
      } else if (this.holdSamples > 0) {
        this.holdSamples--;
      }

      const target = this.env >= closeThresh || this.holdSamples > 0 ? 1.0 : 0.0;
      if (target > this.gateGain) {
        this.gateGain = this.attackCoeff * this.gateGain + (1 - this.attackCoeff) * target;
      } else {
        this.gateGain = this.releaseCoeff * this.gateGain + (1 - this.releaseCoeff) * target;
      }

      outL[i] = sL * this.gateGain;
      if (outR !== outL) outR[i] = sR * this.gateGain;
    }

    return true;
  }
}

registerProcessor('synq-gate-processor', SynQGateProcessor);
