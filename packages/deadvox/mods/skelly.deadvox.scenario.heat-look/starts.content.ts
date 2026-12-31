import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const site = 'heat_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };

const palette = {
  '=': 'concrete',
  '.': 'air',
  S: { furniture: 'site_saw_bench', facing: 's' },
  W: { furniture: 'wood_stove', facing: 's' },
  G: { furniture: 'fuel_generator', fixed: true, facing: 's' },
};

const size: Vec3 = [14, 6, 8];
const pieces: [string, [number, number], Vec3][] = [
  ['S', [5, 3], [4, 2, 2]],
  ['W', [2, 3], [2, 3, 2]],
  ['W', [10, 3], [2, 3, 2]],
  ['G', [12, 6], [2, 2, 2]],
];
/** A floor slab, in blocks, with each piece filling the cells it takes. */
const layers = Array.from(new Array(size[1]).keys(), (y) =>
  Array.from(new Array(size[2]).keys(), (z) =>
    Array.from(new Array(size[0]).keys(), (x) => {
      if (y === 0) {
        return '=';
      }
      const piece = pieces.find(
        ([, [px, pz], [across, tall, deep]]) => x >= px && x < px + across && y <= tall && z >= pz && z < pz + deep,
      );
      return piece?.[0] ?? '.';
    }).join(''),
  ),
);

/** The yard's corner in metres; a block is half a metre. */
const origin: Vec3 = [-3.5, 21, -5];
/** A block of the yard as a world block. */
const block = (x: number, z: number): Vec3 => [origin[0] * 2 + x, origin[1] * 2 + 1, origin[2] * 2 + z];
/** A stack on the floor in front of the player. */
const pile = (id: string, item: string, count: number, x: number) => ({
  id,
  item,
  count,
  destination: { kind: 'pile' as const, pos: [x, origin[1] * 2 + 1, -4] as Vec3 },
});

/**
 * Test recipes. The fixture's top skill halves their time, which must stay longer than a stick burns so that a single
 * stick runs out under the work.
 */
const heatRecipe = (id: string, extra: object) => ({
  id,
  searchTerms: ['heat test'],
  timeGameMinutes: 14,
  skillUnlock: { skill: 'crafting', level: 0 },
  skills: { crafting: 0 },
  qualities: {},
  heat: { level: 1 },
  ...extra,
});

export default {
  recipes: [
    heatRecipe('heat_look_by_hand', {
      category: 'materials',
      tags: ['wood'],
      result: { item: 'wooden_plank', count: 1 },
      components: [[{ item: 'stick', count: 2 }]],
    }),
    heatRecipe('heat_look_on_machine', {
      category: 'materials',
      tags: ['metal'],
      result: { item: 'nails', count: 1 },
      workstation: 'saw_bench',
      components: [[{ item: 'scrap_steel', count: 1 }]],
    }),
  ],
  templates: [{ id: 'heat_look_yard', size, lootContext, palette, layers }],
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
      buildings: [{ template: 'heat_look_yard', grid: 'heat_look_yard', position: origin, rotation: 0 }],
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
        switches: [{ furniture: 'fuel_generator', at: block(12, 6), enabled: true }],
        kit: [
          ...fixtureBase.kit,
          pile('sticks', 'stick', 6, -2),
          pile('more_sticks', 'stick', 6, -2),
          pile('offcuts', 'wood_offcut', 4, -1),
          pile('scrap', 'scrap_steel', 5, 1),
          // One ignition left; the matches in the fixture kit are the fresh igniter.
          { ...pile('spent_lighter', 'lighter', 1, 0), fill: 0.01 },
        ],
      }),
    ),
  ],
};
