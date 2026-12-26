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
  boolean as vBoolean,
} from 'valibot';
import { SPAWN_TIME_NAMES } from '../clock.ts';
import { DECAL_KINDS, type DecalKind } from '../decalKinds.ts';
import { LootContextSchema, LootTierSchema, UsageSchema } from '../loot.ts';
import { LiquidAmountSchema, LiquidContentsSchema } from './items.ts';
import { CartridgeOddsSchema } from './loot.ts';
import { ParkedVehicleFields } from './parkedVehicle.ts';
import {
  Color,
  Count,
  Fraction,
  GameTimeOfDay,
  Id,
  NonNegative,
  Positive,
  PositiveGameHours,
  Size,
} from './primitives.ts';

// ---- templates ----

const { placementKey: _fromItsCell, ...TemplateVehicleFields } = ParkedVehicleFields;

const Char = pipe(string(), regex(/^.$/u, 'palette keys are single characters'));

export const DoorLockSchema = strictObject({ id: Id, locked: vBoolean() });

// Names stay names through parsing: the day cycle that gives them meaning is content too (`resolveSpawnTime`).
const SpawnTime = union([picklist(SPAWN_TIME_NAMES), GameTimeOfDay], 'expected a named game time or HH:MM');

export const SpawnWindowSchema = pipe(
  strictObject({ fromGameTimeOfDay: SpawnTime, toGameTimeOfDay: optional(SpawnTime) }),
  check(
    ({ fromGameTimeOfDay, toGameTimeOfDay }) => toGameTimeOfDay === undefined || fromGameTimeOfDay !== toGameTimeOfDay,
    'from and to must differ',
  ),
);

export const FixedLootItem = strictObject({
  item: Id,
  /** How many of the item; of a packaged item, how many filled holders. */
  count: optional(pipe(Count, minValue(1))),
  condition: optional(Fraction),
  /** How full each holder of a packaged item comes, as a share of its packaging count; unset is full. */
  fill: optional(Fraction),
  /** Stocks a packaged item as the bare stack. */
  loose: optional(literal(true)),
  /** Observation only: playtest metrics record when the player first loots or reads this item. */
  key: optional(vBoolean()),
  /** Surface items begin as visible world piles on their furniture's top; other items fill its container. */
  placement: optional(picklist(['surface', 'container'], 'placement must be surface or container')),
  /** Item types fitted at spawn, by slot id: a found gun that comes with its sling. */
  fitted: optional(record(Id, Id)),
  /** Battery charge at spawn as a share of full, for the item if it is a battery and for its fitted batteries. */
  charge: optional(Fraction),
  /** The cell starts charging as its charger is furnished; only a charger's own pocket takes it (`placementLoot.ts`). */
  charging: optional(literal(true)),
  /** The cartridge type filling the row's magazine, or its fitted magazine; unset takes no type. */
  cartridge: optional(Id),
  /** Cartridge types, by weight, one of which fills the magazine when `cartridge` is unset; never with `cartridge`. */
  cartridgeOdds: optional(CartridgeOddsSchema),
  /** How many cartridges that magazine holds; unset rolls from the product's loot policy. */
  load: optional(Count),
  craftedLiquids: optional(pipe(array(LiquidAmountSchema), nonEmpty())),
  liquidContents: optional(LiquidContentsSchema),
});

export const GroundLootSupplySchema = union([
  strictObject({ kind: literal('empty') }),
  strictObject({ kind: literal('table'), table: Id }),
  strictObject({
    kind: literal('fixed'),
    items: pipe(array(omit(FixedLootItem, ['placement', 'charging'])), nonEmpty()),
    table: optional(Id),
  }),
]);

export type GroundLootSupply = InferOutput<typeof GroundLootSupplySchema>;

const SpillSchema = strictObject({
  chance: Fraction,
  wear: Fraction,
  radiusMetres: Positive,
  damagePerSimSecond: Positive,
  damageKind: Id,
  color: Color,
  rimColor: Color,
  cause: pipe(string(), nonEmpty()),
});
export type SpillDef = InferOutput<typeof SpillSchema>;

