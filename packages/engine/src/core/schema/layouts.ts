import {
  array,
  check,
  type InferOutput,
  integer,
  literal,
  maxLength,
  maxValue,
  minLength,
  minValue,
  nonEmpty,
  number,
  omit,
  optional,
  picklist,
  pipe,
  record,
  regex,
  strictObject,
  string,
  tuple,
  union,
  variant,
  boolean as vBoolean,
} from 'valibot';
import { hasSegment } from '../authoredTerrain.mjs';
import { LootContextSchema, LootTierSchema, UsageSchema } from '../loot.ts';
import { AttemptPolicySchema } from './attemptPolicy.ts';
import { GuidanceSchema } from './guidance.ts';
import { LiquidAmountSchema } from './items.ts';
import { Count, Fraction, GameTimeOfDay, Id, Name } from './primitives.ts';
import {
  AftermathOddsSchema,
  CellCoordinate,
  CellPosition,
  FixedLootItem,
  KitRefSchema,
  SpawnWindowSchema,
} from './templates.ts';

// ---- authored site layouts (metres, independent of chunk/block order) ----

const Metres = pipe(
  number(),
  check((value) => Number.isFinite(value), 'must be finite'),
);

export const Degrees = pipe(
  number(),
  check((value) => Number.isFinite(value), 'must be finite'),
);

const HalfMetres = pipe(
  Metres,
  check((v) => Number.isInteger(v * 2), 'must be snapped to 0.5 m'),
);

const MetrePosition = tuple([Metres, Metres, Metres]);

const LayoutPoint = tuple([Metres, Metres]);

// [x, z]; Tiled's pixel y becomes world z.
export const PositiveMetres = pipe(Metres, minValue(Number.MIN_VALUE));

const TerrainPrimitive = union([
  strictObject({
    kind: literal('ridge'),
    points: pipe(
      array(LayoutPoint),
      minLength(2),
      check((points) => hasSegment(points), 'ridge needs a non-zero segment'),
    ),
    rise: PositiveMetres,
    width: PositiveMetres,
  }),
  /** A channel cut along a polyline: a ridge turned over. */
  strictObject({
    kind: literal('valley'),
    points: pipe(
      array(LayoutPoint),
      minLength(2),
      check((points) => hasSegment(points), 'valley needs a non-zero segment'),
    ),
    depth: PositiveMetres,
    width: PositiveMetres,
  }),
  strictObject({
    kind: literal('hill'),
    centre: LayoutPoint,
    radii: tuple([PositiveMetres, PositiveMetres]),
    rise: PositiveMetres,
  }),
  strictObject({
    kind: literal('basin'),
    centre: LayoutPoint,
    radii: tuple([PositiveMetres, PositiveMetres]),
    depth: PositiveMetres,
  }),
]);

export const FixedLootOverride = strictObject({
  lootUsage: optional(UsageSchema),
  /** Exact tier, taking precedence over the anchor and building. */
  lootTier: optional(LootTierSchema),
  /** Template-local furniture anchor in half-metre block cells. */
  at: tuple([Count, Count, Count]),
  items: pipe(array(omit(FixedLootItem, ['charging'])), nonEmpty('needs at least one fixed item')),
});

const LayoutBuilding = strictObject({
  lootContext: optional(LootContextSchema),
  /** A literal template or a curated map assembly, by id, as a start placement names its building. */
  template: Id,
  /** A map style an assembly hands down to its pieces. */
  style: optional(Id),
  /** Odds for the slots this building draws, over the layout's. */
  aftermathOdds: optional(AftermathOddsSchema),
  position: tuple([HalfMetres, HalfMetres, HalfMetres]),
  rotation: picklist([0, 90, 180, 270], 'rotation must be a quarter turn'),
  storeys: optional(pipe(Count, minValue(1), maxValue(8))),
  fixedLoot: optional(array(FixedLootOverride)),
  /** The population mix for actors appearing inside this placed building. */
  outfitMix: optional(Id),
  /**
   * Buildings of one facility share a power grid by naming the same key; see `packages/deadvox/docs/electricity.md`,
   * "Wiring".
   */
  grid: optional(Id),
  /** No wiring reaches the building's powered pieces while they stand as placed, as in a yard no one connected. */
  wired: optional(literal(false)),
  /** The lot stands in water on purpose, so the flooded-lot check skips it. */
  overWater: optional(vBoolean()),
});

