// The brush breaks up on contact; the wet step compresses and releases more slowly.
local step(name, params) = {
  recipe: name,
  jfxr: {
    _version: 1, _name: name, _locked: [], sampleRate: 44100,
    interpolateNoise: true, normalization: true, amplification: 85,
    harmonics: 0, tremoloDepth: 0, vibratoDepth: 0,
  } + params,
};
{
  heather(heavy): [
    step('brush', {
      waveform: 'pinknoise', attack: 0.007, sustain: 0.033, sustainPunch: 36,
      decay: if heavy then 0.15 else 0.09,
      frequency: if heavy then 4700 else 6300, frequencySweep: -7400,
      highPassCutoff: if heavy then 230 else 480, lowPassCutoff: 5100, lowPassCutoffSweep: -12500,
    }),
    step('rustle', {
      waveform: 'pinknoise', attack: 0.012, sustain: 0.044, sustainPunch: 24,
      decay: if heavy then 0.135 else 0.085,
      frequency: if heavy then 4200 else 5600, frequencySweep: 4900,
      highPassCutoff: if heavy then 190 else 390, lowPassCutoff: 4200, lowPassCutoffSweep: -8100,
    }),
  ],
  mud(heavy): [
    step('press', {
      waveform: 'brownnoise', attack: 0.009, sustain: 0.06, sustainPunch: 48,
      decay: if heavy then 0.16 else 0.105,
      frequency: if heavy then 950 else 1400, frequencySweep: -3900,
      highPassCutoff: 65, lowPassCutoff: 920, lowPassCutoffSweep: -2600,
    }),
    step('sink', {
      waveform: 'brownnoise', attack: 0.014, sustain: 0.048, sustainPunch: 52,
      decay: if heavy then 0.18 else 0.125,
      frequency: if heavy then 1200 else 1650, frequencySweep: -4700,
      highPassCutoff: 80, lowPassCutoff: 1100, lowPassCutoffSweep: -3200,
    }),
  ],
}
