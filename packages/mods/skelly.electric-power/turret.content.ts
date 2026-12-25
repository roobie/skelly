import { mountSocket } from '../../../tools/content/lib/power-socket.ts';

// Painted metal: the post, the arms and the foot read as dark grey by day, not as black.
const steel = '#81878b';
const foot = '#6c757b';
const dark = '#252b33';
const casing = '#6f7a6a';

const jfxr = (name: string, overrides: Record<string, number | string | boolean>) => ({
  _version: 1,
  _name: name,
  _locked: [],
  sampleRate: 44_100,
  attack: 0,
  sustain: 0.05,
  sustainPunch: 0,
  decay: 0.1,
  tremoloDepth: 0,
  tremoloFrequency: 10,
  frequency: 200,
  frequencySweep: 0,
  frequencyDeltaSweep: 0,
  repeatFrequency: 0,
  frequencyJump1Onset: 33,
  frequencyJump1Amount: 0,
  frequencyJump2Onset: 66,
  frequencyJump2Amount: 0,
  harmonics: 0,
  harmonicsFalloff: 0.5,
  waveform: 'sine',
  interpolateNoise: true,
  vibratoDepth: 0,
  vibratoFrequency: 10,
  squareDuty: 50,
  squareDutySweep: 0,
  flangerOffset: 0,
  flangerOffsetSweep: 0,
  bitCrush: 16,
  bitCrushSweep: 0,
  lowPassCutoff: 22_050,
  lowPassCutoffSweep: 0,
  highPassCutoff: 0,
  highPassCutoffSweep: 0,
  compression: 1,
  normalization: true,
  amplification: 100,
  ...overrides,
});

const parts = (counts: Record<string, number>) => Object.entries(counts).map(([item, count]) => [{ item, count }]);

// Any hand with some mechanical practice can mend one, as with the siren: the rare thing is the emitter, not a secret.
const work = (id: string, timeGameMinutes: number, components: Record<string, number>) => ({
  id,
  category: 'fixtures',
  tags: ['electrical', 'metal'],
  searchTerms: ['turret', 'laser'],
  timeGameMinutes,
  skillUnlock: { skill: 'mechanics', level: 1 },
  skills: { mechanics: 1 },
  qualities: { screwing: 1 },
  components: parts(components),
});

// The emitter always comes out whole; the rest is a skill-rolled share.
const recovered = (item: string, count: number) => ({
  item,
  count,
  fractions: [0.5, 0.6, 0.7, 0.8, 0.9, 1],
  rounding: 'floor',
});

