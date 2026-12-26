import type { ContentSource, Registry } from '@skelly/engine/content';
import { simSeconds, simToGameSeconds } from '@skelly/engine/internal/core/time.ts';
import { Inventory } from '@skelly/engine/inventory';
import { driverSeatOf } from '@skelly/engine/vehicles';
import { BlockEntities } from '@skelly/engine/world';
import { baseRegistry, baseRegistryWith } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';

// Test-owned seat builds, authored from one shipped build whose driver's seat is reached through a door and which
// keeps another doorway besides. The build is found by what its content says, never by the outcome a case expects.
const shipped = baseRegistry();
const roleOf = (part: string) => shipped.items.get(part)?.vehicle;
const entersBy = (part: string): boolean =>
  roleOf(part)?.opening !== undefined && (roleOf(part)?.capabilities.includes('entry') ?? false);

const driverOf = (blueprint: string) => {
  const inventory = new Inventory(shipped, undefined, new BlockEntities(shipped, 1));
  const id = inventory.registerVehicle({ blueprint, placementKey: 'seat.fixture', origin: [0, 1, 0], facing: 'n' });
  const vehicle = inventory.vehicles.get(id)!;
  const seat = driverSeatOf(shipped, vehicle);
  return seat && vehicle.fittings.find((fitting) => fitting.id === seat.fittingId)!;
};

const candidates = [...shipped.vehicleBlueprints.values()].flatMap((blueprint) => {
  const driver = driverOf(blueprint.id);
  const step = driver?.wayIn?.[0]?.[0];
  if (!(driver && step)) {
    return [];
  }
  const owner = blueprint.fittings.find(({ id }) => id === step.owner)!;
  const [closure] = owner.openings?.[step.opening] ?? [];
  // Another doorway of the same owner, shut by a door of its own.
  const inner = Object.entries(owner.openings ?? {}).find(([port, shutBy]) => port !== step.opening && shutBy)?.[0];
  return closure && inner
    ? [{ blueprint, driver: driver.id, step, closure, inner: { owner: owner.id, opening: inner } }]
    : [];
});
const [template] = candidates;
if (!template) {
  throw new Error('The fixture content has no build whose driver seat has a door and a second doorway beside it');
}

/** The ids that go with `ids`: each, and every fitting that rests on one that goes. */
export const withDependents = (
  ids: readonly string[],
  of: readonly { readonly id: string; readonly supportedBy: readonly string[] }[] = template.blueprint.fittings,
): ReadonlySet<string> => {
  const gone = new Set(ids);
  for (let grew = true; grew; ) {
    const before = gone.size;
    for (const { id, supportedBy } of of) {
      if (supportedBy.some((support) => gone.has(support))) {
        gone.add(id);
      }
    }
    grew = gone.size > before;
  }
  return gone;
};

const { fittings } = template.blueprint;
const ways = fittings.filter(({ part }) => entersBy(part)).map(({ id }) => id);
const gone = withDependents(ways);

/** The driver's door and the doorway beyond it, for the cases that name them. */
export const SEAT_DOOR = template.closure;
export const INNER_DOOR = template.blueprint.fittings.find(({ id }) => id === template.inner.owner)!.openings![
  template.inner.opening
]![0]!;
/** The driver's door and what rests on it, which a build lacking that door leaves out. */
export const SEAT_DOOR_PARTS = [...withDependents([template.closure])];

/** A shipped build whose cab has two doors a side, so a side against a wall leaves the driver more than one. */
const fourDoored = [...shipped.vehicleBlueprints.values()].find((blueprint) => {
  const cab = driverOf(blueprint.id)?.wayIn?.[0]?.[0]?.owner;
  const owner = blueprint.fittings.find(({ id }) => id === cab);
  const doors = blueprint.fittings.flatMap(({ wayIn }) =>
    (wayIn ?? []).flatMap(([step]) =>
      step && step.owner === cab ? (owner?.openings?.[step.opening]?.slice(0, 1) ?? []) : [],
    ),
  );
  return new Set(doors).size >= 4;
});
if (!fourDoored) {
  throw new Error('The fixture content has no build whose cab has two doors a side');
}

