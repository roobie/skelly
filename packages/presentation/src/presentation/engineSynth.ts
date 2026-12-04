import type { EngineParams } from '@skelly/engine/sound';
import { approach, noiseSource } from './synthSupport.ts';

/** Where in the shared noise the breath starts, away from the tyres' bands. */
const BREATH_NOISE_SHARE = 0.25;

/** The tone's shape from its harmonics: sines at whole multiples of the firing frequency, the first being that frequency. */
const periodicWaveOf = (context: BaseAudioContext, harmonics: readonly number[]): PeriodicWave => {
  const imag = new Float32Array([0, ...harmonics]);
  return context.createPeriodicWave(new Float32Array(imag.length), imag);
};

/** An engine heard as a tone at the firing frequency with its harmonics, and breath, under a lowpass. */
export class EngineSynth {
  private readonly tone: OscillatorNode;
  private readonly toneGain: GainNode;
  private readonly breath: AudioBufferSourceNode;
  private readonly breathGain: GainNode;
  private readonly filter: BiquadFilterNode;
  private harmonics: readonly number[] | undefined;
  private fresh = true;
  private readonly context: BaseAudioContext;

  constructor(context: BaseAudioContext, output: AudioNode) {
    this.context = context;
    this.tone = context.createOscillator();
    this.toneGain = context.createGain();
    this.breath = noiseSource(context, BREATH_NOISE_SHARE);
    this.breathGain = context.createGain();
    this.filter = context.createBiquadFilter();
    this.filter.type = 'lowpass';
    for (const gain of [this.toneGain, this.breathGain]) {
      gain.gain.value = 0;
      gain.connect(this.filter);
    }
    this.tone.connect(this.toneGain);
    this.breath.connect(this.breathGain);
    this.filter.connect(output);
    this.tone.start();
  }

  /** Sets the engine to `params`, or falls silent when the build has no engine voice. */
  update(params: EngineParams | undefined): void {
    const { context, fresh } = this;
    this.fresh = false;
    if (!params) {
      approach(this.toneGain.gain, 0, context, fresh);
      approach(this.breathGain.gain, 0, context, fresh);
      return;
    }
    if (params.harmonics !== this.harmonics) {
      this.harmonics = params.harmonics;
      this.tone.setPeriodicWave(periodicWaveOf(context, params.harmonics));
    }
    approach(this.tone.frequency, params.firingHz, context, fresh);
    approach(this.toneGain.gain, params.toneGain, context, fresh);
    approach(this.breathGain.gain, params.breathGain, context, fresh);
    approach(this.filter.frequency, params.cutoffHz, context, fresh);
  }

  /** Stops the sources at `when` on the context's clock and calls `onEnded` once they have. */
  stop(when: number, onEnded: () => void): void {
    this.tone.onended = onEnded;
    this.tone.stop(when);
    this.breath.stop(when);
  }
}