export default {
  furniture: [
    {
      id: 'laser_turret',
      name: 'Laser turret',
      size: [1, 3, 1],
      color: steel,
      material: 'steel',
      massKg: 18,
      breach: { durability: 1300, minimumStrength: 2 },
      upright: true,
      moveSounds: { drag: 'furniture_drag', lift: 'furniture_scrape' },
      ruin: { debris: [{ item: 'scrap_steel', count: 2 }] },
      takeApart: {
        yield: {
          timeGameMinutes: 15,
          skill: 'mechanics',
          yields: [
            // Rounded up, so the one emitter comes back at any skill.
            { item: 'laser_emitter', count: 1, fractions: [0.9, 1], rounding: 'ceil' },
            recovered('circuit_board', 2),
            recovered('glass_lens', 1),
            recovered('scrap_steel', 4),
            recovered('copper_wire', 3),
          ],
        },
      },
      // The inlet is on the back of the power box, away from what it watches.
      power: {
        device: 'laser_turret',
        fuelLitres: 0,
        enabled: false,
        sockets: [mountSocket([0.5, 0.95, 0.74], '+z')],
        instruments: {
          kind: 'turret',
          // A turntable on the post and the two arms the head swings in.
          yoke: [
            { position: [0, -0.43, 0], size: [0.34, 0.14, 0.34], color: dark },
            { position: [0, -0.32, 0.05], size: [0.76, 0.08, 0.16], color: steel },
            ...[-0.34, 0.34].map((x) => ({ position: [x, -0.14, 0.05], size: [0.08, 0.36, 0.16], color: steel })),
          ],
          head: [
            { position: [0, 0, 0.04], size: [0.56, 0.38, 0.62], color: casing },
            { position: [0, 0.22, 0.1], size: [0.42, 0.07, 0.4], color: dark },
            { position: [0, 0, -0.35], size: [0.3, 0.3, 0.16], color: dark },
            { position: [0, 0, 0.39], size: [0.4, 0.26, 0.08], color: dark },
          ],
          lens: {
            position: [0, 0, -0.44],
            size: [0.2, 0.2, 0.1],
            color: '#2a0d0d',
            glow: '#ff2a1a',
            guard: 0.45,
            locked: 3,
          },
          beam: {
            widthMetres: 0.035,
            lifeRealSeconds: 0.12,
            flashRadiusMetres: 0.055,
            flashLifeRealSeconds: 0.06,
            light: { intensity: 4, radiusMetres: 5 },
          },
        },
      },
      turret: {
        pivot: [0.5, 2.5, 0.5],
        lensBlocks: 0.5,
        rangeMetres: 20,
        wedge: { widthDegrees: 120, downDegrees: 60, upDegrees: 45 },
        turnDegreesPerSimSecond: 120,
        lockSimSeconds: 0.8,
        intervalSimSeconds: 1,
        holdFireClearanceMetres: 0.5,
        beam: { damage: 30, kind: 'heat', sound: 'laser_turret_shot', color: '#ff2a1a' },
      },
      solidFill: 0.01,
      // Nothing stands in the top cell, where the head turns.
      shape: [
        { position: [0.08, 0, 0.08], size: [0.84, 0.1, 0.84], color: foot },
        { position: [0.4, 0.1, 0.4], size: [0.2, 1.9, 0.2] },
        { position: [0.3, 0.7, 0.55], size: [0.4, 0.5, 0.19], color: casing },
      ],
    },
  ],
  powerDevices: [
    {
      id: 'laser_turret',
      kind: 'consumer',
      priority: 2,
      demandWatts: 600,
      // For the player to tell a live turret from a dead one, without giving the home away.
      hum: { sound: 'laser_turret_hum', radiusMetres: null },
    },
  ],
  recipes: [
    {
      ...work('repair_laser_turret', 15, { circuit_board: 1, copper_wire: 1 }),
      category: 'repair_electrical',
      kind: 'repair',
      result: { item: 'scrap_steel', count: 1 },
      repair: { entity: 'laser_turret', skill: 'mechanics', amount: 20, perSkill: 10 },
    },
  ],
  sounds: [
    {
      id: 'laser_turret_shot',
      description: 'A laser turret fires with a sharp electric crack.',
      gain: 0.7,
      referenceMetres: 4,
      pitchJitter: [0.96, 1.04],
      gainJitter: [0.9, 1],
      minIntervalSimSeconds: 0,
      category: 'world',
      noise: { enabled: true, radiusMetres: 60 },
      variants: [
        {
          recipe: 'one_shot',
          jfxr: jfxr('Laser crack', {
            sustain: 0.02,
            sustainPunch: 60,
            decay: 0.16,
            frequency: 2400,
            frequencySweep: -2100,
            waveform: 'sawtooth',
            lowPassCutoff: 9000,
            highPassCutoff: 300,
          }),
        },
      ],
    },
    {
      id: 'laser_turret_hum',
      description: 'A laser turret on guard hums faintly.',
      gain: 0.12,
      referenceMetres: 1,
      pitchJitter: [1, 1],
      gainJitter: [1, 1],
      minIntervalSimSeconds: 0,
      category: 'world',
      noise: { enabled: false, radiusMetres: 1 },
      variants: [
        {
          recipe: 'hum',
          jfxr: jfxr('Laser hum', { sustain: 1, decay: 0, frequency: 120, waveform: 'triangle', lowPassCutoff: 900 }),
        },
      ],
    },
  ],
};
