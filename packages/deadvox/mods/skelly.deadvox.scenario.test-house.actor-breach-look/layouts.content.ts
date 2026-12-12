import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import house from '../skelly.deadvox.scenario.test-house/layouts-test-house.json' with { type: 'json' };

const [layout] = house.layouts;
if (!layout) {
  throw new Error('Missing test house layout');
}
const position: Vec3 = [-12, 20.5, 14];
const blockSize = 0.5;
const origin = (axis: 0 | 1 | 2) => Math.floor(position[axis] / blockSize);

// Each actor is shut in a pocket with no way around, facing the player straight on. A slot two cells wide and two
// tall in each front wall lets the actor see the player at once but is too low for either to pass.
const pockets = (slotted: boolean) => [
  '..........',
  'tttt......',
  slotted ? 't.........' : 't..t......',
  slotted ? 't.........' : 't..t......',
  'tttt......',
  '..........',
  slotted ? '......m..m' : '......mmmm',
  '......m..m',
  '......m..m',
  '......mmmm',
];
// A timber beam juts from one top cell of the shambler pocket's front wall, so that cell is all that holds it.
const beamed = pockets(false).with(2, 't..ttt....');
const layers = [Array.from({ length: 10 }, () => 'kkkkkkkkkk'), pockets(false), pockets(true), pockets(true), beamed];
const bruteFront = 6;

// The brute pocket's front wall, in world blocks, for the start to ship damaged.
export const bruteFrontCells: Vec3[] = [];
for (let x = 6; x <= 9; x++) {
  for (let y = 1; y <= 4; y++) {
    const glyph = layers[y]?.[bruteFront]?.[x];
    if (glyph === undefined) {
      throw new Error('Missing brute pocket front wall cell');
    }
    if (glyph === 'm') {
      bruteFrontCells.push([origin(0) + x, origin(1) + y, origin(2) + bruteFront]);
    }
  }
}

const template = 'test_house_actor_breach';
export const site = 'testHouseActorBreachLook';
export default {
  templates: [
    {
      id: template,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [10, 5, 10],
      palette: { '.': 'air', k: 'concrete', t: 'plank_wall', m: 'brick' },
      layers,
    },
  ],
  layouts: [
    {
      ...layout,
      id: site,
      buildings: [...layout.buildings, { template, position, rotation: 0 }],
      actors: [
        { type: 'shambler', position: [-11, 21, 15.5], chance: 1 },
        { type: 'brute_shambler', position: [-8, 21, 18], chance: 1 },
      ],
      player: { position: [-8, 21, 15.5], bearing: 180 },
      showroom: { ...layout.showroom, slots: [] },
    },
  ],
};
