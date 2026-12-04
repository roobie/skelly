import type { VehicleVoiceParams } from '@skelly/engine/sound';
import { EngineSynth } from './engineSynth.ts';
import { TyreSynth } from './tyreSynth.ts';

/** How long a released voice takes to fade out, so leaving a car does not cut its sound at full level. */
const RELEASE_SECONDS = 0.15;

/** One vehicle's engine and tyres, mixed into `output` for the caller to route. */
export class VehicleSynth {
  readonly output: GainNode;
  /** Settles once the engine's worklet is running; a voice sounds without it, but without the engine. */
  readonly ready: Promise<void>;
  private readonly engine: EngineSynth;
  private readonly tyres: TyreSynth;
  private readonly context: BaseAudioContext;

  constructor(context: BaseAudioContext) {
    this.context = context;
    this.output = context.createGain();
    this.engine = new EngineSynth(context, this.output);
    this.ready = this.engine.ready;
    this.tyres = new TyreSynth(context, this.output);
  }

  update({ engine, tyres }: VehicleVoiceParams): void {
    this.engine.update(engine);
    this.tyres.update(tyres);
  }

  /** Fades the voice out and stops it, then calls `onReleased` once nothing of it sounds. */
  release(onReleased: () => void): void {
    const { currentTime } = this.context;
    const end = currentTime + RELEASE_SECONDS;
    this.output.gain.setValueAtTime(this.output.gain.value, currentTime);
    this.output.gain.linearRampToValueAtTime(0, end);
    this.engine.stop(end, () => {
      this.output.disconnect();
      onReleased();
    });
    this.tyres.stop(end);
  }
}
