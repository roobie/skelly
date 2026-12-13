import { heather, mud } from '../../../../tools/content/lib/ground-steps.ts';
import {
  dirt,
  grassSand,
  leaves,
  numbered,
  quietSound,
  stone,
  type Variants,
  wood,
} from '../../../../tools/content/lib/sounds.ts';

const spawnShamblers = "#{debug:true}: Use the debug panel's spawn action to spawn shamblers nearby.";
const shamblerStep = (id: string, surface: string, variants: Variants) => ({
  ...quietSound(
    id,
    `A nearby shambler walks or chases over ${surface}; only the nearest moving shamblers are voiced.`,
    variants,
    { gain: 0.34, pitch: [0.68, 0.82], gainJitter: [0.9, 1.1], interval: 0.12 },
  ),
  debugHint: spawnShamblers,
});

// Every zombie type voices the shambler recordings, pitched and levelled per type.
const voiceVariants = {
  idle: numbered('shambler-idle', [1, 2, 3]),
  alert: numbered('shambler-alert', [4, 5, 6]),
  attack: numbered('shambler-attack', [7, 8, 9]),
  hurt: [...numbered('shambler-hurt', [1]), ...numbered('shambler-hit', [5, 6, 7])],
};
const voiceIntervals = { idle: 0.1, alert: 0.25, attack: 0.25, hurt: 0.08 };
const actions = ['idle', 'alert', 'attack', 'hurt'] as const;
const zombieVoices = (
  type: string,
  descriptions: Record<(typeof actions)[number], string>,
  debugHint: string,
  tuning: typeof shamblerTuning,
) =>
  actions.map((action) => ({
    ...quietSound(`${type}_${action}`, descriptions[action], voiceVariants[action], {
      ...tuning[action],
      interval: voiceIntervals[action],
    }),
    debugHint,
  }));
const spawnType = (type: string) => `#{debug:true}: Use the debug panel's ${type} action to spawn ${type}s nearby.`;
const zombieEvents = (subject: string) => ({
  idle: `${subject} idles nearby.`,
  alert: `${subject} notices you.`,
  attack: `${subject} reaches you and attacks.`,
  hurt: `${subject} is hit by a melee attack.`,
});
const shamblerTuning = {
  idle: { gain: 0.45, pitch: [0.95, 1.05], gainJitter: [0.9, 1.1] },
  alert: { gain: 0.72, pitch: [0.94, 1.06], gainJitter: [0.9, 1.12] },
  attack: { gain: 0.8, pitch: [0.94, 1.06], gainJitter: [0.9, 1.1] },
  hurt: { gain: 0.8, pitch: [0.94, 1.06], gainJitter: [0.9, 1.1] },
};

export default {
  soundFamilies: [{ id: 'shambler' }],
  sounds: [
    shamblerStep('shambler_step_grass', 'grass', grassSand),
    shamblerStep('shambler_step_heather', 'heather', heather(true)),
    shamblerStep('shambler_step_wet_mud', 'wet mud', mud(true)),
    shamblerStep('shambler_step_mud', 'dirt or shallow water', dirt),
    shamblerStep('shambler_step_sand', 'sand', grassSand),
    shamblerStep('shambler_step_stone', 'hard ground', stone),
    shamblerStep('shambler_step_wood', 'planks', wood),
    shamblerStep('shambler_step_leaves', 'fabric or carpet', leaves),
    ...zombieVoices(
      'shambler',
      {
        idle: 'A shambler idles or strolls within hearing range and groans now and then.',
        alert: 'A shambler notices you and starts investigating.',
        attack: 'A shambler reaches you and attacks.',
        hurt: 'A melee attack hits a shambler.',
      },
      spawnShamblers,
      shamblerTuning,
    ),
    ...zombieVoices('amalgam', zombieEvents('An amalgam'), spawnType('amalgam'), shamblerTuning),
    ...zombieVoices('runner', zombieEvents('A runner'), spawnType('runner'), {
      idle: { gain: 0.42, pitch: [1.18, 1.3], gainJitter: [0.9, 1.1] },
      alert: { gain: 0.72, pitch: [1.15, 1.25], gainJitter: [0.9, 1.12] },
      attack: { gain: 0.8, pitch: [1.12, 1.22], gainJitter: [0.9, 1.12] },
      hurt: { gain: 0.8, pitch: [1.15, 1.25], gainJitter: [0.9, 1.12] },
    }),
    ...zombieVoices('crawler', zombieEvents('A crawler'), spawnType('crawler'), {
      idle: { gain: 0.52, pitch: [0.68, 0.78], gainJitter: [0.9, 1.1] },
      alert: { gain: 0.62, pitch: [0.7, 0.8], gainJitter: [0.9, 1.12] },
      attack: { gain: 0.7, pitch: [0.65, 0.75], gainJitter: [0.9, 1.12] },
      hurt: { gain: 0.72, pitch: [0.65, 0.75], gainJitter: [0.9, 1.12] },
    }),
    // The acid zombie's ring-modulated, raised voice sets it apart by ear from every other zombie.
    ...zombieVoices('acid_zombie', zombieEvents('An acid zombie'), spawnType('acid zombie'), {
      idle: { gain: 0.45, pitch: [1.08, 1.16], gainJitter: [0.9, 1.1] },
      alert: { gain: 0.72, pitch: [1.06, 1.14], gainJitter: [0.9, 1.12] },
      attack: { gain: 0.8, pitch: [1.06, 1.14], gainJitter: [0.9, 1.12] },
      hurt: { gain: 0.8, pitch: [1.06, 1.14], gainJitter: [0.9, 1.12] },
    }).map((voice) => ({ ...voice, ringMod: { frequencyHz: 70, depth: 0.7 } })),
  ],
};
