// Heather compresses softly into dry brush (heavier drag for shamblers); wet mud presses and releases slowly.
const step = (name: string, params: Record<string, number | string>) => ({
  recipe: name,
  jfxr: {
    _version: 1,
    _name: name,
    _locked: [],
    sampleRate: 44_100,
    interpolateNoise: true,
    normalization: true,
    amplification: 85,
    harmonics: 0,
    tremoloDepth: 0,
    vibratoDepth: 0,
    ...params,
  },
});
const heatherBrush = {
  light: {
    attack: 0.024,
    sustain: 0.048,
    sustainPunch: 10,
    decay: 0.115,
    tremoloDepth: 14,
    tremoloFrequency: 19,
    frequency: 2600,
    frequencySweep: -1100,
    highPassCutoff: 240,
    lowPassCutoff: 3100,
    lowPassCutoffSweep: -1500,
  },
  heavy: {
    attack: 0.036,
    sustain: 0.082,
    sustainPunch: 14,
    decay: 0.175,
    tremoloDepth: 24,
    tremoloFrequency: 22,
    frequency: 2100,
    frequencySweep: -900,
    highPassCutoff: 150,
    lowPassCutoff: 2500,
    lowPassCutoffSweep: -1250,
  },
};
const heatherRustle = {
  light: {
    attack: 0.028,
    sustain: 0.052,
    sustainPunch: 6,
    decay: 0.125,
    tremoloDepth: 20,
    tremoloFrequency: 24,
    frequency: 3100,
    frequencySweep: -900,
    highPassCutoff: 290,
    lowPassCutoff: 3400,
    lowPassCutoffSweep: -1450,
  },
  heavy: {
    attack: 0.044,
    sustain: 0.092,
    sustainPunch: 8,
    decay: 0.19,
    tremoloDepth: 30,
    tremoloFrequency: 25,
    frequency: 2450,
    frequencySweep: -850,
    highPassCutoff: 175,
    lowPassCutoff: 2800,
    lowPassCutoffSweep: -1350,
  },
};
export const heather = (heavy: boolean) => {
  const weight = heavy ? 'heavy' : 'light';
  return [
    step('brush', { waveform: 'pinknoise', ...heatherBrush[weight] }),
    step('rustle', { waveform: 'pinknoise', ...heatherRustle[weight] }),
  ];
};
export const mud = (heavy: boolean) => [
  step('press', {
    waveform: 'brownnoise',
    attack: 0.009,
    sustain: 0.06,
    sustainPunch: 48,
    decay: heavy ? 0.16 : 0.105,
    frequency: heavy ? 950 : 1400,
    frequencySweep: -610,
    highPassCutoff: 65,
    lowPassCutoff: 920,
    lowPassCutoffSweep: -480,
  }),
  step('sink', {
    waveform: 'brownnoise',
    attack: 0.014,
    sustain: 0.048,
    sustainPunch: 52,
    decay: heavy ? 0.18 : 0.125,
    frequency: heavy ? 1200 : 1650,
    frequencySweep: -740,
    highPassCutoff: 80,
    lowPassCutoff: 1100,
    lowPassCutoffSweep: -570,
  }),
];
