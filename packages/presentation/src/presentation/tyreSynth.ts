import type { TyreParams } from '@skelly/engine/sound';
import { approach, NOISE_SECONDS, noiseSource } from './synthSupport.ts';

interface Band {
  readonly source: AudioBufferSourceNode;
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
}

/** The tyres heard as a broad band of roll noise and a thin band of squeal, each its own stretch of noise. */
export class TyreSynth {
  private readonly roll: Band;
  private readonly squeal: Band;
  private readonly context: BaseAudioContext;

  constructor(context: BaseAudioContext, output: AudioNode) {
    this.context = context;
    const band = (offsetSeconds: number): Band => {
      const source = noiseSource(context, offsetSeconds);
      const filter = context.createBiquadFilter();
      filter.type = 'bandpass';
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(filter);
      filter.connect(gain);
      gain.connect(output);
      return { source, filter, gain };
    };
    this.roll = band(0);
    this.squeal = band(NOISE_SECONDS / 2);
  }

  /** Sets the tyres to `params`, or falls silent when no wheel has a voice. */
  update(params: TyreParams | undefined): void {
    const { context, roll, squeal } = this;
    approach(roll.gain.gain, params?.rollGain ?? 0, context);
    approach(squeal.gain.gain, params?.squealGain ?? 0, context);
    if (params) {
      approach(roll.filter.frequency, params.rollHz, context);
      approach(roll.filter.Q, params.rollQ, context);
      approach(squeal.filter.frequency, params.squealHz, context);
      approach(squeal.filter.Q, params.squealQ, context);
    }
  }

  stop(): void {
    for (const { source, filter, gain } of [this.roll, this.squeal]) {
      source.stop();
      for (const node of [source, filter, gain]) {
        node.disconnect();
      }
    }
  }
}
