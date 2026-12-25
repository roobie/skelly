import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import power from '../../../mods/skelly.electric-power/electric-power-furniture.json' with { type: 'json' };

const site = 'machine_look';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };
const piece = (wanted: string) => power.furniture.find(({ id }) => id === wanted)!;
const generator = piece('fuel_generator');
const battery = piece('storage_battery');
const emptyGenerator = {
  ...generator,
  id: 'machine_look_empty_generator',
  power: { ...generator.power, fuelLitres: 0 },
};
// Takes no charge from a running generator, so only a furnace job drains it, however long the player takes to start one.
const wornDevice = {
  id: 'machine_look_worn_battery',
  kind: 'battery',
  priority: 0,
  capacityWh: 1000,
  chargeEfficiency: 0.000_001,
  dischargeEfficiency: 0.9,
};
const wornBattery = {
  ...battery,
  id: 'machine_look_worn_battery',
  name: 'Worn storage battery',
  power: { ...battery.power, device: wornDevice.id },
};

const palette: Record<string, unknown> = {
  '=': 'concrete',
  '.': 'air',
  S: { furniture: 'site_saw_bench', facing: 's' },
  F: { furniture: 'site_furnace', facing: 's' },
  G: { furniture: 'fuel_generator', fixed: true, facing: 's' },
  E: { furniture: emptyGenerator.id, fixed: true, facing: 's' },
  // Holds about half of what one furnace job takes beyond the one generator.
  B: { furniture: wornBattery.id, fixed: true, facing: 's', stored: 0.025 },
};

/** A floor slab, in blocks, with each piece filling the cells it takes. */
const yard = (id: string, [width, depth]: [number, number], pieces: [string, [number, number], Vec3][]) => {
  const height = 6;
  const layers = Array.from({ length: height }, (_, y) =>
    Array.from({ length: depth }, () => Array.from({ length: width }, (): string => (y === 0 ? '=' : '.'))),
  );
  for (const [char, [x, z], [across, tall, deep]] of pieces) {
    for (let y = 1; y <= tall; y++) {
      for (let dz = 0; dz < deep; dz++) {
        for (let dx = 0; dx < across; dx++) {
          layers[y]![z + dz]![x + dx] = char;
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

const sawSize: Vec3 = [4, 2, 2];
const furnaceSize: Vec3 = [3, 5, 3];
const generatorSize: Vec3 = [2, 2, 2];

const workshop: Vec3 = [-5, 21, -6];
const shed: Vec3 = [6, 21, -5];
/** A block of a building standing at `origin` as a world block. */
const block = (origin: Vec3, x: number, z: number): Vec3 => [origin[0] * 2 + x, origin[1] * 2 + 1, origin[2] * 2 + z];
/** A stack on the floor in front of the machines. */
const pile = (id: string, item: string, count: number, x: number) => ({
  id,
  item,
  count,
  destination: { kind: 'pile' as const, pos: [x, workshop[1] * 2 + 1, -5] as Vec3 },
});

export default {
  powerDevices: [wornDevice],
  furniture: [emptyGenerator, wornBattery],
  templates: [
    yard(
      'machine_look_workshop',
      [20, 10],
      [
        ['S', [5, 4], sawSize],
        ['F', [11, 3], furnaceSize],
        ['G', [0, 3], generatorSize],
        ['E', [0, 7], generatorSize],
        ['B', [3, 2], [1, 2, 1]],
      ],
    ),
    yard(
      'machine_look_shed',
      [8, 6],
      [
        ['S', [2, 1], sawSize],
        ['G', [6, 3], generatorSize],
      ],
    ),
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
        { template: 'machine_look_workshop', grid: 'machine_look_workshop', position: workshop, rotation: 0 },
        { template: 'machine_look_shed', grid: 'machine_look_shed', position: shed, rotation: 0 },
      ],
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
        // The empty generator and the shed's stay off.
        switches: [{ furniture: 'fuel_generator', at: block(workshop, 0, 3), enabled: true }],
        kit: [
          ...fixtureBase.kit,
          pile('sticks', 'stick', 6, -3),
          pile('more_sticks', 'stick', 6, -3),
          pile('offcuts', 'wood_offcut', 4, -2),
          pile('more_offcuts', 'wood_offcut', 2, -2),
          pile('nails', 'nails', 4, -1),
          pile('scrap', 'scrap_steel', 5, 1),
          pile('more_scrap', 'scrap_steel', 5, 1),
          pile('spare_scrap', 'scrap_steel', 5, 2),
          pile('last_scrap', 'scrap_steel', 5, 2),
          { id: 'spare_fuel', item: 'jerry_can', destination: { kind: 'pile', pos: [-8, workshop[1] * 2 + 1, -4] } },
        ],
      }),
    ),
  ],
};
