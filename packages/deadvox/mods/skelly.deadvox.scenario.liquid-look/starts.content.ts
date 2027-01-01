import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const site = 'liquid_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };
const brew = 'liquid_look_brew';
const oil = 'liquid_look_oil';

const ML = 1000;
const CAPACITY = 500 * ML;

/** A test flask; one step takes two seconds, so a finished step and a broken-off one are easy to tell apart. */
const flask = (id: string, name: string, accepts: readonly string[], initialContents: object) => ({
  id,
  name,
  category: 'tool',
  size: [1, 2],
  weight: 200,
  workInProgress: false,
  vessel: {
    capacityMicrolitres: CAPACITY,
    accepts,
    initialContents,
    pour: { incrementMicrolitres: 100 * ML, microlitresPerSimSecond: 50 * ML },
  },
});
const filled = (liquid: string, volumeMicrolitres: number) => ({ kind: 'filled', liquid, volumeMicrolitres });

const palette = {
  '=': 'concrete',
  '.': 'air',
  '~': 'liquid_look_pool',
  G: { furniture: 'fuel_generator', fixed: true, facing: 's' },
  C: { furniture: 'wood_stove', facing: 's' },
};

const size: Vec3 = [14, 4, 10];
/** Each piece with its cell in the yard and the cells it takes. */
const pieces: [string, [number, number], Vec3][] = [
  ['C', [6, 2], [2, 3, 2]],
  ['G', [10, 6], [2, 2, 2]],
];
const cellAt = (x: number, y: number, z: number): string => {
  // The pool lies in the floor, over the ground: a block deep.
  const pool = x >= 5 && x <= 9 && z >= 4 && z <= 5;
  if (y === 0) {
    return pool ? '~' : '=';
  }
  // One end of the pool is roofed over.
  if (y === 1 && pool && x === 9) {
    return '=';
  }
  const piece = pieces.find(
    ([, [px, pz], [across, tall, deep]]) => x >= px && x < px + across && y <= tall && z >= pz && z < pz + deep,
  );
  return piece?.[0] ?? '.';
};
const layers = Array.from(new Array(size[1]).keys(), (y) =>
  Array.from(new Array(size[2]).keys(), (z) => Array.from(new Array(size[0]).keys(), (x) => cellAt(x, y, z)).join('')),
);

/** The yard's corner in metres; a block is half a metre. */
const origin: Vec3 = [-3.5, 21, -5];
/** A stack on the floor by the player, `x` and `z` in world blocks. */
const pile = (id: string, item: string, [x, z]: readonly [number, number], count = 1) => ({
  id,
  item,
  count,
  destination: { kind: 'pile' as const, pos: [x, origin[1] * 2 + 1, z] as Vec3 },
});

export default {
  liquids: [
    { id: brew, name: 'Test brew', densityGramsPerMillilitre: 1 },
    { id: oil, name: 'Test oil', densityGramsPerMillilitre: 1 },
  ],
  blocks: [
    {
      id: 'liquid_look_pool',
      name: 'Test brew pool',
      color: '#7a4f8f',
      material: 'liquid',
      solid: false,
      opaque: false,
      weatherable: false,
      drops: { default: 'item_drop_wood' },
      footsteps: { player: 'footstep_mud' },
      collectsLiquid: brew,
      liquid: {
        eyeClearanceMetres: 0.25,
        pace: [0.7, 0.5, 0.32],
        verticalMetresPerSimSecond: 1,
        surface: { shelf: { brightness: 1.35, pattern: 'noise' }, deep: { brightness: 0.72, pattern: 'none' } },
      },
    },
  ],
  footstepSounds: [
    { id: '8_shambler_liquid_look_pool', family: 'shambler', block: 'liquid_look_pool', sound: 'shambler_step_mud' },
  ],
  items: [
    flask('liquid_look_flask', 'Test flask', [brew, oil], { kind: 'empty' }),
    flask('liquid_look_half', 'Half-full test flask', [brew, oil], filled(brew, CAPACITY / 2)),
    flask('liquid_look_full', 'Full test flask', [brew, oil], filled(brew, CAPACITY)),
    flask('liquid_look_oily', 'Oily test flask', [brew, oil], filled(oil, 100 * ML)),
    flask('liquid_look_oil_flask', 'Oil-only test flask', [oil], { kind: 'empty' }),
    flask('liquid_look_fuel_flask', 'Test fuel flask', ['gasoline'], filled('gasoline', CAPACITY)),
    // A result of its own: a recipe that takes a liquid must not yield an item that can be taken apart again.
    {
      id: 'liquid_look_board',
      name: 'Test board',
      category: 'material',
      size: [1, 3],
      weight: 500,
      workInProgress: false,
    },
  ],
  recipes: [
    {
      id: 'liquid_look_boards',
      category: 'materials',
      tags: ['wood'],
      searchTerms: ['brew test'],
      timeGameMinutes: 2,
      skillUnlock: { skill: 'crafting', level: 0 },
      skills: { crafting: 0 },
      qualities: {},
      result: { item: 'liquid_look_board', count: 1 },
      components: [[{ liquid: brew, volumeMicrolitres: 200 * ML }], [{ item: 'stick', count: 2 }]],
    },
  ],
  templates: [{ id: 'liquid_look_yard', size, lootContext, palette, layers }],
  layouts: [
    {
      id: site,
      bounds: { x0: -32, z0: -32, x1: 32, z1: 32 },
      ground: 21,
      terrain: [],
      woodlands: [],
      tracks: [],
      actors: [],
      lootContext,
      buildings: [{ template: 'liquid_look_yard', grid: 'liquid_look_yard', position: origin, rotation: 0 }],
      player: { position: [0, 21.5, -1.5], bearing: 0 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: site,
        site,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'pack', item: 'school_backpack', destination: { kind: 'worn' as const } },
          { id: 'flask', item: 'liquid_look_flask', destination: { kind: 'hand' as const, role: 'dominant' as const } },
          pile('half', 'liquid_look_half', [-2, -3]),
          pile('full', 'liquid_look_full', [-2, -3]),
          pile('oily', 'liquid_look_oily', [-1, -3]),
          pile('oil_only', 'liquid_look_oil_flask', [-1, -3]),
          { ...pile('broken', 'liquid_look_flask', [1, -3]), condition: 0 },
          pile('fuel', 'liquid_look_fuel_flask', [2, -2]),
          pile('sticks', 'stick', [1, -2], 4),
        ],
      }),
    ),
  ],
};
