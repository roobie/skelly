import type { ContentSource } from '@skelly/engine/content';
import { placedFittings } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { Inventory } from '@skelly/engine/inventory';
import { driverSeatOf } from '@skelly/engine/vehicles';
import { BlockEntities } from '@skelly/engine/world';
import { baseRegistry, baseRegistryWith } from './baseRegistry.ts';

// Test-owned seat builds, authored from one shipped build that has a seat with a door of its own by it and another way
// in besides. The build is found by what it does, and the driver's door by where it stands: the way in nearest the
// seat's hips. A case about a seat's door then holds whatever the shipped vehicles are, and never picks its build by
// the outcome it expects of it.
const shipped = baseRegistry();
const roleOf = (part: string) => shipped.items.get(part)?.vehicle;
const entersBy = (part: string): boolean =>
  roleOf(part)?.opening !== undefined && (roleOf(part)?.capabilities.includes('entry') ?? false);
const probe = (blueprint: string) => {
  const inventory = new Inventory(shipped, undefined, new BlockEntities(shipped, 1));
  const id = inventory.registerVehicle({
    blueprint,
    placementKey: 'seat.fixture',
    origin: [0, 1, 0],
    facing: 'n',
  });
  return inventory.vehicles.get(id)!;
};

const distance = (a: readonly number[], b: readonly number[]): number =>
  Math.hypot(...a.map((value, axis) => value - b[axis]!));

const template = [...shipped.vehicleBlueprints.values()].find((blueprint) => {
  const ways = blueprint.fittings.filter(({ part }) => entersBy(part));
  return ways.length > 1 && driverSeatOf(shipped, probe(blueprint.id)) !== undefined;
});
if (!template) {
  throw new Error('The fixture content has no build with a seat and more than one way in');
}
const placed = probe(template.id);
const { hips } = driverSeatOf(shipped, placed)!;
const centres = new Map(placedFittings(shipped, placed).map(({ id, centreOfMass }) => [id, centreOfMass]));
const centreOf = (fittingId: string): readonly number[] => centres.get(fittingId)!;

/** The ids that go with `ids`: each, and every fitting that rests on one that goes. */
const withDependents = (ids: readonly string[]): ReadonlySet<string> => {
  const gone = new Set(ids);
  for (let grew = true; grew; ) {
    const before = gone.size;
    for (const { id, supportedBy } of template.fittings) {
      if (supportedBy.some((support) => gone.has(support))) {
        gone.add(id);
      }
    }
    grew = gone.size > before;
  }
  return gone;
};

const ways = template.fittings.filter(({ part }) => entersBy(part)).map(({ id }) => id);
const ownDoor = ways.reduce((best, next) =>
  distance(centreOf(best), hips) <= distance(centreOf(next), hips) ? best : next,
);

const without = (ids: readonly string[]) => {
  const gone = withDependents(ids);
  return template.fittings.filter(({ id }) => !gone.has(id));
};

/** A way in's twin that stays shut for good: the same panel with no opening, so the build keeps its wall there. */
const fixedTwin = (part: string): string => `${part}_fixed`;
const fixedParts = [...new Set(ways.map((id) => template.fittings.find((fitting) => fitting.id === id)!.part))];

export const SEAT_BUILDS = {
  /** The driver's own door gone, every other way in kept. */
  missingDoor: 'fixture_seat_missing_door',
  /** Every way in gone, with the build's frame left as it was. */
  openCab: 'fixture_seat_open_cab',
  /** Every way in a fixed panel, so the walls stand and nothing opens. */
  sealedCab: 'fixture_seat_sealed_cab',
} as const;

const source: ContentSource = {
  source: 'seat-builds-fixture.json',
  data: {
    items: fixedParts.map((part) => {
      const item = shipped.items.get(part)!;
      const { opening: _opening, ...role } = item.vehicle!;
      return {
        ...item,
        id: fixedTwin(part),
        vehicle: { ...role, capabilities: role.capabilities.filter((capability) => capability !== 'entry') },
      };
    }),
    vehicleBlueprints: [
      { ...template, id: SEAT_BUILDS.missingDoor, fittings: without([ownDoor]) },
      { ...template, id: SEAT_BUILDS.openCab, fittings: without(ways) },
      {
        ...template,
        id: SEAT_BUILDS.sealedCab,
        fittings: template.fittings.map((fitting) =>
          ways.includes(fitting.id) ? { ...fitting, part: fixedTwin(fitting.part) } : fitting,
        ),
      },
    ],
  },
};

/** The shipped content with the test-owned builds laid over it, and the shipped builds' ids, apart from them. */
export const registry = baseRegistryWith([source]);
export const shippedBlueprints = [...shipped.vehicleBlueprints.keys()];
