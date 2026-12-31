import { mountSocket } from '../../../tools/content/lib/power-socket.ts';

// An electric fence (#2317): panels and a gate that join into a run, and the energiser that makes the run live.
// See-through pieces of thin parts, so every block holding any wire or bar stops a body.
const post = '#6f767a';
const wire = '#c2c7ca';
const insulator = '#e6dcb2';
const casing = '#c9a22a';
const dark = '#26282a';

// Weak against blows, or a shambler's strength would not get past the steel.
const breach = { durability: 120, minimumStrength: 1.5 };

const wireHeights = Array.from({ length: 8 }, (_, i) => 0.2 + i * 0.5);

// Taking a piece apart recovers a skill-rolled share, always of less than it cost to build.
const recovered = [0.5, 0.6, 0.7, 0.8, 0.9, 1];
const takeApart = (timeGameMinutes: number, yields: Record<string, number>) => ({
  yield: {
    timeGameMinutes,
    skill: 'mechanics',
    yields: Object.entries(yields).map(([item, count]) => ({ item, count, fractions: recovered, rounding: 'floor' })),
  },
});

const parts = (counts: Record<string, number>) => Object.entries(counts).map(([item, count]) => [{ item, count }]);

// Any hand with some mechanical practice knows the fence, as the siren.
const work = (id: string, timeGameMinutes: number, components: Record<string, number>) => ({
  id,
  category: 'fixtures',
  tags: ['electrical', 'metal'],
  searchTerms: ['fence'],
  timeGameMinutes,
  coreStage: 2,
  skillUnlock: { skill: 'mechanics', level: 1 },
  skills: { mechanics: 1 },
  qualities: { screwing: 1 },
  components: parts(components),
});

const build = (entity: string, timeGameMinutes: number, components: Record<string, number>) => ({
  ...work(`build_${entity}`, timeGameMinutes, components),
  result: { entity, count: 1 },
  placementReviewOrder: 'review-first',
});

const repair = (entity: string, timeGameMinutes: number, components: Record<string, number>) => ({
  ...work(`repair_${entity}`, timeGameMinutes, components),
  category: 'repair_electrical',
  kind: 'repair',
  result: { item: 'scrap_steel', count: 1 },
  repair: { entity, skill: 'mechanics', amount: 20, perSkill: 10 },
});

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
  amplification: 50,
  ...overrides,
});

