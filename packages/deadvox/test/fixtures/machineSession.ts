// A powered workstation in the cable cases' plant, with a recipe only it serves.

import type { Registry } from '@skelly/engine/content';
import type { PlacedPowerDevice } from '@skelly/engine/internal/core/sitePower.ts';
import { gameSeconds } from '@skelly/engine/internal/core/time.ts';
import type { SaveSnapshot } from '@skelly/engine/save';
import type { Vec3 } from '@skelly/engine/world';
import { overlayContent } from '../baseRegistry.ts';
import { arrange, base, device, devices, fixture, generator, generatorType, registry } from '../powerCableFixture.ts';

export const MACHINE = 'fixture_machine';
/** A consumer too big to run beside the machine, admitted before it. */
export const HOG = 'fixture_hog';
export const MILL = 'fixture_mill';
/** Another kind of the same station, which works it better. */
const BETTER = 'fixture_better_machine';
/** Game minutes the recipe takes, long enough to interrupt. */
export const MILL_MINUTES = 30;
export const MACHINE_HUM = 'fuel_generator_hum';
export const HUM_METRES = 40;
const FEET: Vec3 = [5, 1, 5];
const STICKS = 4;

const piece = (id: string, extra: object) => ({
  id,
  name: id,
  size: [1, 1, 1],
  color: '#777777',
  material: 'steel',
  massKg: 80,
  breach: { minimumStrength: 0.1, durability: 100_000 },
  ...extra,
});

export const machineContent: Registry = overlayContent(
  {
    ...registry,
    furniture: new Map(registry.furniture),
    powerDevices: new Map(registry.powerDevices),
    recipes: new Map(registry.recipes).set(MILL, {
      id: MILL,
      category: 'materials',
      tags: ['wood'],
      searchTerms: [],
      result: { item: 'wooden_plank', count: 1 },
      workstation: MACHINE,
      qualities: {},
      skills: {},
      timeGameMinutes: gameSeconds(MILL_MINUTES * 60),
      components: [[{ item: 'stick', count: 2 }]],
    }),
    contentOrigins: new Map(registry.contentOrigins),
  },
  [
    {
      source: 'machine-fixture',
      data: {
        powerDevices: [
          {
            id: MACHINE,
            kind: 'consumer',
            priority: 3,
            demandWatts: 800,
            hum: { radiusMetres: HUM_METRES, sound: MACHINE_HUM },
          },
          { id: HOG, kind: 'consumer', priority: 1, demandWatts: 900 },
        ],
        furniture: [
          piece(MACHINE, {
            workstation: { id: MACHINE, qualities: {}, workFactorBonus: 0 },
            power: { device: MACHINE, fuelLitres: 0, enabled: true },
          }),
          piece(BETTER, {
            workstation: { id: MACHINE, qualities: {}, workFactorBonus: 0.5 },
            power: { device: MACHINE, fuelLitres: 0, enabled: true },
          }),
          piece(HOG, { power: { device: HOG, fuelLitres: 0, enabled: false } }),
        ],
      },
    },
  ],
);

export const machine = device(MACHINE, [4, 1, 5], 'plant');
export const hog = device(HOG, [4, 1, 4], 'plant');
/** A second machine of the same kind within reach. */
export const spare = device(MACHINE, [4, 1, 6], 'plant');
export const better = device(BETTER, [4, 1, 3], 'plant');

/** The content with the generator's tank holding only `fuelLitres`, so it runs dry at a known time. */
export const fuelled = (fuelLitres: number): Registry => {
  const supplier = machineContent.furniture.get(generatorType)!;
  return {
    ...machineContent,
    furniture: new Map(machineContent.furniture).set(generatorType, {
      ...supplier,
      power: { ...supplier.power!, fuelLitres },
    }),
  };
};

/** A player at the machine knowing its recipe, with stock at the feet. */
export const machineSession = ({
  restore,
  extra = [],
  content = machineContent,
  recipes = [MILL],
  pieces = [],
  startAt,
  piecesSolid = false,
}: {
  /** Bodies stop at furniture, as in play. */
  piecesSolid?: boolean;
  restore?: SaveSnapshot;
  extra?: readonly PlacedPowerDevice[];
  content?: Registry;
  /** What the player knows; the first is what most cases craft. */
  recipes?: string[];
  /** Furniture with no power device, standing beside the plant's. */
  pieces?: NonNullable<PlacedPowerDevice['entitySpec']>[];
  /** When a new game begins, in game seconds of the calendar. */
  startAt?: number;
} = {}) => {
  const start = {
    ...[...base.starts.values()][0]!,
    recipes,
    skills: {},
    kit: [{ id: 'stock', item: 'stick', count: STICKS, destination: { kind: 'pile' as const, pos: FEET } }],
  };
  const placements = [...devices, machine, hog, ...extra];
  const made = fixture(restore, start, placements, {
    content,
    piecesSolid,
    furniture: [...placements.map(({ entitySpec }) => entitySpec!), ...pieces],
    ...(startAt === undefined ? {} : { startAt }),
  });
  const { session, piece: pieceAt } = made;
  const press = (placed: PlacedPowerDevice, on: boolean) =>
    arrange(session.powerControl(pieceAt(placed).uid, on), `switch ${placed.type}`);
  if (!restore) {
    press(generator, true);
  }
  const work = () => [...session.inventory.items()].find(({ item }) => item.work?.kind === 'craft')?.item;
  const sticks = () =>
    [...session.inventory.items()]
      .filter(({ item, location }) => item.type === 'stick' && location.kind === 'pile')
      .reduce((sum, { item }) => sum + item.count, 0);
  return { ...made, press, work, sticks };
};
