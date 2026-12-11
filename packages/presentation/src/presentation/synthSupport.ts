/** How fast a voice follows a new setting unless it says otherwise, so a parameter that jumps does not click. */
const SMOOTHING_SECONDS = 0.04;

const NOISE_SECONDS = 2;

const noiseBuffers = new WeakMap<BaseAudioContext, AudioBuffer>();

/** White noise that loops without a seam, made once for each context. */
const noiseOf = (context: BaseAudioContext): AudioBuffer => {
  let buffer = noiseBuffers.get(context);
  if (!buffer) {
    buffer = context.createBuffer(1, context.sampleRate * NOISE_SECONDS, context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.random() * 2 - 1;
    }
    noiseBuffers.set(context, buffer);
  }
  return buffer;
};

/**
 * A looping noise source started `share` of the way into the buffer, so bands that start at different shares are not
 * the same noise.
 */
export const noiseSource = (context: BaseAudioContext, share: number): AudioBufferSourceNode => {
  const source = context.createBufferSource();
  source.buffer = noiseOf(context);
  source.loop = true;
  source.start(0, share * NOISE_SECONDS);
  return source;
};

/**
 * A setter that moves a param towards a value, rather than to it, so a setting that jumps does not click. A voice's
 * first setting is set at once, since there is no earlier sound to glide from. `timeConstant` is how long it takes to
 * cover most of the way, in seconds.
 */
export const smoother =
  (context: BaseAudioContext, first: boolean, timeConstant = SMOOTHING_SECONDS) =>
  (param: AudioParam, value: number): void => {
    if (first) {
      param.setValueAtTime(value, context.currentTime);
    } else {
      param.setTargetAtTime(value, context.currentTime, timeConstant);
    }
  };

/** Moves `param` towards `value` at the usual pace; see `smoother`. */
export const approach = (param: AudioParam, value: number, context: BaseAudioContext, first: boolean): void =>
  smoother(context, first)(param, value);