export const LayoutRect = pipe(
  strictObject({ x0: Metres, z0: Metres, x1: Metres, z1: Metres }),
  check((r) => r.x0 < r.x1 && r.z0 < r.z1, 'must have positive area'),
);

export const PopulationAreaSchema = pipe(
  strictObject({ bounds: LayoutRect, bottom: Metres, top: Metres, outfitMix: Id }),
  check((area) => area.bottom < area.top, 'must have positive vertical bounds'),
);

export const PopulationSchema = strictObject({
  defaultOutfitMix: optional(Id),
  areas: optional(array(PopulationAreaSchema), []),
});

const HalfMetrePosition = tuple([HalfMetres, HalfMetres, HalfMetres]);

const PositiveHalfMetres = pipe(HalfMetres, minValue(0.5));

/**
 * A fixture's worn share of a piece's durability, so a look that checks condition starts from a known band. Below 1,
 * so the piece is never ruined.
 */
const FixtureWear = pipe(number(), minValue(0, 'must be 0 or more'), maxValue(1 - Number.EPSILON, 'must be below 1'));

/** A parked vehicle but for where it stands, and how it stands apart from the factory, each by fitting id. */
export const ParkedVehicleFields = {
  blueprint: Id,
  placementKey: pipe(string(), nonEmpty()),
  facing: picklist(['n', 'e', 's', 'w']),
  /** Fitted parts that stand worn, in place of their factory condition. */
  wear: optional(record(Id, FixtureWear)),
  /** Fitted vessels that stand filled, such as a fuel tank, in place of their factory contents. */
  liquids: optional(record(Id, LiquidAmountSchema)),
  /** Fitted batteries that stand part charged, as a share of capacity, in place of full. */
  charge: optional(record(Id, Fraction)),
  /** Fitted parts that open, such as a locker's shutter, that stand open in place of shut. */
  open: optional(array(Id)),
  /** Parts that are gone: their sites stand empty, and the room kept for the vehicle stays that of the whole one. */
  removed: optional(array(Id)),
  /** The `vehicleStates` row that says what else is gone and how the rest has fared; what is named above stands. */
  state: optional(Id),
};

/** Authored feature slots and an optional floor that shows every loaded catalogue row. */
const ShowroomSchema = strictObject({
  /** The west end of the packed row's front line, feet on the deck; row slots run east from here. */
  row: HalfMetrePosition,
  /** Which way every slot's front faces; the row is seen from that side. */
  facing: picklist(['n', 's']),
  /** Gap between neighbouring slots. */
  spacing: PositiveHalfMetres,
  /** How many slots the display holds; a new slot past it replaces the oldest. */
  capacity: pipe(Count, minValue(1)),
  /** Oldest first; the default spawn faces the last. */
  slots: array(
    strictObject({
      furniture: Id,
      /** An independently placed slot does not consume space in the packed row. */
      placement: optional(strictObject({ position: HalfMetrePosition, facing: picklist(['n', 's']) })),
      fixed: optional(literal(true)),
      /** A full share starts a retained standing ruin, so a fixture can inspect its surviving internals. */
      wear: optional(Fraction),
      /** The slot's fixture stock. */
      items: optional(pipe(array(omit(FixedLootItem, ['key', 'charging'])), nonEmpty())),
    }),
  ),
  /** How far in front of a prop a focus spawn stands. */
  focusDistance: PositiveHalfMetres,
  /** The slots join the power grid of the buildings that name this key, as a building does. */
  grid: optional(Id),
  catalogue: optional(
    strictObject({
      /** The floor's north-west corner, feet height; rows run east and each next row lies further south. */
      position: HalfMetrePosition,
      /** How far east a row may run. */
      width: PositiveHalfMetres,
      /** Gap between neighbouring pieces, and the aisle in front of each row. */
      spacing: PositiveHalfMetres,
      /** The block the floor is made of. */
      floor: Id,
      /** How far the natural ground takes to blend into the floor. */
      blend: PositiveHalfMetres,
    }),
  ),
});

