import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const site = 'processor_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };
const kiln = 'processor_look_kiln';

const palette = {
  '=': 'concrete',
  '.': 'air',
  K: { furniture: kiln, facing: 's' },
  // The kiln that stands ready: its charge is in it from the start.
  L: { furniture: kiln, facing: 's', items: [{ item: 'wood_offcut', count: 4 }] },
};

const size: Vec3 = [14, 4, 8];
/** Where each kiln stands, with its palette mark. */
const pieces: [string, number, number][] = [
  ['L', 3, 3],
  ['K', 9, 3],
];
/** A floor slab, in blocks, with each kiln filling the cells it takes. */
const layers = Array.from(new Array(size[1]).keys(), (y) =>
  Array.from(new Array(size[2]).keys(), (z) =>
    Array.from(new Array(size[0]).keys(), (x) => {
      if (y === 0) {
        return '=';
      }
      const standing = pieces.find(([, px, pz]) => x >= px && x < px + 2 && y <= 2 && z >= pz && z < pz + 2);
      return standing ? standing[0] : '.';
    }).join(''),
  ),
);

/** The yard's corner in metres; a block is half a metre. */
const origin: Vec3 = [-3.5, 21, -5];
/** A stack on the floor in front of the player. */
const pile = (id: string, item: string, count: number, x: number) => ({
  id,
  item,
  count,
  destination: { kind: 'pile' as const, pos: [x, origin[1] * 2 + 1, -4] as Vec3 },
});

/** Test recipes, short enough to watch: a game minute passes in a few real seconds. */
const firing = (id: string, extra: object) => ({
  id,
  category: 'materials',
  searchTerms: ['firing test'],
  kind: 'process',
  processor: kiln,
  skillUnlock: { skill: 'crafting', level: 0 },
  skills: { crafting: 0 },
  qualities: {},
  ...extra,
});

export default {
  furniture: [
    {
      id: kiln,
      name: 'Test kiln',
      size: [2, 2, 2],
      color: '#8a4b32',
      material: 'steel',
      massKg: 120,
      breach: { minimumStrength: 1, durability: 4 },
      container: { pockets: [{ grid: [4, 4], handlingSimSeconds: 0.5 }] },
      processor: { pocket: 0 },
      ruin: { debris: [] },
    },
  ],
  recipes: [
    firing('processor_look_long', {
      tags: ['wood'],
      timeGameMinutes: 12,
      result: { item: 'stick', count: 2 },
      components: [[{ item: 'wood_offcut', count: 4 }]],
    }),
    firing('processor_look_short', {
      tags: ['metal'],
      timeGameMinutes: 5,
      result: { item: 'nails', count: 1 },
      components: [[{ item: 'scrap_steel', count: 3 }]],
    }),
  ],
  templates: [{ id: 'processor_look_yard', size, lootContext, palette, layers }],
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
      buildings: [{ template: 'processor_look_yard', grid: 'processor_look_yard', position: origin, rotation: 0 }],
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
          // Two batches for the empty kiln, at its feet.
          pile('scrap', 'scrap_steel', 3, 1),
          pile('more_scrap', 'scrap_steel', 3, 2),
          { ...pile('lighter', 'lighter', 1, 0), fill: 1 },
        ],
      }),
    ),
  ],
};
