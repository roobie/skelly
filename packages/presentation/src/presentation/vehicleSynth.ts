import type { VehicleVoiceParams } from '@skelly/engine/sound';
import { EngineSynth } from './engineSynth.ts';
import { TyreSynth } from './tyreSynth.ts';

/** One vehicle's engine and tyres, mixed into `output` for the caller to route. */
export class VehicleSynth {
  readonly output: GainNode;
  private readonly engine: EngineSynth;
  private readonly tyres: TyreSynth;

  constructor(context: BaseAudioContext) {
    this.output = context.createGain();
    this.engine = new EngineSynth(context, this.output);
    this.tyres = new TyreSynth(context, this.output);
  }

  update({ engine, tyres }: VehicleVoiceParams): void {
    this.engine.update(engine);
    this.tyres.update(tyres);
  }

  stop(): void {
    this.engine.stop();
    this.tyres.stop();
    this.output.disconnect();
  }
}