export const SEAT_BUILDS = {
  /** The shipped build with a cab of two doors a side. */
  twoASide: fourDoored.id,
  /** The shipped build the others are authored from. */
  doored: template.blueprint.id,
  /** Every door gone, each doorway authored open by design. */
  openCab: 'fixture_seat_open_cab',
  /** Every door as it was, with no way in authored for the driver's seat. */
  sealedCab: 'fixture_seat_sealed_cab',
  /** The driver's seat reached through its own door and then through a second doorway. */
  twoDoors: 'fixture_seat_two_doors',
  /**
   * The driver's doorway shut by two leaves, which no shipped way has: its own door and the one beyond it, whose own
   * doorway is left open. The second leaf takes off and fits back.
   */
  pairedLeaves: 'fixture_seat_paired_leaves',
  /** The fittings in `REFITTED` take off and fit back, which no shipped seat, door or body does. */
  refittable: 'fixture_seat_refittable',
} as const;

// Obstacles to park beside the driven build: its shell alone, each part drawn as one shape a half-metre cell overstates.
const root = fittings.find(({ supportedBy }) => supportedBy.length === 0)!;
const rootItem = shipped.items.get(root.part)!;
const rootModel = shipped.models.get(rootItem.model!)!;
/** The corners of a shape that keeps its outline in x and y all the way across `z`, and the faces between them. */
const prism = (outline: readonly (readonly [number, number])[], [near, far]: readonly [number, number]) => {
  const sides = outline.length;
  const around = [...outline.keys()];
  return {
    vertices: [near, far].flatMap((z) => outline.map(([x, y]) => [x, y, z])),
    faces: [
      around.toReversed(),
      around.map((corner) => corner + sides),
      ...around.map((corner) => {
        const next = (corner + 1) % sides;
        return [corner, next, next + sides, corner + sides];
      }),
    ],
  };
};
const OBSTACLE_SHAPES = {
  /** A wedge whose top face slopes up from a low edge. */
  sloped: prism(
    [
      [0, 0],
      [1.6, 0],
      [1.6, 1.6],
    ],
    [-1, 1],
  ),
  /** A box four metres long and a third of one wide. */
  long: prism(
    [
      [-2, 0],
      [2, 0],
      [2, 1.5],
      [-2, 1.5],
    ],
    [-0.15, 0.15],
  ),
};
const obstacleId = (shape: string): string => `fixture_seat_obstacle_${shape}`;
const obstacleModels = Object.entries(OBSTACLE_SHAPES).map(([shape, piece]) => {
  const axes = [0, 1, 2].map((axis) => piece.vertices.map((vertex) => vertex[axis]!));
  const box = { min: axes.map((values) => Math.min(...values)), max: axes.map((values) => Math.max(...values)) };
  return {
    ...rootModel,
    id: obstacleId(shape),
    parts: Object.fromEntries(
      Object.entries(rootModel.parts!).map(([name, part]) => [
        name,
        { ...part, collision: [box], collisionPieces: [piece] },
      ]),
    ),
  };
});
/** The blueprints of the obstacles, by shape. */
export const SEAT_OBSTACLES = { sloped: obstacleId('sloped'), long: obstacleId('long') } as const;

