import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import power from '../../../mods/skelly.electric-power/electric-power-furniture.json' with { type: 'json' };

const site = 'fridge_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };
const generator = power.furniture.find(({ id }) => id === 'fuel_generator')!;
// An hour of fuel, so its fridge warms soon after the start.
const lowGenerator = {
  ...generator,
  id: 'fridge_look_low_generator',
  name: 'Nearly empty generator',
  power: { ...generator.power, fuelLitres: 1 },
};
// Food in the world has aged since the run's first midnight, so at noon it is half a day old. This apple turns a little
// after that, soon enough to tell the places apart in one sitting.
const softApple = {
  workInProgress: false,
  id: 'fridge_look_apple',
  name: 'Soft apple',
  category: 'food',
  model: 'apple',
  size: [1, 1],
  food: {
    calories: 95,
    water: 150,
    consumeSimSeconds: 3,
    rotsAfterGameHours: 48,
    goingOffFraction: 0.275,
    poisonHealth: 5,
  },
};

const stocked = (piece: string) => ({ furniture: piece, fixed: true, facing: 's', items: [{ item: softApple.id }] });
const palette: Record<string, unknown> = {
  '=': 'concrete',
  '.': 'air',
  F: stocked('fridge'),
  S: stocked('shelf'),
  G: { furniture: 'fuel_generator', fixed: true, facing: 's' },
  L: { furniture: lowGenerator.id, fixed: true, facing: 's' },
};

const depth = 8;
const height = 6;
/** A floor slab, in blocks, with each piece filling the cells it takes. */
const yard = (id: string, width: number, pieces: [string, number, Vec3][]) => {
  const layers = Array.from({ length: height }, (_, y) =>
    Array.from({ length: depth }, () => Array.from({ length: width }, (): string => (y === 0 ? '=' : '.'))),
  );
  for (const [char, x, [across, tall, deep]] of pieces) {
    for (let y = 1; y <= tall; y++) {
      for (let dz = 0; dz < deep; dz++) {
        for (let dx = 0; dx < across; dx++) {
          layers[y]![1 + dz]![x + dx] = char;
        }
      }
    }
  }
  return {
    id,
    size: [width, height, depth] as Vec3,
    lootContext,
    palette,
    layers: layers.map((layer) => layer.map((row) => row.join(''))),
  };
};

const fridgeSize: Vec3 = [2, 4, 2];
const shelfSize: Vec3 = [2, 4, 1];
const generatorSize: Vec3 = [2, 2, 2];

const bare: Vec3 = [-7, 21, -6];
const powered: Vec3 = [-3, 21, -6];
const dying: Vec3 = [4, 21, -6];
/** A block of a building standing at `origin` as a world block. */
const block = (origin: Vec3, x: number, z: number): Vec3 => [origin[0] * 2 + x, origin[1] * 2 + 1, origin[2] * 2 + z];
/** A stack on the floor in front of the player. */
const pile = (id: string, item: string, count: number, x: number) => ({
  id,
  item,
  count,
  destination: { kind: 'pile' as const, pos: [x, powered[1] * 2 + 1, -3] as Vec3 },
});

export default {
  items: [softApple],
  furniture: [lowGenerator],
  templates: [
    yard('fridge_look_bare', 6, [['F', 2, fridgeSize]]),
    yard('fridge_look_powered', 12, [
      ['S', 1, shelfSize],
      ['F', 5, fridgeSize],
      ['G', 9, generatorSize],
    ]),
    yard('fridge_look_dying', 8, [
      ['F', 1, fridgeSize],
      ['L', 5, generatorSize],
    ]),
  ],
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
      buildings: [
        { template: 'fridge_look_bare', grid: 'fridge_look_bare', position: bare, rotation: 0 },
        { template: 'fridge_look_powered', grid: 'fridge_look_powered', position: powered, rotation: 0 },
        { template: 'fridge_look_dying', grid: 'fridge_look_dying', position: dying, rotation: 0 },
      ],
      player: { position: [0, 21.5, 0], bearing: 0 },
      attemptPolicy: persistent,
    },
  ],
  starts: [
    notSiteDefault(
      fixture({
        id: site,
        site,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        switches: [
          { furniture: 'fuel_generator', at: block(powered, 9, 1), enabled: true },
          { furniture: lowGenerator.id, at: block(dying, 5, 1), enabled: true },
        ],
        kit: [
          ...fixtureBase.kit,
          pile('opener', 'can_opener', 1, -4),
          pile('tin', 'canned_beans', 1, -4),
          pile('screwdriver', 'screwdriver', 1, -1),
          pile('sheet', 'sheet_steel', 1, -1),
          pile('small_sheets', 'sheet_steel_small', 10, 0),
          pile('more_small_sheets', 'sheet_steel_small', 6, 0),
          pile('motor', 'starter_motor_light', 1, 1),
          pile('wire', 'copper_wire', 4, 1),
          pile('fasteners', 'fastener_pack', 1, 2),
        ],
      }),
    ),
  ],
};
