{
  sounds: [
    {
      id: 'furniture_scrape',
      description: 'Lift a crate or other small piece, or set it down.',
      variants: ['assets/audio/door_blocked_close-01.ogg'], gain: 0.7,
      pitchJitter: [0.7, 0.8], gainJitter: [0.9, 1.1], minIntervalSimSeconds: 0.2,
      category: 'world', noise: { enabled: true, radiusMetres: 20 },
    },
    {
      id: 'furniture_drag',
      description: 'Push or drag an oversized piece of furniture across the floor.',
      variants: ['assets/audio/door_blocked_close-01.ogg'], gain: 1,
      pitchJitter: [0.55, 0.65], gainJitter: [0.9, 1.1], minIntervalSimSeconds: 0,
      category: 'world', noise: { enabled: true, radiusMetres: 30 },
    },
    {
      id: 'bash_no_damage',
      description: 'Land a blow on a block or piece without damaging it.',
      variants: [{
        recipe: 'dull_thud',
        jfxr: { _version: 1, _name: 'Dull thud', _locked: [], sampleRate: 44100, attack: 0, sustain: 0.02, sustainPunch: 20, decay: 0.18, tremoloDepth: 0, tremoloFrequency: 0, frequency: 120, frequencySweep: -60, frequencyDeltaSweep: 0, repeatFrequency: 0, frequencyJump1Onset: 33, frequencyJump1Amount: 0, frequencyJump2Onset: 66, frequencyJump2Amount: 0, harmonics: 1, harmonicsFalloff: 0.5, waveform: 'brownnoise', interpolateNoise: true, vibratoDepth: 0, vibratoFrequency: 10, squareDuty: 50, squareDutySweep: 0, flangerOffset: 0, flangerOffsetSweep: 0, bitCrush: 16, bitCrushSweep: 0, lowPassCutoff: 700, lowPassCutoffSweep: 0, highPassCutoff: 0, highPassCutoffSweep: 0, compression: 1, normalization: true, amplification: 110 },
      }],
      gain: 0.9, pitchJitter: [0.55, 0.65], gainJitter: [0.9, 1.1], minIntervalSimSeconds: 0,
      category: 'world', noise: { enabled: true, radiusMetres: 40 },
    },
    {
      id: 'bash_damage',
      description: 'Damage a block or piece with a blow.',
      variants: [{
        recipe: 'crash',
        jfxr: { _version: 1, _name: 'Crash', _locked: [], sampleRate: 44100, attack: 0, sustain: 0.04, sustainPunch: 50, decay: 0.45, tremoloDepth: 0, tremoloFrequency: 0, frequency: 800, frequencySweep: -1200, frequencyDeltaSweep: -1800, repeatFrequency: 0, frequencyJump1Onset: 33, frequencyJump1Amount: 0, frequencyJump2Onset: 66, frequencyJump2Amount: 0, harmonics: 3, harmonicsFalloff: 0.5, waveform: 'pinknoise', interpolateNoise: true, vibratoDepth: 0, vibratoFrequency: 10, squareDuty: 50, squareDutySweep: 0, flangerOffset: 0, flangerOffsetSweep: 0, bitCrush: 16, bitCrushSweep: 0, lowPassCutoff: 8000, lowPassCutoffSweep: -6000, highPassCutoff: 80, highPassCutoffSweep: 0, compression: 0.9, normalization: true, amplification: 100 },
      }],
      gain: 0.9, pitchJitter: [0.55, 0.65], gainJitter: [0.9, 1.1], minIntervalSimSeconds: 0,
      category: 'world', noise: { enabled: true, radiusMetres: 40 },
    },
    {
      id: 'torch_cut',
      description: 'Cut into steel with a gas torch, once each strike.',
      variants: ['assets/audio/door_blocked_close-01.ogg'], gain: 0.6,
      pitchJitter: [1.3, 1.45], gainJitter: [0.9, 1.1], minIntervalSimSeconds: 0,
      category: 'world', noise: { enabled: true, radiusMetres: 30 },
    },
  ],
}
