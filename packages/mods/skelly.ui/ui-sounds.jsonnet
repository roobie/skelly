{
  sounds: [{
    id: 'player_nope',
    description: 'Try an action the character cannot complete.',
    variants: ['assets/audio/player-nope-01.ogg'],
    gain: 0.5,
    pitchJitter: [1, 1],
    gainJitter: [1, 1],
    minIntervalSimSeconds: 0.75,
    category: 'body',
    noise: { enabled: false, radiusMetres: 1 },
  }] + [
    {
      id: 'diff_lock_release',
      description: 'Hold the differential locks key at a car\'s wheel.',
      variants: [{
        recipe: 'clack',
        jfxr: { _version: 1, _name: 'Lock release', _locked: [], sampleRate: 44100, attack: 0, sustainPunch: 80, decay: 0.16, tremoloDepth: 0, tremoloFrequency: 10, frequencySweep: 0, frequencyDeltaSweep: 0, repeatFrequency: 0, harmonics: 0, interpolateNoise: true, waveform: 'brownnoise', lowPassCutoff: 2200, highPassCutoff: 60, compression: 0.8, normalization: true, amplification: 100, frequency: 260, sustain: 0.02 },
      }],
      gain: 0.5, pitchJitter: [1, 1], gainJitter: [1, 1], minIntervalSimSeconds: 0,
      category: 'world', noise: { enabled: false, radiusMetres: 1 },
    },
    {
      id: 'diff_lock_engage_1',
      description: 'Tap the locks key for a car\'s first stage.',
      variants: [{
        recipe: 'detent',
        jfxr: { _version: 1, _name: 'Lock detents 1', _locked: [], sampleRate: 44100, attack: 0, sustainPunch: 0, decay: 0, tremoloDepth: 100, tremoloFrequency: 10, frequencySweep: 0, frequencyDeltaSweep: 0, repeatFrequency: 0, harmonics: 0, interpolateNoise: true, waveform: 'pinknoise', lowPassCutoff: 3200, highPassCutoff: 300, compression: 0.8, normalization: true, amplification: 100, frequency: 900, sustain: 0.1 },
      }],
      gain: 0.5, pitchJitter: [1, 1], gainJitter: [1, 1], minIntervalSimSeconds: 0,
      category: 'world', noise: { enabled: false, radiusMetres: 1 },
    },
    {
      id: 'diff_lock_engage_2',
      description: 'Tap the locks key for a car\'s second stage.',
      variants: [{
        recipe: 'detent',
        jfxr: { _version: 1, _name: 'Lock detents 2', _locked: [], sampleRate: 44100, attack: 0, sustainPunch: 0, decay: 0, tremoloDepth: 100, tremoloFrequency: 10, frequencySweep: 0, frequencyDeltaSweep: 0, repeatFrequency: 0, harmonics: 0, interpolateNoise: true, waveform: 'pinknoise', lowPassCutoff: 3200, highPassCutoff: 300, compression: 0.8, normalization: true, amplification: 100, frequency: 900, sustain: 0.2 },
      }],
      gain: 0.5, pitchJitter: [1, 1], gainJitter: [1, 1], minIntervalSimSeconds: 0,
      category: 'world', noise: { enabled: false, radiusMetres: 1 },
    },
    {
      id: 'diff_lock_engage_3',
      description: 'Tap the locks key for a car\'s third stage.',
      variants: [{
        recipe: 'detent',
        jfxr: { _version: 1, _name: 'Lock detents 3', _locked: [], sampleRate: 44100, attack: 0, sustainPunch: 0, decay: 0, tremoloDepth: 100, tremoloFrequency: 10, frequencySweep: 0, frequencyDeltaSweep: 0, repeatFrequency: 0, harmonics: 0, interpolateNoise: true, waveform: 'pinknoise', lowPassCutoff: 3200, highPassCutoff: 300, compression: 0.8, normalization: true, amplification: 100, frequency: 900, sustain: 0.3 },
      }],
      gain: 0.5, pitchJitter: [1, 1], gainJitter: [1, 1], minIntervalSimSeconds: 0,
      category: 'world', noise: { enabled: false, radiusMetres: 1 },
    },
  ],
}