/** A palette entry that isn't a plain block. */
const PaletteThingSchema = pipe(
  strictObject({
    furniture: optional(Id),
    groundLoot: optional(GroundLootSupplySchema),
    /** The table this container placement rolls. */
    loot: optional(Id),
    lootUsage: optional(UsageSchema),
    /** Exact tier for this point alone, rather than the building's tier range. */
    lootTier: optional(LootTierSchema),
    facing: optional(picklist(['n', 'e', 's', 'w'])),
    /** The face this furniture lies on, when it is not standing on its bottom. */
    tip: optional(picklist(['back', 'front', 'left', 'right', 'top'])),
    /** Initial lock state, only on a door; ids are unique within an authored site. */
    lock: optional(DoorLockSchema),
    /** Boards nailed on one side of an upright door, a `boardings` id, as a player would board it. */
    boarding: optional(strictObject({ type: Id, side: picklist(['front', 'back']) })),
    /** Fastened where it stands, like a fitted cupboard, so the player can't move it. */
    fixed: optional(literal(true)),
    /** A worn share in place of the piece's seeded wear roll, so a fixture can stand a piece at a known condition. */
    wear: optional(Fraction),
    /** A battery piece's stored energy at the start of a new game, as a share of its capacity; empty when unset. */
    stored: optional(Fraction),
    spill: optional(SpillSchema),
    /** Stock every copy of this piece always holds, beside its table's roll. */
    items: optional(pipe(array(omit(FixedLootItem, ['key'])), nonEmpty())),
    /** An actor type that may stand here; the cell itself is air. */
    spawn: optional(Id),
    outfitMix: optional(Id),
    chance: optional(Fraction),
    /** Daily game-clock window; omitted markers spawn when their column loads. */
    window: optional(SpawnWindowSchema),
    /** The ground here: the cell stamps nothing and keeps whatever surface the site put under the item. */
    ground: optional(literal(true)),
    /**
     * A parked vehicle, its marked box the room for the whole one. Its placement key is made from where it stands
     * (`packages/engine/src/core/templates.ts`, `placedVehicles`), so none is written.
     */
    vehicle: optional(strictObject(TemplateVehicleFields)),
  }),
  check(
    (e) => [e.furniture, e.spawn, e.ground, e.groundLoot, e.vehicle].filter((part) => part !== undefined).length === 1,
    'needs exactly one of "furniture", "spawn", "ground", "groundLoot" or "vehicle"',
  ),
  check((e) => !e.spill || (Boolean(e.furniture) && !e.tip), 'a spill needs upright furniture'),
  check((e) => e.spawn !== undefined || e.window === undefined, '"window" only goes with "spawn"'),
  check((e) => e.spawn !== undefined || e.outfitMix === undefined, '"outfitMix" only goes with "spawn"'),
  check(
    (e) =>
      e.furniture !== undefined ||
      (e.loot === undefined &&
        e.facing === undefined &&
        e.tip === undefined &&
        e.lock === undefined &&
        e.boarding === undefined &&
        e.fixed === undefined &&
        e.wear === undefined &&
        e.stored === undefined &&
        e.items === undefined),
    '"loot", "facing", "tip", "lock", "boarding", "fixed", "wear", "stored" and "items" only go with "furniture"',
  ),
  check((e) => e.spawn !== undefined || e.chance === undefined, '"chance" only goes with "spawn"'),
);

/** Template-local block coordinates; horizontal half cells permit centred, two-cell-wide landings. */
export const CellCoordinate = pipe(
  number(),
  check((v) => Number.isFinite(v) && Number.isInteger(v * 2), 'must be on the half-cell grid'),
);

export const CellPosition = tuple([CellCoordinate, Count, CellCoordinate]);

export const StairSchema = strictObject({
  from: Id,
  to: Id,
  lower: CellPosition,
  upper: CellPosition,
  width: pipe(Count, minValue(2)),
  block: Id,
});

/**
 * The local way a building type declares from its lot's road connection to its door: a trodden trail riding the
 * terrain, or steps climbing to a door above the road. The declaration sits on the building's own access, beside
 * `front`, so the type decides whether it gets a way and of which kind; the lot and terrain path places it
 * (`packages/engine/src/core/lotApproach.ts`, `layoutApproaches`). No way is drawn where the door meets the road.
 */
export const ApproachSchema = strictObject({
  /** The way's kind: the terrain mechanisms that draw it, dispatched on this key. */
  kind: picklist(['trail', 'steps']),
  /** The block the way's surface is made of, resolved as a track's surface is. */
  surface: Id,
  /** The way's width in metres; unset is one metre, the width of a doorway. */
  widthMetres: optional(
    pipe(
      Positive,
      check((value) => Number.isInteger(value * 2), 'approach width must sit on the half-metre grid'),
    ),
  ),
});

export type ApproachDef = InferOutput<typeof ApproachSchema>;

export const TemplateAccessSchema = strictObject({
  ground: Id,
  entrance: CellPosition,
  /**
   * The footprint edge the building declares as its front, where its entrance opens; absent means north. The
   * building's own access is the one authority: no site or placement declares a competing front, and placement only
   * turns this edge where it turned north before (`packages/engine/src/core/cityPlan.ts`, `frontTurn`).
   */
  front: optional(picklist(['n', 'e', 's', 'w'])),
  /** The local way from the lot's road connection to the door this front opens on; absent means none. */
  approach: optional(ApproachSchema),
  storeys: pipe(array(strictObject({ id: Id, floor: Count })), nonEmpty()),
  stairs: array(StairSchema),
});