export default {
  furniture: [
    {
      id: 'fence_panel',
      name: 'Fence panel',
      size: [4, 4, 1],
      color: post,
      material: 'steel',
      massKg: 28,
      breach,
      fence: true,
      seeThrough: true,
      upright: true,
      moveSounds: { drag: 'furniture_drag', lift: 'furniture_scrape' },
      ruin: { debris: [{ item: 'scrap_steel', count: 1 }] },
      takeApart: takeApart(10, { scrap_steel: 2, copper_wire: 1 }),
      solidFill: 0.001,
      shape: [
        ...[0, 3.88].map((x) => ({ position: [x, 0, 0.44], size: [0.12, 4, 0.12] })),
        { position: [1.98, 0, 0.48], size: [0.04, 3.75, 0.04] },
        ...wireHeights.map((y) => ({ position: [0.12, y, 0.48], size: [3.76, 0.04, 0.04], color: wire })),
        ...wireHeights.flatMap((y) =>
          [0.12, 3.78].map((x) => ({ position: [x, y - 0.03, 0.45], size: [0.1, 0.1, 0.1], color: insulator })),
        ),
      ],
    },
    {
      id: 'fence_gate',
      name: 'Fence gate',
      size: [2, 4, 1],
      color: post,
      material: 'steel',
      breach,
      fence: true,
      seeThrough: true,
      door: { methods: {}, handlingSimSeconds: 1 },
      takeApart: takeApart(15, { scrap_steel: 2 }),
      // The leaf is its bars: a frame, five uprights and a pull by the free edge.
      shape: [
        ...[0, 1.9].map((x) => ({ position: [x, 0.1, 0.45], size: [0.1, 3.8, 0.1] })),
        ...[0.1, 1.9, 3.8].map((y) => ({ position: [0.1, y, 0.45], size: [1.8, 0.1, 0.1] })),
        ...[0.38, 0.68, 0.98, 1.28, 1.58].map((x) => ({
          position: [x, 0.2, 0.48],
          size: [0.04, 3.6, 0.04],
          color: wire,
        })),
        { position: [1.7, 1.9, 0.4], size: [0.14, 0.3, 0.2], color: insulator },
      ],
    },
    {
      id: 'fence_energiser',
      name: 'Fence energiser',
      size: [1, 3, 1],
      color: post,
      material: 'steel',
      // As heavy as a panel: a blow that shoved it out of the run would leave the whole fence dead.
      massKg: 28,
      breach: { durability: 60, minimumStrength: 1.5 },
      fence: true,
      upright: true,
      moveSounds: { drag: 'furniture_drag', lift: 'furniture_scrape' },
      takeApart: takeApart(15, { scrap_steel: 1, copper_wire: 1 }),
      power: {
        device: 'fence_energiser',
        fuelLitres: 0,
        enabled: false,
        sockets: [mountSocket([0.5, 1.75, 0.28], '-z')],
      },
      solidFill: 0.01,
      shape: [
        { position: [0.3, 0, 0.3], size: [0.4, 0.08, 0.4], color: dark },
        { position: [0.43, 0.08, 0.43], size: [0.14, 1.42, 0.14] },
        { position: [0.15, 1.5, 0.28], size: [0.7, 0.9, 0.44], color: casing },
        { position: [0.6, 2.05, 0.23], size: [0.12, 0.2, 0.05], color: '#a8432f' },
        { position: [0.24, 2.1, 0.26], size: [0.24, 0.16, 0.02], color: dark },
        { position: [0.44, 2.4, 0.44], size: [0.12, 0.2, 0.12], color: insulator },
        { position: [0.47, 2.6, 0.47], size: [0.06, 0.4, 0.06], color: wire },
      ],
    },
  ],
  powerDevices: [
    {
      id: 'fence_energiser',
      kind: 'consumer',
      priority: 1,
      demandWatts: 100,
      hum: { sound: 'fence_tick', radiusMetres: 4 },
      shock: { damage: 5, kind: 'heat', sound: 'fence_zap' },
    },
  ],
  recipes: [
    build('fence_panel', 30, { scrap_steel: 3, copper_wire: 2, fastener_pack: 1 }),
    build('fence_gate', 40, { scrap_steel: 3, fastener_pack: 2 }),
    build('fence_energiser', 40, { circuit_board: 1, scrap_steel: 2, copper_wire: 2, fastener_pack: 1 }),
    repair('fence_panel', 10, { scrap_steel: 1, copper_wire: 1 }),
    repair('fence_gate', 10, { scrap_steel: 1, fastener_pack: 1 }),
    repair('fence_energiser', 15, { circuit_board: 1, copper_wire: 1 }),
  ],
  sounds: [
    {
      id: 'fence_tick',
      description: 'A running fence energiser ticks.',
      gain: 0.25,
      referenceMetres: 2,
      pitchJitter: [1, 1],
      gainJitter: [1, 1],
      minIntervalSimSeconds: 0,
      category: 'world',
      noise: { enabled: false, radiusMetres: 1 },
      // Once a second a square wave sweeps down to nothing: a few cycles heard as one tick, then silence.
      variants: [
        {
          recipe: 'hum',
          jfxr: jfxr('Tick', {
            waveform: 'square',
            frequency: 900,
            frequencySweep: -10_000,
            frequencyDeltaSweep: -10_000,
            repeatFrequency: 1,
            sustain: 1,
            decay: 0,
            highPassCutoff: 800,
            lowPassCutoff: 6000,
            amplification: 100,
          }),
        },
      ],
    },
    {
      id: 'fence_zap',
      description: 'A live fence discharges into whatever struck it.',
      gain: 0.8,
      referenceMetres: 3,
      pitchJitter: [0.92, 1.08],
      gainJitter: [0.9, 1.1],
      minIntervalSimSeconds: 0.05,
      category: 'world',
      noise: { enabled: true, radiusMetres: 30 },
      variants: [
        {
          recipe: 'one_shot',
          jfxr: jfxr('Zap', {
            waveform: 'whitenoise',
            frequency: 2400,
            sustain: 0.06,
            sustainPunch: 40,
            decay: 0.14,
            tremoloDepth: 90,
            tremoloFrequency: 70,
            highPassCutoff: 900,
            lowPassCutoff: 7000,
            amplification: 90,
          }),
        },
      ],
    },
  ],
};
