import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import house from '../skelly.deadvox.scenario.test-house/layouts-test-house.json' with { type: 'json' };

const [layout] = house.layouts;
if (!layout) {
  throw new Error('Missing test house layout');
}

// Sizes are in blocks, two to the metre. The arena stands where the test house leaves room, at the same spot as its
// saved-body look. Its floor is grass, so the first bank has a slope to lie along.
const blockSize = 0.5;
const origin: Vec3 = [-20, 20.5, 8];
const size: Vec3 = [56, 8, 16];
const station = 14;
const floorTop = origin[1] + blockSize;
const rowZ = 8;
const viewBack = 14;
const viewAside = 6;
const metresAt = (blocks: number, axis: 0 | 2) => origin[axis] + blocks * blockSize;

// A body is four blocks long and two wide. It lies east to west, along the slopes and the steps, and its east facing
// turns its footprint to two blocks wide along x and four deep along z.
const body = { length: 4, width: 2 };
interface Piece {
  char: string;
  from: Vec3;
  size: Vec3;
}

/** A body's footprint mark, whose centre is at `x` along the row and `z`, with its lowest cell on layer `y`. */
const bodyMark = (char: string, x: number, y: number, z: number): Piece => ({
  char,
  from: [x - body.width / 2, y, z - body.length / 2],
  size: [body.width, 1, body.length],
});

// First station: a bank one block high, with grass's eight-block slope falling east off its edge. The body lies halfway
// down the slope.
const bank = { to: 6, run: 8 };
const slopeBody = bodyMark('a', bank.to + bank.run / 2, 1, rowZ + body.width / 2);

// Second station: steps rising one block every two. The body lies across the second and third steps.
const stairs = { from: station + 1, steps: 4, rise: 2 };
const stairHeight = (x: number) => 1 + Math.floor((x - stairs.from) / stairs.rise);
// The body starts on the highest step it spans.
const stairsBody = bodyMark(
  'b',
  stairs.from + stairs.rise + body.length / 2,
  stairHeight(stairs.from + stairs.rise + body.length - 1) + 1,
  rowZ + body.width / 2,
);

// Third station: a desk, with the body across its top.
const desk: Piece = { char: 'd', from: [2 * station + 6, 1, rowZ], size: [3, 2, 2] };
const deskBody = bodyMark('c', desk.from[0] + 1, desk.from[1] + desk.size[1], rowZ + body.width / 2);

// Fourth station: a hatchback, with the body along its flat roof, a little above the roof's top at 1.4 m.
const hatchback = { x: station * 3 + 7, z: rowZ + 1 };
const roofLayer = 4;
const roofBody = bodyMark('e', hatchback.x - 1, roofLayer, hatchback.z);

const pieces = [slopeBody, stairsBody, desk, deskBody, roofBody];

function cell(x: number, y: number, z: number): string {
  const piece = pieces.find(({ from, size: extent }) =>
    [x, y, z].every((value, axis) => value >= from[axis]! && value < from[axis]! + extent[axis]!),
  );
  if (piece) {
    return piece.char;
  }
  if (y === 0) {
    return 'g';
  }
  if (z < rowZ - 3 || z > rowZ + 4) {
    return '.';
  }
  if (x < bank.to) {
    return y === 1 ? 'g' : '.';
  }
  return x >= stairs.from && x < stairs.from + stairs.steps * stairs.rise && y <= stairHeight(x) ? 's' : '.';
}

const indices = (length: number) => Array.from({ length }, (_, i) => i);
const xs = indices(size[0]);
const ys = indices(size[1]);
const zs = indices(size[2]);

const dead = { furniture: 'dead_officer_body', facing: 'e', items: [{ item: 'bandage', count: 1 }] };
const template = 'test_house_resting_corpses';
export const site = 'testHouseRestingCorpses';
export default {
  templates: [
    {
      id: template,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size,
      palette: {
        '.': 'air',
        g: 'grass',
        s: 'stone',
        a: dead,
        b: dead,
        c: dead,
        e: dead,
        d: { furniture: 'desk' },
      },
      layers: ys.map((y) => zs.map((z) => xs.map((x) => cell(x, y, z)).join(''))),
    },
  ],
  layouts: [
    {
      ...layout,
      id: site,
      buildings: [...layout.buildings, { template, position: origin, rotation: 0 }],
      vehicles: [
        ...(layout.vehicles ?? []),
        {
          blueprint: 'hatchback',
          placementKey: `${site}.hatchback`,
          position: [metresAt(hatchback.x, 0), floorTop, metresAt(hatchback.z, 2)],
          facing: 'n',
        },
      ],
      // Far enough south of the row, facing north, for all four stations to lie in the first view, and to the east of
      // its middle so the hammer held in front of the view does not hide the desk.
      player: {
        position: [metresAt(size[0] / 2 + viewAside, 0), floorTop, metresAt(size[2], 2) + viewBack],
        bearing: 0,
      },
      showroom: { ...layout.showroom, slots: [] },
    },
  ],
};