const OwnershipSchema = strictObject({
  /** '.' leaves terrain alone, S claims occupancy, A excavates, R reserves empty circulation. */
  layers: array(array(pipe(string(), regex(/^[.SAR]*$/)))),
});

const DecalVariantSchema = strictObject({
  sizeMetres: tuple([Positive, Positive]),
  color: Color,
  agedColor: Color,
  opacity: Fraction,
  agedOpacity: Fraction,
  ageingGameHours: PositiveGameHours,
  noiseScale: Positive,
  edgeRaggedness: Fraction,
  /** Normalized line segments, each [x0, y0, x1, y1, width]. */
  strokes: pipe(
    array(
      pipe(
        tuple([Fraction, Fraction, Fraction, Fraction, Fraction]),
        check(([x0, y0, x1, y1, width]) => width > 0 && (x0 !== x1 || y0 !== y1), 'needs a nonzero stroke'),
      ),
    ),
    maxLength(64),
  ),
});

export const DecalSchema = strictObject({
  kind: picklist(Object.keys(DECAL_KINDS) as DecalKind[]),
  at: tuple([number(), number(), number()]),
  door: optional(tuple([number(), number(), number()])),
  normal: picklist(['n', 'e', 's', 'w', 'up', 'down']),
  rotation: number(),
  variants: pipe(array(DecalVariantSchema), nonEmpty(), maxLength(32)),
});

export type DecalDef = InferOutput<typeof DecalSchema>;

export const BuildingEligibilitySchema = strictObject({
  settlementKinds: pipe(array(Id), nonEmpty()),
});

const ConditionSchema = strictObject({ mean: Fraction, spread: Fraction, paneThreshold: Fraction });

export const TemplateSchema = strictObject({
  id: Id,
  lootContext: LootContextSchema,
  eligibility: optional(BuildingEligibilitySchema),
  /** The most storeys the stress-test city stacks this template to; absent means no limit. */
  maxStoreys: optional(pipe(Count, minValue(1), maxValue(8))),
  /** Initial block and window-frame condition; panes below the authored threshold start missing. */
  condition: optional(ConditionSchema),
  /** Blocks: [x, y, z]. */
  size: Size,
  /** What each character means: a block id ("air" for empty), or furniture or a spawn point. */
  palette: record(Char, union([Id, PaletteThingSchema])),
  /** Layers from the bottom up; each is rows along z of characters along x. */
  layers: array(array(string())),
  decals: optional(pipe(array(DecalSchema), maxLength(128))),
  /** Explicit floors and flights, never stress-test repetitions. Floor heights are feet heights in blocks. */
  access: optional(TemplateAccessSchema),
  ownership: optional(OwnershipSchema),
});

const KitSize = pipe(
  Size,
  check(
    ([x, y, z]) => Number.isSafeInteger(x * y * z) && x * y * z <= 1_048_576,
    'kit volume exceeds the allocation bound',
  ),
);

/** Roles a style binding must bind to a solid block, because support and standing proofs read solidity. */
export const STRUCTURAL_MATERIAL_ROLES = ['shell', 'interior_wall', 'interior_floor', 'roof', 'support'] as const;

const MaterialRole = picklist([...STRUCTURAL_MATERIAL_ROLES, 'trim', 'opening']);

/** A kind of non-default condition a drawn variant shows. See `packages/deadvox/docs/aftermath.md`, "Aftermath odds". */
export const AftermathTagSchema = strictObject({ id: Id });

/** The aftermath tags a style, piece or assembly shows wherever a slot draws it. */
const AftermathTags = optional(pipe(array(Id), nonEmpty()));

/** A weight multiplier per aftermath tag; an unset tag keeps the next scope out's, and 1 at the outermost. */
export const AftermathOddsSchema = record(Id, NonNegative);

export const MapStyleSchema = strictObject({
  id: Id,
  aftermath: AftermathTags,
  bindings: record(Id, strictObject({ role: MaterialRole, block: Id })),
});

const KitBoxSchema = strictObject({ min: tuple([Count, Count, Count]), size: KitSize });

export const KitAnchorSchema = strictObject({ at: CellPosition, kind: picklist(['standing', 'interaction', 'point']) });

export const KitPortSchema = strictObject({
  id: Id,
  type: Id,
  at: CellPosition,
  facing: picklist(['n', 'e', 's', 'w', 'up', 'down']),
  traversal: picklist(['walk', 'climb', 'drop', 'sealed']),
  aperture: tuple([pipe(Count, minValue(1)), pipe(Count, minValue(1))]),
  clearance: KitBoxSchema,
  standing: CellPosition,
});

/**
 * A named road profile: the one width and surface authority for every port whose `type` names it and every track
 * it composes. A track has exactly these two fields, and no road class exists until something reads one.
 */
