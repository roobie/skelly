import { mountSocket } from '../../../tools/content/lib/power-socket.ts';

const red = '#bf3621';
const grille = '#252b33';

export default {
  furniture: [
    {
      id: 'siren',
      name: 'Siren',
      size: [1, 3, 1],
      color: '#81878b',
      material: 'steel',
      massKg: 16,
      breach: { durability: 1300, minimumStrength: 2 },
      moveSounds: { drag: 'furniture_drag', lift: 'furniture_scrape' },
      // The inlet is on the control box's face.
      power: { device: 'siren', fuelLitres: 0, enabled: false, sockets: [mountSocket([0.5, 1.12, 0.21], '-z')] },
      solidFill: 0.01,
      shape: [
        { position: [0.05, 0, 0.05], size: [0.9, 0.1, 0.9], color: grille },
        { position: [0.4, 0.1, 0.4], size: [0.2, 1.9, 0.2] },
        { position: [0.3, 0.9, 0.21], size: [0.4, 0.55, 0.19], color: red },
        { position: [0.22, 2, 0.22], size: [0.56, 0.85, 0.56], color: grille },
        ...Array.from({ length: 4 }, (_, i) => ({
          position: [0.1, 2.04 + i * 0.24, 0.1],
          size: [0.8, 0.09, 0.8],
          color: red,
        })),
        { position: [0.25, 2.85, 0.25], size: [0.5, 0.12, 0.5], color: red },
      ],
    },
  ],
  powerDevices: [
    {
      id: 'siren',
      kind: 'consumer',
      priority: 1,
      demandWatts: 200,
      hum: { sound: 'siren_wail', radiusMetres: 100, provokesAttack: true },
    },
  ],
  recipes: [
    {
      id: 'build_siren',
      category: 'fixtures',
      tags: ['electrical', 'metal'],
      searchTerms: ['build', 'decoy'],
      result: { entity: 'siren', count: 1 },
      placementReviewOrder: 'review-first',
      timeGameMinutes: 30,
      coreStage: 2,
      skillUnlock: { skill: 'mechanics', level: 1 },
      skills: { mechanics: 1 },
      qualities: { screwing: 1 },
      components: [
        [{ item: 'scrap_steel', count: 2 }],
        [{ item: 'copper_wire', count: 1 }],
        [{ item: 'fastener_pack', count: 1 }],
      ],
    },
  ],
  sounds: [
    {
      id: 'siren_wail',
      description: 'A powered siren sounds continuously.',
      gain: 0.35,
      referenceMetres: 6,
      pitchJitter: [1, 1],
      gainJitter: [1, 1],
      minIntervalSimSeconds: 0,
      category: 'world',
      noise: { enabled: false, radiusMetres: 1 },
      variants: [
        {
          recipe: 'hum',
          // An air-raid siren's slow, hollow rise and fall, from about 350 to 700 Hz. The loop holds one whole sweep and
          // a whole number of tone cycles, so it restarts in phase.
          jfxr: {
            _version: 1,
            _name: 'Siren',
            _locked: [],
            sampleRate: 44_100,
            attack: 0,
            sustain: 5,
            sustainPunch: 0,
            decay: 0,
            tremoloDepth: 0,
            tremoloFrequency: 2,
            frequency: 700,
            frequencySweep: 0,
            frequencyDeltaSweep: 0,
            repeatFrequency: 0,
            frequencyJump1Onset: 33,
            frequencyJump1Amount: 0,
            frequencyJump2Onset: 66,
            frequencyJump2Amount: 0,
            harmonics: 0,
            harmonicsFalloff: 0.5,
            waveform: 'square',
            interpolateNoise: true,
            vibratoDepth: 350,
            vibratoFrequency: 0.2,
            squareDuty: 30,
            squareDutySweep: 0,
            flangerOffset: 0,
            flangerOffsetSweep: 0,
            bitCrush: 16,
            bitCrushSweep: 0,
            lowPassCutoff: 2500,
            lowPassCutoffSweep: 0,
            highPassCutoff: 0,
            highPassCutoffSweep: 0,
            compression: 1,
            normalization: true,
            amplification: 100,
          },
        },
      ],
    },
  ],
};