/** A band of one relief input: at least `atLeast` and below `below`; an end left out is open. */
const CoverBound = pipe(
  strictObject({ atLeast: optional(Metres), below: optional(Metres) }),
  check(({ atLeast, below }) => atLeast !== undefined || below !== undefined, 'needs atLeast, below or both'),
  check(
    ({ atLeast, below }) => atLeast === undefined || below === undefined || atLeast < below,
    'needs atLeast below below',
  ),
);

/**
 * Land cover chosen from the relief. Each point takes the first rule whose every band holds; a rule with no `when`
 * takes the rest. See `packages/deadvox/DESIGN.md`, "A world that feels real", and
 * `packages/engine/src/core/baselineCover.ts`, `createBaselineCover`.
 */
const CoverSchema = strictObject({
  /** The run a slope is measured over, either side of the point. */
  slopeStepMetres: PositiveMetres,
  /** A low-frequency seeded field that offsets each input, so class edges wander off the contours. */
  breakup: strictObject({
    wavelengthMetres: PositiveMetres,
    heightMetres: pipe(Metres, minValue(0)),
    slope: pipe(Metres, minValue(0)),
    waterMetres: pipe(Metres, minValue(0)),
  }),
  rules: pipe(
    array(
      pipe(
        strictObject({
          id: Id,
          when: optional(
            pipe(
              strictObject({
                /** Height above the site's ground, in metres. */
                heightMetres: optional(CoverBound),
                /** Rise per metre. */
                slope: optional(CoverBound),
                /** Distance to the nearest standing water, zero inside it. */
                waterMetres: optional(CoverBound),
              }),
              check((when) => Object.keys(when).length > 0, 'needs a band; leave when out for the rest'),
            ),
          ),
          /** Profiles from the site generation's `vegetation.regionProfiles`; a pair splits by its own seeded field. */
          classes: pipe(array(Id), minLength(1), maxLength(2)),
          splitWavelengthMetres: optional(PositiveMetres),
        }),
        check(
          ({ classes, splitWavelengthMetres }) => (classes.length === 2) === (splitWavelengthMetres !== undefined),
          'a pair needs splitWavelengthMetres, and one class none',
        ),
      ),
    ),
    minLength(1),
    check((rules) => new Set(rules.map(({ id }) => id)).size === rules.length, 'rule ids must be unique'),
    check(
      (rules) => rules.every(({ when }, index) => (when === undefined) === (index === rules.length - 1)),
      'only the last rule, which takes the rest, leaves when out',
    ),
  ),
});