export const RoadProfileSchema = strictObject({
  id: Id,
  /** The block the road's track surface is made of. */
  surface: Id,
  /** Metres, so track widths read in the same unit; on the half-metre grid so a port aperture can check against it. */
  widthMetres: pipe(
    Positive,
    check((value) => Number.isInteger(value * 2), 'road width must sit on the half-metre grid'),
  ),
});

export type RoadProfileDef = InferOutput<typeof RoadProfileSchema>;

/** A piece's road passage, tied to its mouths; see `MapPieceSchema`, `route`. */
const PieceRoute = pipe(
  array(CellPosition),
  minLength(2, 'a route needs a mouth at each end'),
  check(
    (points) => points.every((point, index) => index === 0 || point.join(',') !== points[index - 1]!.join(',')),
    'route points must not repeat a neighbour',
  ),
);

/** A route mouth matches a port point-for-point, so a tied route mouth and its port stay one claim. */
const atPort = (point: readonly [number, number, number], port: { at: readonly number[] }): boolean =>
  port.at.every((value, axis) => value === point[axis]);

export const MapPieceSchema = pipe(
  strictObject({
    id: Id,
    lootContext: LootContextSchema,
    size: KitSize,
    style: Id,
    condition: optional(ConditionSchema),
    aftermath: AftermathTags,
    palette: record(Char, union([strictObject({ role: MaterialRole, material: Id }), PaletteThingSchema])),
    layers: array(array(string())),
    decals: optional(pipe(array(DecalSchema), maxLength(128))),
    ownership: OwnershipSchema,
    anchors: record(Id, KitAnchorSchema),
    ports: array(KitPortSchema),
    /**
     * The piece's own road passage: from one walk port's mouth to another, through the points the road follows.
     * Compilation projects it exactly as it projects ports, and the layout track draws it rather than inferring
     * a line from pavement blocks.
     */
    route: optional(PieceRoute),
  }),
  check(
    (piece) =>
      piece.route === undefined ||
      piece.route!.every((point) => point.every((value, axis) => value >= 0 && value <= piece.size[axis]!)),
    'route points must stay inside the piece',
  ),
  check(
    (piece) =>
      piece.route === undefined ||
      (() => {
        const ends = [piece.route![0]!, piece.route!.at(-1)!];
        const mouths = ends.map((end) => piece.ports.find((port) => port.traversal === 'walk' && atPort(end, port)));
        return mouths.every(Boolean) && mouths[0] !== mouths[1];
      })(),
    'route endpoints must sit on two distinct walk ports of this piece',
  ),
);

export const KitRefSchema = strictObject({ kind: picklist(['piece', 'assembly']), id: Id, style: optional(Id) });

const KitSlotSchema = pipe(
  strictObject({
    id: Id,
    at: tuple([Count, Count, Count]),
    size: KitSize,
    turn: picklist([0, 1, 2, 3]),
    choices: optional(pipe(array(strictObject({ ref: KitRefSchema, weight: Positive })), nonEmpty())),
    pool: optional(Id),
    /** Every alternative leaves the slot passable, so a briefed building's walks may cross it. */
    doorway: optional(literal(true)),
  }),
  check((slot) => (slot.choices === undefined) !== (slot.pool === undefined), 'needs exactly one of choices or pool'),
);

const KitEndpointSchema = strictObject({ slot: Id, port: Id });

const KitJoinSchema = strictObject({
  id: Id,
  a: KitEndpointSchema,
  b: KitEndpointSchema,
  seam: strictObject({ piece: Id, at: tuple([Count, Count, Count]), turn: picklist([0, 1, 2, 3]), a: Id, b: Id }),
});

export const MapAssemblySchema = strictObject({
  id: Id,
  lootContext: LootContextSchema,
  eligibility: optional(BuildingEligibilitySchema),
  /** The building brief this assembly answers. */
  brief: optional(Id),
  condition: optional(ConditionSchema),
  aftermath: AftermathTags,
  /** Odds for every slot this assembly and its nested assemblies draw, over the scopes around it. */
  aftermathOdds: optional(AftermathOddsSchema),
  size: KitSize,
  slots: array(KitSlotSchema),
  joins: array(KitJoinSchema),
  anchors: record(Id, KitAnchorSchema),
  ports: array(strictObject({ id: Id, slot: Id, port: Id })),
  access: optional(TemplateAccessSchema),
});

export const MapSiteSchema = strictObject({
  id: Id,
  assembly: Id,
  origin: tuple([pipe(number(), integer()), pipe(number(), integer()), pipe(number(), integer())]),
  turn: picklist([0, 1, 2, 3]),
  routes: pipe(
    array(strictObject({ from: Id, to: Id, traversal: picklist(['walk', 'climb']), return: vBoolean() })),
    nonEmpty(),
  ),
});
