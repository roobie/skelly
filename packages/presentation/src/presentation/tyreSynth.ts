import type { TyreParams } from '@skelly/engine/sound';
import { approach, noiseSource } from './synthSupport.ts';

/** Where in the shared noise each band starts, so the two are not the same noise, nor the engine's breath. */
const ROLL_NOISE_SHARE = 0;
const SQUEAL_NOISE_SHARE = 0.5;

interface Band {
  readonly source: AudioBufferSourceNode;
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
}

/** The tyres heard as a broad band of roll noise and a thin band of squeal, each its own stretch of noise. */
export class TyreSynth {
  private readonly roll: Band;
  private readonly squeal: Band;
  private fresh = true;
  private readonly context: BaseAudioContext;

  constructor(context: BaseAudioContext, output: AudioNode) {
    this.context = context;
    const band = (noiseShare: number): Band => {
      const source = noiseSource(context, noiseShare);
      const filter = context.createBiquadFilter();
      filter.type = 'bandpass';
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(filter);
      filter.connect(gain);
      gain.connect(output);
      return { source, filter, gain };
    };
    this.roll = band(ROLL_NOISE_SHARE);
    this.squeal = band(SQUEAL_NOISE_SHARE);
  }

  /** Sets the tyres to `params`, or falls silent when no wheel has a voice. */
  update(params: TyreParams | undefined): void {
    const { context, roll, squeal, fresh } = this;
    this.fresh = false;
    approach(roll.gain.gain, params?.rollGain ?? 0, context, fresh);
    approach(squeal.gain.gain, params?.squealGain ?? 0, context, fresh);
    if (params) {
      approach(roll.filter.frequency, params.rollHz, context, fresh);
      approach(roll.filter.Q, params.rollQ, context, fresh);
      approach(squeal.filter.frequency, params.squealHz, context, fresh);
      approach(squeal.filter.Q, params.squealQ, context, fresh);
    }
  }

  /** Stops the sources at `when` on the context's clock. */
  stop(when: number): void {
    this.roll.source.stop(when);
    this.squeal.source.stop(when);
  }
}