/** A mount promises one thing of the parts it takes, so each part that comes off has a mount of its own. */
const mountOf = (part: string): string => `fixture_seat_mount_${part}`;
const serviceOf = (part: string) => ({
  mount: mountOf(part),
  timeGameMinutes: simToGameSeconds(BASE_CLOCK, simSeconds(1)),
  qualities: {},
});
const source: ContentSource = {
  source: 'seat-builds-fixture.json',
  data: {
    models: obstacleModels,
    items: Object.values(SEAT_OBSTACLES).map((id) => ({ ...rootItem, id, model: id })),
    vehicleBlueprints: [
      ...Object.values(SEAT_OBSTACLES).map((id) => {
        const { openings: _openings, wayIn: _wayIn, ...shell } = root;
        return { ...template.blueprint, id, fittings: [{ ...shell, part: id }] };
      }),
      {
        ...template.blueprint,
        id: SEAT_BUILDS.openCab,
        fittings: fittings
          .filter(({ id }) => !gone.has(id))
          .map(({ openings, ...fitting }) => ({
            ...fitting,
            ...(openings ? { openings: Object.fromEntries(Object.keys(openings).map((port) => [port, null])) } : {}),
          })),
      },
      {
        ...template.blueprint,
        id: SEAT_BUILDS.sealedCab,
        fittings: fittings.map(({ wayIn, ...fitting }) =>
          fitting.id === template.driver ? fitting : { ...fitting, ...(wayIn ? { wayIn } : {}) },
        ),
      },
      {
        ...template.blueprint,
        id: SEAT_BUILDS.twoDoors,
        fittings: fittings.map((fitting) =>
          fitting.id === template.driver ? { ...fitting, wayIn: [[template.step, template.inner]] } : fitting,
        ),
      },
      {
        ...template.blueprint,
        id: SEAT_BUILDS.pairedLeaves,
        // What rests on the second leaf is left out, so it comes off alone.
        fittings: fittings
          .filter(({ id }) => id === INNER_DOOR || !withDependents([INNER_DOOR]).has(id))
          .map((fitting) => {
            if (fitting.id === INNER_DOOR) {
              return { ...fitting, supportedBy: [], service: serviceOf(fitting.part) };
            }
            return fitting.id === template.step.owner
              ? {
                  ...fitting,
                  openings: {
                    ...fitting.openings,
                    [template.inner.opening]: null,
                    [template.step.opening]: [template.closure, INNER_DOOR],
                  },
                }
              : fitting;
          }),
      },
    ],
  },
};

const built = baseRegistryWith([source]);
/** The driver's seat, its door and the fitting that holds the opening: what the refittable build takes off. */
export const REFITTED = [template.driver, template.closure, template.step.owner];
const parts = new Set(fittings.filter(({ id }) => [...REFITTED, INNER_DOOR].includes(id)).map(({ part }) => part));
/** A part that goes where the second of the paired leaves does and cannot open: that leaf, fixed in its frame. */
export const BLANK_PANEL = 'fixture_seat_blank_panel';
const leaf = built.items.get(fittings.find(({ id }) => id === INNER_DOOR)!.part)!;
const { opening: _opening, ...blank } = leaf.vehicle!;
const { motion: _motion, ...fixedModel } = built.models.get(leaf.model!)!;
// What would rest on a refitted part is left out or stands free, so each comes off alone.
const carried = withDependents([template.driver, template.closure]);
const refittable = fittings
  .filter(({ id }) => REFITTED.includes(id) || !carried.has(id))
  .map((fitting) =>
    REFITTED.includes(fitting.id)
      ? { ...fitting, supportedBy: [], service: serviceOf(fitting.part) }
      : { ...fitting, supportedBy: fitting.supportedBy.filter((support) => !REFITTED.includes(support)) },
  );

/** The shipped content with the test-owned builds laid over it, and the shipped builds' ids, apart from them. */
export const registry: Registry = {
  ...built,
  items: new Map(
    [...built.items].map(([id, item]) => [
      id,
      parts.has(id) && item.vehicle ? { ...item, vehicle: { ...item.vehicle, mount: mountOf(id) } } : item,
    ]),
  ).set(BLANK_PANEL, { ...leaf, id: BLANK_PANEL, model: BLANK_PANEL, vehicle: { ...blank, mount: mountOf(leaf.id) } }),
  models: new Map(built.models).set(BLANK_PANEL, { ...fixedModel, id: BLANK_PANEL }),
  vehicleMounts: new Map([
    ...built.vehicleMounts,
    ...[...parts].map((part) => {
      const id = mountOf(part);
      return [id, { id, name: id, capability: built.items.get(part)!.vehicle!.capabilities[0]! }] as const;
    }),
  ]),
  vehicleBlueprints: new Map(built.vehicleBlueprints).set(SEAT_BUILDS.refittable, {
    ...template.blueprint,
    id: SEAT_BUILDS.refittable,
    fittings: refittable,
  }),
};
export const shippedBlueprints = [...shipped.vehicleBlueprints.keys()];
