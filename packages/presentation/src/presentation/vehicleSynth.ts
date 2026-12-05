import type { VehicleVoiceParams } from '@skelly/engine/sound';
import { EngineSynth } from './engineSynth.ts';
import { approach } from './synthSupport.ts';
import { TyreSynth } from './tyreSynth.ts';

/** How long a released voice takes to fade out, so leaving a car does not cut its sound at full level. */
const RELEASE_SECONDS = 0.15;

/** The firewall and bonnet between a driver and the engine: a lowpass and a level, set by the engine's voice. */
interface Cabin {
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
}

/** One vehicle's engine and tyres, mixed into `output` for the caller to route. */
export class VehicleSynth {
  readonly output: GainNode;
  /** Settles once the engine's worklet is running; a voice sounds without it, but without the engine. */
  readonly ready: Promise<void>;
  private readonly engine: EngineSynth;
  private readonly tyres: TyreSynth;
  private readonly context: BaseAudioContext;
  private readonly cabin: Cabin | undefined;
  private first = true;

  /** `occupied` means the listener sits in the vehicle, so the voice reaches `output` through the engine's cabin. */
  constructor(context: BaseAudioContext, occupied = false) {
    this.context = context;
    this.output = context.createGain();
    this.cabin = occupied ? this.cabinInto(this.output) : undefined;
    const mix = this.cabin?.filter ?? this.output;
    this.engine = new EngineSynth(context, mix);
    this.ready = this.engine.ready;
    this.tyres = new TyreSynth(context, mix);
  }

  update({ engine, tyres }: VehicleVoiceParams): void {
    if (this.cabin && engine) {
      const { lowpassHz, gain } = engine.voice.cabin;
      approach(this.cabin.filter.frequency, lowpassHz, this.context, this.first);
      approach(this.cabin.gain.gain, gain, this.context, this.first);
    }
    this.first = false;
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

  private cabinInto(output: GainNode): Cabin {
    const filter = this.context.createBiquadFilter();
    const gain = this.context.createGain();
    filter.type = 'lowpass';
    filter.Q.value = Math.SQRT1_2;
    // Open until the engine's voice names its cabin, so a vehicle without an engine keeps its tyres' highs.
    filter.frequency.value = this.context.sampleRate / 2;
    filter.connect(gain);
    gain.connect(output);
    return { filter, gain };
  }
}
