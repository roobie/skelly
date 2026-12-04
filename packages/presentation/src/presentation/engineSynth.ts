import { type EngineParams, MAX_ENGINE_BODY_RESONANCES } from '@skelly/engine/sound';
import { ENGINE_PROCESSOR, type EngineMessage } from './engineMessages.ts';
import { loadEngineProcessor, warnSilent } from './engineWorklet.ts';
import { approach } from './synthSupport.ts';

/** Below this nothing of an engine is heard, but its energy would eat the headroom of the mix. */
const SUB_CUT_HZ = 28;
const SUB_CUT_STAGES = 2;

/** The virtual bass band is clipped hard to give the low band its harmonics, and its harmonics reach to this many times its corner. */
const BASS_DRIVE = 4;
const BASS_REACH = 4;
const SOFT_CLIP_STEEPNESS = 2;
const SOFT_CLIP_SAMPLES = 1024;

/** `tanh` as a waveshaper curve over the input range, so the louder the input, the more it flattens. */
const softClipCurve = (): Float32Array<ArrayBuffer> => {
  const curve = new Float32Array(SOFT_CLIP_SAMPLES);
  for (let i = 0; i < SOFT_CLIP_SAMPLES; i++) {
    curve[i] = Math.tanh(SOFT_CLIP_STEEPNESS * ((2 * i) / (SOFT_CLIP_SAMPLES - 1) - 1));
  }
  return curve;
};

/** Connects each node to the next. */
const link = (...nodes: AudioNode[]): void => {
  nodes.reduce((from, to) => {
    from.connect(to);
    return to;
  });
};

/**
 * An engine: the worklet that runs its crank clock, cylinders and pipes, through the body's fixed resonances, a
 * virtual bass for small speakers and a cut of what no one hears. `ready` settles once the worklet is running.
 */
export class EngineSynth {
  readonly ready: Promise<void>;
  private readonly context: BaseAudioContext;
  private readonly clock: OscillatorNode;
  private readonly input: GainNode;
  private readonly level: GainNode;
  private readonly body: BiquadFilterNode[];
  private readonly bassLow: BiquadFilterNode;
  private readonly bassBand: BiquadFilterNode;
  private readonly bassGain: GainNode;
  private node: AudioWorkletNode | undefined;
  private latest: EngineParams | undefined;
  private voice: EngineParams['voice'] | undefined;
  private sent = false;
  private stopped = false;

  constructor(context: BaseAudioContext, output: AudioNode) {
    this.context = context;
    this.clock = context.createOscillator();
    this.input = context.createGain();
    this.level = context.createGain();
    this.level.gain.value = 0;
    this.body = Array.from({ length: MAX_ENGINE_BODY_RESONANCES }, () => {
      const resonance = context.createBiquadFilter();
      resonance.type = 'peaking';
      return resonance;
    });
    const hub = context.createGain();
    const cuts = Array.from({ length: SUB_CUT_STAGES }, () => {
      const cut = context.createBiquadFilter();
      cut.type = 'highpass';
      cut.frequency.value = SUB_CUT_HZ;
      return cut;
    });
    link(this.input, ...this.body, hub);
    link(hub, ...cuts, this.level, output);
    this.bassLow = context.createBiquadFilter();
    this.bassLow.type = 'lowpass';
    this.bassBand = context.createBiquadFilter();
    this.bassBand.type = 'bandpass';
    this.bassGain = context.createGain();
    const drive = context.createGain();
    drive.gain.value = BASS_DRIVE;
    const shaper = context.createWaveShaper();
    shaper.curve = softClipCurve();
    shaper.oversample = '2x';
    link(hub, this.bassLow, drive, shaper, this.bassBand, this.bassGain, cuts[0]!);
    this.clock.start();
    this.ready = loadEngineProcessor(context).then((available) => {
      if (available) {
        this.attach();
      }
    });
  }

  private attach(): void {
    if (this.stopped) {
      return;
    }
    try {
      this.node = new AudioWorkletNode(this.context, ENGINE_PROCESSOR, { numberOfInputs: 0, outputChannelCount: [1] });
    } catch (error) {
      warnSilent('its audio worklet node could not start.', error);
      return;
    }
    this.node.onprocessorerror = (event) => warnSilent('its processor failed while running.', event);
    this.node.connect(this.input);
    this.push();
  }

  private send(message: EngineMessage): void {
    this.node?.port.postMessage(message);
  }

  /** Sends the worklet what it has not been sent: the voice when it is new, and the latest targets. */
  private push(): void {
    const params = this.latest;
    if (!(this.node && params)) {
      return;
    }
    const { voice, ...targets } = params;
    if (voice !== this.voice) {
      this.voice = voice;
      this.sent = false;
      this.send({ type: 'configure', voice });
    }
    this.send({ type: 'aim', targets, first: !this.sent });
    this.sent = true;
  }

  private shape(voice: EngineParams['voice']): void {
    const { context } = this;
    const first = this.voice === undefined;
    this.body.forEach((resonance, index) => {
      const own = voice.body[index];
      approach(resonance.frequency, own?.hz ?? 100, context, first);
      approach(resonance.Q, own?.q ?? 1, context, first);
      approach(resonance.gain, own?.gainDb ?? 0, context, first);
    });
    const { hz, gain } = voice.virtualBass;
    approach(this.bassLow.frequency, hz, context, first);
    approach(this.bassBand.frequency, hz * Math.sqrt(BASS_REACH), context, first);
    approach(this.bassBand.Q, Math.sqrt(BASS_REACH) / (BASS_REACH - 1), context, first);
    approach(this.bassGain.gain, gain, context, first);
  }

  /** Sets the engine to `params`, or falls silent when the build has no engine voice. */
  update(params: EngineParams | undefined): void {
    this.latest = params;
    approach(this.level.gain, params ? 1 : 0, this.context, false);
    if (params) {
      if (params.voice !== this.voice) {
        this.shape(params.voice);
      }
      this.push();
    }
  }

  /** Stops the sources at `when` on the context's clock and calls `onEnded` once they have. */
  stop(when: number, onEnded: () => void): void {
    this.stopped = true;
    this.clock.onended = () => {
      this.send({ type: 'stop' });
      this.node?.disconnect();
      onEnded();
    };
    this.clock.stop(when);
  }
}
