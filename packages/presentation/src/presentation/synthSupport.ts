/** How fast a voice follows a new setting, so a parameter that jumps does not click. */
const SMOOTHING_SECONDS = 0.04;

export const NOISE_SECONDS = 2;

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

/** A looping noise source started `offsetSeconds` into the buffer, so two bands of it are not the same noise. */
export const noiseSource = (context: BaseAudioContext, offsetSeconds: number): AudioBufferSourceNode => {
  const source = context.createBufferSource();
  source.buffer = noiseOf(context);
  source.loop = true;
  source.start(0, offsetSeconds);
  return source;
};

/** Moves `param` towards `value`, rather than to it, so a setting that jumps does not click. */
export const approach = (param: AudioParam, value: number, context: BaseAudioContext): void => {
  param.setTargetAtTime(value, context.currentTime, SMOOTHING_SECONDS);
};