export const SiteLayoutSchema = strictObject({
  attemptPolicy: optional(AttemptPolicySchema),
  guidance: optional(GuidanceSchema),
  /** Layout keys are URL scene names, including camel-case names. */
  id: pipe(string(), regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'must be a URL scene name')),
  lootContext: LootContextSchema,
  /** Fixture and showcase layouts are not world sources; unmarked authored layouts contribute building containers and fixed loot. */
  demo: optional(vBoolean()),
  /** Whether the buildings' own spawn markers spawn; absent spawns them. */
  authoredMarkers: optional(vBoolean()),
  /** The render-only weathering profile for this site; absent layouts use the default profile. */
  weatheringProfile: optional(Id),
  /** Odds for the slots every building on this site draws. */
  aftermathOdds: optional(AftermathOddsSchema),
  bounds: LayoutRect,
  /** Foundation elevation: lower face of the top ground block, in metres. */
  ground: HalfMetres,
  /** Calendar time on day 1 for the start rows authored from this site. */
  startTimeGameTimeOfDay: optional(GameTimeOfDay),
  /** Population sources resolved where each actor appears. */
  population: optional(PopulationSchema),
  terrain: array(TerrainPrimitive),
  buildings: array(LayoutBuilding),
  vehicles: optional(array(strictObject({ ...ParkedVehicleFields, position: MetrePosition }))),
  /** Vehicle parking bays: a vehicle's origin and facing, whether or not one is parked there. */
  bays: optional(array(strictObject({ position: MetrePosition, facing: picklist(['n', 'e', 's', 'w']) }))),
  showroom: optional(ShowroomSchema),
  /** Debug lane placement is independent of landscape bounds, so enlarging a view does not move test supplies. */
  player: strictObject({
    position: MetrePosition,
    /** Clockwise degrees from WORLD_NORTH; converted to camera yaw only at startup. */
    bearing: Degrees,
  }),
  actors: array(
    strictObject({
      type: Id,
      outfitMix: optional(Id),
      position: MetrePosition,
      chance: optional(Fraction),
      window: optional(SpawnWindowSchema),
    }),
  ),
  hordes: optional(
    array(
      strictObject({
        id: Id,
        position: MetrePosition,
        type: optional(Id),
        releaseTarget: optional(MetrePosition),
        /** Fewest and most members; a horde without it takes the settlement horde's size. */
        members: optional(tuple([pipe(Count, minValue(1)), pipe(Count, minValue(1))])),
      }),
    ),
  ),
  woodlands: array(strictObject({ polygon: pipe(array(LayoutPoint), minLength(3)), profile: Id })),
  /** Cover read from the relief where no woodland region holds. */
  cover: optional(CoverSchema),
  /** Whether the classes whose profile declares knobs stand them here; off when left out, so a look can compare both. */
  knobs: optional(vBoolean()),
  /** Standing water: wherever a column inside the polygon has its bed below the level, water fills up to it. */
  water: optional(
    array(
      strictObject({
        /** The water's top face, the plane a swimmer floats at; `ground` is instead a block's lower face. */
        level: HalfMetres,
        polygon: pipe(array(LayoutPoint), minLength(3)),
        /** How far from the water the ground turns to sand. */
        shore: pipe(Metres, minValue(0)),
      }),
    ),
  ),
  tracks: array(
    strictObject({
      points: pipe(array(LayoutPoint), minLength(2)),
      width: pipe(Metres, minValue(Number.MIN_VALUE)),
      /** The block the track's surface is made of. */
      surface: Id,
    }),
  ),
  /**
   * Ground a site's plan owns beyond its buildings, such as a compound's yard, so no tree grows there. See
   * `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Compound asks".
   */
  yards: optional(array(LayoutRect)),
  /** Ground surfaced in the open, such as a compound's tarmac. It follows the land, and nothing grows on it. */
  paving: optional(array(strictObject({ rect: LayoutRect, surface: Id }))),
  /** Observation only: playtest metrics record when the player first stands in each beat's area. */
  beats: optional(array(strictObject({ id: Id, area: LayoutRect }))),
  /** Practice's optional modules: the items each teaches and the labels its steps show. */
  practice: optional(
    strictObject({
      exitMark: Id,
      light: optional(
        strictObject({
          light: Id,
          battery: Id,
          labels: strictObject({ start: Name, on: Name, assign: Name, swap: Name, relight: Name }),
        }),
      ),
    }),
  ),
});

const PoolRefSchema = union([KitRefSchema, strictObject({ kind: literal('template'), id: Id, style: optional(Id) })]);

export const MapPoolSchema = strictObject({
  id: Id,
  choices: pipe(
    array(
      strictObject({
        ref: PoolRefSchema,
        weight: pipe(
          number(),
          minValue(0),
          check((value) => Number.isFinite(value), 'must be finite'),
        ),
        atLeast: optional(pipe(number(), integer('must be a whole number'), minValue(1))),
        atMost: optional(pipe(number(), integer('must be a whole number'), minValue(0))),
      }),
    ),
    minLength(1),
    check(
      (rows) => rows.every(({ atLeast, atMost }) => atLeast === undefined || atMost === undefined || atLeast <= atMost),
      'atLeast must not exceed atMost',
    ),
    check(
      (rows) => new Set(rows.map(({ ref }) => `${ref.kind}:${ref.id}@${ref.style ?? ''}`)).size === rows.length,
      'building refs must be unique',
    ),
    check((rows) => rows.some(({ weight }) => weight > 0), 'needs a positive building weight'),
  ),
});

export const StartDescentSchema = variant('kind', [
  strictObject({ kind: literal('ladder'), ladder: CellPosition, upper: CellPosition, lower: CellPosition }),
  strictObject({ kind: literal('stairs'), hatch: CellPosition, upper: CellPosition, lower: CellPosition }),
  strictObject({
    kind: literal('drop'),
    upper: CellPosition,
    edge: CellPosition,
    landing: CellPosition,
    lower: CellPosition,
  }),
]);

/** Block geometry of a street grid, in blocks; shared so a scenario city and the stress city keep the same limits. */
export const CityBlockGeometry = {
  street: pipe(Count, minValue(4), maxValue(64)),
  blockX: pipe(Count, minValue(8), maxValue(256)),
  blockZ: pipe(Count, minValue(8), maxValue(256)),
  pad: pipe(Count, minValue(2), maxValue(32)),
  gap: pipe(Count, minValue(1), maxValue(32)),
  blend: pipe(Count, maxValue(64)),
  rows: pipe(
    Count,
    minValue(2),
    maxValue(8),
    check((value) => value % 2 === 0, 'needs paired rows'),
  ),
};

export const CityBenchmarkSchema = strictObject({
  id: Id,
  settlementKind: Id,
  pool: Id,
  ...CityBlockGeometry,
  reachMetres: PositiveMetres,
});

export const PerimeterCrossingSchema = strictObject({ id: Id, inside: CellPosition, outside: CellPosition });

export type PerimeterCrossingDef = InferOutput<typeof PerimeterCrossingSchema>;

export const CityLotSchema = strictObject({
  id: Id,
  position: tuple([CellCoordinate, CellCoordinate]),
  size: tuple([pipe(Count, minValue(1)), pipe(Count, minValue(1))]),
  turn: picklist([0, 1, 2, 3]),
  /** The population mix for actors appearing inside this placed lot. */
  outfitMix: optional(Id),
  source: optional(
    union([
      strictObject({ kind: picklist(['template', 'assembly']), id: Id, style: optional(Id) }),
      strictObject({ kind: literal('pool'), id: Id }),
    ]),
  ),
  /** A direct crossing prevents a route around the fence from certifying a blocked breach. */
  routes: optional(array(PerimeterCrossingSchema)),
});

/** A corridor under the city; elements, mouths and ports are lists so a later junction is one more entry. */
export const CityUndergroundSchema = strictObject({
  id: Id,
  assembly: Id,
  position: tuple([CellCoordinate, CellCoordinate]),
  turn: picklist([0, 1, 2, 3]),
  /** Ladders up to the street, in element cells. */
  mouths: pipe(array(strictObject({ ladder: CellPosition, upper: CellPosition, lower: CellPosition })), minLength(1)),
  /** Openings into the service: `outside` in element cells; `threshold` and `inside` in service cells. */
  ports: pipe(
    array(strictObject({ id: Id, outside: CellPosition, threshold: CellPosition, inside: CellPosition })),
    minLength(1),
  ),
});
