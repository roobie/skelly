import {
  array,
  check,
  gtValue,
  type InferOutput,
  literal,
  ltValue,
  maxLength,
  maxValue,
  minLength,
  minValue,
  nonEmpty,
  number,
  optional,
  picklist,
  pipe,
  record,
  strictObject,
  tuple,
  union,
  variant,
  boolean as vBoolean,
} from 'valibot';
import { DAY_PHASES } from '../dayPhase.ts';
import { onPlacementGrid, PLACEMENT_GRID_METRES } from '../placementGrid.ts';
import { SCENARIO_KINDS } from '../scenarioKinds.ts';
import { AttemptPolicySchema } from './attemptPolicy.ts';
import {
  CityBlockGeometry,
  CityLotSchema,
  CityUndergroundSchema,
  FixedLootOverride,
  LayoutRect,
  PerimeterCrossingSchema,
  PopulationSchema,
  SiteLayoutSchema,
} from './layouts.ts';
import { ParkedVehicleFields } from './parkedVehicle.ts';
import { Count, GameHours, Id, NonNegative, Positive, PositiveGameHours } from './primitives.ts';
import { AftermathOddsSchema, CellCoordinate, CellPosition } from './templates.ts';

/** One release: every member kind arrives at once, each as its own horde. See `packages/deadvox/DESIGN.md`, "Scenario events". */
const HordeEffectSchema = strictObject({
  kind: literal('releaseHorde'),
  members: pipe(array(strictObject({ actor: Id, count: pipe(Count, minValue(1)) })), nonEmpty('needs a member')),
  at: CellPosition,
});

/** A scenario event: once its trigger has passed and every condition holds, its effects apply once. See `packages/deadvox/SLICE-5.md`, "Settled event and playtest rules". */
const EventRuleSchema = strictObject({
  id: Id,
  trigger: union([strictObject({ kind: literal('elapsed'), afterGameHours: PositiveGameHours })]),
  conditions: optional(
    array(union([strictObject({ kind: literal('dayPhase'), phases: pipe(array(picklist(DAY_PHASES)), nonEmpty()) })])),
    [],
  ),
  effects: pipe(array(union([HordeEffectSchema])), nonEmpty('needs an effect')),
});

export type EventRuleDef = InferOutput<typeof EventRuleSchema>;

const CityScenarioSchema = strictObject({
  attemptPolicy: optional(AttemptPolicySchema),
  id: Id,
  kind: literal(SCENARIO_KINDS.assembledCity),
  outbreakAgeGameHours: PositiveGameHours,
  /** Odds for every slot the city's buildings draw. */
  aftermathOdds: optional(AftermathOddsSchema),
  decalLimit: pipe(Count, maxValue(4096)),
  body: Id,
  compression: Id,
  serviceTemplate: Id,
  composition: optional(
    strictObject({
      fixedLoot: pipe(array(FixedLootOverride), nonEmpty('needs a fixed resource source')),
      events: optional(
        array(
          strictObject({
            template: Id,
            lot: Id,
            at: CellPosition,
            fixedLoot: pipe(array(FixedLootOverride), nonEmpty('needs a promised item')),
          }),
        ),
      ),
      /** Core stock the instance promises in a fixed lot's building; the building's template stays unchanged. */
      stops: optional(
        array(
          strictObject({
            lot: Id,
            fixedLoot: pipe(array(FixedLootOverride), nonEmpty('needs a promised item')),
          }),
        ),
      ),
      leads: tuple([
        strictObject({
          template: Id,
          fixedLoot: optional(array(FixedLootOverride)),
          lot: optional(Id),
          at: optional(CellPosition),
          standing: optional(CellPosition),
        }),
        strictObject({
          template: Id,
          fixedLoot: optional(array(FixedLootOverride)),
          lot: optional(Id),
          at: optional(CellPosition),
          standing: optional(CellPosition),
        }),
      ]),
      landmarks: tuple([Id, Id]),
      landmarkPositions: optional(tuple([CellPosition, CellPosition])),
      incidentalTemplates: pipe(array(Id), minLength(1), maxLength(32)),
      objective: CellPosition,
      objectiveFace: CellPosition,
      retreat: CellPosition,
      /**
       * Service-local unless `lot` names a fixed lot, whose stop then holds the stock and whose local frame the poses
       * use. A `key` route is proved from the start: up its climbs to the holder, back down, then to the resource.
       */
      resources: pipe(
        array(
          strictObject({
            at: CellPosition,
            standing: CellPosition,
            lot: optional(Id),
            key: optional(
              strictObject({
                at: CellPosition,
                standing: CellPosition,
                climbs: optional(
                  array(strictObject({ ladder: CellPosition, upper: CellPosition, lower: CellPosition })),
                  [],
                ),
              }),
            ),
          }),
        ),
        nonEmpty('needs a resource standing pose'),
      ),
      storeys: pipe(array(strictObject({ id: Id, standing: CellPosition })), minLength(1), maxLength(16)),
      seals: optional(
        array(
          strictObject({
            doors: pipe(array(CellPosition), nonEmpty()),
            key: CellPosition,
            held: optional(literal(true)),
            standing: CellPosition,
          }),
        ),
        [],
      ),
      stairs: optional(array(strictObject({ upper: CellPosition, lower: CellPosition })), []),
      descents: pipe(
        array(strictObject({ ladder: CellPosition, upper: CellPosition, lower: CellPosition })),
        maxLength(32),
      ),
    }),
  ),
  portal: strictObject({
    hatch: CellPosition,
    ladder: CellPosition,
    upper: CellPosition,
    lower: CellPosition,
  }),
  eventRules: optional(array(EventRuleSchema), []),
  /** Safety ceiling the scenario pack can afford for one release, the sum of its members. */
  hordeCountBudget: optional(pipe(Count, minValue(1))),
  /** The ordinary buildings' street pressure; authored markers are separate from it. */
  population: strictObject({
    settlementPressure: vBoolean(),
    authoredMarkers: vBoolean(),
    /** Ordinary buildings per street group; each group gets roadside stragglers. */
    groupSize: pipe(Count, minValue(1), maxValue(64)),
    /** Hordes in the whole city, each on a different seeded street group. */
    hordes: pipe(Count, maxValue(16)),
    hordeAreas: optional(array(LayoutRect)),
    /** Metres each side of a street's centreline where stragglers stand. */
    roadsideOffset: pipe(Count, minValue(1), maxValue(32)),
    /** Stragglers added to each group on top of its baseline settlement count. */
    extraStragglers: pipe(Count, maxValue(16)),
    /** Population sources resolved where each actor or horde is created. */
    outfit: optional(PopulationSchema),
  }),
  city: strictObject({
    settlementKind: Id,
    blocksX: pipe(Count, minValue(1), maxValue(4)),
    blocksZ: pipe(Count, minValue(1), maxValue(4)),
    ...CityBlockGeometry,
    /** Holds the ground at the city floor beyond the bounds instead of blending to the natural terrain, so a confined playtest site has no relief. */
    flatSurroundings: optional(vBoolean()),
    perimeter: optional(
      strictObject({
        block: Id,
        height: pipe(Count, minValue(1), maxValue(32)),
        thickness: pipe(Count, minValue(2), maxValue(8)),
        /** Solid wire fence on top of the wall. */
        wire: optional(strictObject({ block: Id, height: pipe(Count, minValue(1), maxValue(8)) })),
        /** Assembly set against the wall's inside face every `pitch` blocks, facing inward. */
        lining: optional(strictObject({ assembly: Id, pitch: pipe(Count, minValue(2), maxValue(64)) })),
        /** Assembly set against the wall where the central street meets it. */
        gate: optional(strictObject({ assembly: Id })),
      }),
    ),
    /** One row of buildings around the grid, backs to the wall and fronts to the outermost street. */
    ring: optional(strictObject({ pool: Id, setback: pipe(Count, minValue(1), maxValue(64)) })),
    streetProps: optional(pipe(array(Id), maxLength(16))),
    bounds: optional(LayoutRect),
    lots: optional(array(CityLotSchema)),
    underground: optional(array(CityUndergroundSchema)),
    fillRows: optional(vBoolean()),
    paving: optional(array(LayoutRect)),
    service: optional(
      strictObject({
        cell: tuple([CellCoordinate, CellCoordinate]),
        turn: picklist([0, 1, 2, 3]),
        routes: optional(array(PerimeterCrossingSchema)),
      }),
    ),
    pool: Id,
  }),
});

const NonnegativeFinite = pipe(
  number(),
  minValue(0),
  check((value) => Number.isFinite(value), 'must be finite'),
);

// Placement snaps to the placement grid, so a fixed spot must already lie on it or it would silently move.
const OnPlacementGrid = pipe(
  number(),
  check(onPlacementGrid, `must be a multiple of ${PLACEMENT_GRID_METRES} m, the placement grid`),
);

// A rectangle turned with its plan covers the same block centres only when every edge lies on the grid, and so does the
// corner of the bounds the plan stands from.
const GridRect = pipe(
  strictObject({ x0: OnPlacementGrid, z0: OnPlacementGrid, x1: OnPlacementGrid, z1: OnPlacementGrid }),
  LayoutRect,
);

const DistanceCurveSchema = strictObject({
  from: Id,
  curve: pipe(
    array(tuple([NonnegativeFinite, NonnegativeFinite])),
    minLength(2),
    check((rows) => rows.every((row, i) => i === 0 || row[0] > rows[i - 1]![0]), 'distances must increase'),
    check((rows) => rows.some((row) => row[1] > 0), 'needs a positive weight'),
  ),
});

const PlaceAskSchema = strictObject({
  kind: literal('place'),
  id: Id,
  /** A literal template or a curated map assembly, by id, as a layout building names its building. */
  template: optional(Id),
  /** A map pool the ask draws its one building from, so prevalence stays with the pool. */
  pool: optional(Id),
  /** A map style an assembly hands down to its pieces. A pool row carries its own. */
  style: optional(Id),
  supplies: optional(array(Id), []),
  settlementKind: optional(Id),
  distance: optional(DistanceCurveSchema),
  /** Fixed metres [x, z] for the building's footprint's minimum corner in the turn it takes, in place of a random
   * spot. Excludes `distance`. */
  at: optional(tuple([OnPlacementGrid, OnPlacementGrid])),
  /** Metres the ask owns: its footprint with the apron, and the road transitions docked at its gates, stand wholly
   * inside in the turn they take, so a large compound cannot spill into a neighbour's area. */
  within: optional(LayoutRect),
  /** Vehicles parked beside the building, on its lot's floor: each at template cells [x, z] and a facing as the template
   * stands unturned, so the building's turn carries both. Needs a template. */
  vehicles: optional(array(strictObject({ ...ParkedVehicleFields, at: tuple([CellCoordinate, CellCoordinate]) }))),
});

/** Who stands somewhere, and how many: the draw a fill row's building and a compound's yard share. */
const OccupantDraw = {
  actors: pipe(
    array(strictObject({ actor: Id, weight: NonnegativeFinite })),
    check((rows) => rows.some(({ weight }) => weight > 0), 'needs a positive weight'),
  ),
  /** Fewest and most occupants one building, or one compound's yard, gets. */
  count: pipe(
    tuple([Count, Count]),
    check(([fewest, most]) => fewest <= most, 'fewest must not exceed most'),
  ),
};

/** Who stands around a filled cell's building: a seeded count of a weighted actor mix, set on open ground near it. */
const OccupantsSchema = strictObject({
  ...OccupantDraw,
  /** Metres beyond the building's reserved rectangle within which they stand, on the placement grid they stand on. */
  withinMetres: pipe(OnPlacementGrid, minValue(1)),
});

/** One building of a compound, at a literal spot on the compound's plan as the plan stands unturned. */
const CompoundChildSchema = strictObject({
  id: Id,
  /** A literal template or a curated map assembly, by id, as a layout building names its building. */
  template: optional(Id),
  /** A map pool the child draws its one building from. */
  pool: optional(Id),
  /** A map style an assembly hands down to its pieces. A pool row carries its own. */
  style: optional(Id),
  /** Metres [x, z] of the footprint's minimum corner on the unturned plan, in the child's own turn. */
  at: tuple([OnPlacementGrid, OnPlacementGrid]),
  rotation: picklist([0, 90, 180, 270]),
  /**
   * What the child is to the compound: a building to walk into; a stretch of its perimeter, which closes the plan but
   * is no destination; a gate, a stretch of perimeter whose road ports on the plan's edge are the compound's ways in;
   * ground, a surface laid in the open, which is no destination either; or a feature, things left standing in the
   * open, no destination either. A gate is an assembly, since only an assembly carries ports.
   */
  part: optional(picklist(['building', 'perimeter', 'gate', 'ground', 'feature']), 'building'),
});

/**
 * Several buildings on one authored plan that takes a whole cell of a grid over the bounds: the plan's children stand
 * at their literal spots, turned with the plan, each as a layout building of its own. See
 * `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Compound asks".
 */
const CompoundAskSchema = strictObject({
  kind: literal('compound'),
  id: Id,
  /** The chance a seed asks for it at all; absent, every seed does. Why only a compound has one:
   * `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Occasional compounds". */
  chance: optional(pipe(number(), gtValue(0, 'must be more than 0'), ltValue(1, 'must be below 1'))),
  /** The cell edge of the grid whose one cell the compound takes, aligned to the bounds' minimum corner. */
  cellMetres: pipe(OnPlacementGrid, minValue(PLACEMENT_GRID_METRES)),
  /** Metres [x, z] the plan spans unturned; the compound stands centred in its cell. */
  size: tuple([
    pipe(OnPlacementGrid, minValue(PLACEMENT_GRID_METRES)),
    pipe(OnPlacementGrid, minValue(PLACEMENT_GRID_METRES)),
  ]),
  /** Weights the choice of cell by each cell centre's distance from a placed ask; without it every free cell is as likely. */
  distance: optional(DistanceCurveSchema),
  children: pipe(array(CompoundChildSchema), nonEmpty('needs a child')),
  /** Open ground the plan surfaces: a block, and rectangles in metres on the unturned plan. */
  paving: optional(strictObject({ surface: Id, rects: pipe(array(GridRect), nonEmpty('needs a rectangle')) })),
  /** Who stands in its open ground, anywhere on the plan between its children. */
  occupants: optional(strictObject(OccupantDraw)),
});

const FillRowFields = {
  /** The map pool each of the row's cells draws its building from, under the pool rows' `atLeast` and `atMost`. */
  pool: Id,
  occupants: optional(OccupantsSchema),
};

/**
 * One building in each free cell of a grid over the bounds: the `mix` rows claim their counts of cells first, in
 * order, and `rest` takes every cell left. See `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Fill asks".
 */
const FillAskSchema = strictObject({
  kind: literal('fill'),
  id: Id,
  /** The grid's cell edge, aligned to the bounds' minimum corner. */
  cellMetres: pipe(OnPlacementGrid, minValue(PLACEMENT_GRID_METRES)),
  mix: optional(
    array(
      strictObject({
        ...FillRowFields,
        count: pipe(Count, minValue(1)),
        /** Weights the row's choice of cells by each cell centre's distance from a placed ask; without it every free cell is as likely. */
        distance: optional(DistanceCurveSchema),
      }),
    ),
    [],
  ),
  rest: strictObject({
    ...FillRowFields,
    /** The share of the cells left that stay empty. */
    emptyShare: optional(pipe(NonnegativeFinite, maxValue(1)), 0),
  }),
});

/** A share of a whole, from none to all. */
const Share = pipe(NonnegativeFinite, maxValue(1));

/**
 * What one road class joins to the network: two exits on opposite sides of the bounds, drawn per seed, with a road
 * through between them; a placed ask, at its building's front or, for a compound, at the first of its gates onto the
 * class's profile a road reaches; or a seeded share of a fill ask's placed buildings, at their fronts.
 */
const RoadJoinSchema = variant('kind', [
  strictObject({
    kind: literal('through'),
    /** Where along its side each exit stands, as shares of the side from its west or north end, least to most. */
    along: pipe(
      tuple([Share, Share]),
      check(([least, most]) => least <= most, 'needs its least no more than its most'),
    ),
  }),
  strictObject({ kind: literal('ask'), ask: Id }),
  strictObject({ kind: literal('fill'), ask: Id, share: Share }),
]);

/**
 * A road network: each class routes its roads over the land to the network laid so far, in order. See
 * `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Road networks".
 */
const RoadsAskSchema = strictObject({
  kind: literal('roads'),
  id: Id,
  /** The router's grid: metres between the points a route is searched over. */
  gridMetres: pipe(OnPlacementGrid, minValue(1)),
  roads: pipe(
    array(
      strictObject({
        id: Id,
        /** The road profile its roads are laid with, which fixes their width and surface. */
        profile: Id,
        /** The steepest rise per metre along a road of the class. */
        maxGrade: pipe(
          Positive,
          check((grade) => grade < 1, 'must stay below 1'),
        ),
        joins: pipe(array(RoadJoinSchema), nonEmpty('needs a join')),
      }),
    ),
    nonEmpty('needs a road class'),
  ),
});

const AnchorFields = {
  id: Id,
  minDistance: NonnegativeFinite,
  clearOf: array(picklist(['woodland', 'building'])),
  spawnMarginMetres: NonnegativeFinite,
  woodlandDensityFloor: pipe(NonnegativeFinite, maxValue(1)),
};

const AnchorSchema = variant('kind', [
  strictObject({
    ...AnchorFields,
    kind: literal('edge'),
    /** The one side of the bounds the anchor stands on; without it, anywhere on the perimeter. */
    side: optional(picklist(['n', 'e', 's', 'w'])),
  }),
  /** A seeded point anywhere on the land. */
  strictObject({ ...AnchorFields, kind: literal('open') }),
  strictObject({ ...AnchorFields, kind: literal('cell'), at: CellPosition }),
  /** Where a through road of the network leaves the bounds: its first or second exit. */
  strictObject({ ...AnchorFields, kind: literal('exit'), road: Id, end: picklist([0, 1]) }),
]);

const AnchoredEventRuleSchema = strictObject({
  ...EventRuleSchema.entries,
  effects: pipe(
    array(
      strictObject({
        ...HordeEffectSchema.entries,
        at: union([Id, pipe(array(Id), nonEmpty())]),
      }),
    ),
    nonEmpty(),
  ),
});

const ArrivalWindowSchema = pipe(
  strictObject({ fromGameHours: GameHours, toGameHours: GameHours }),
  check(({ fromGameHours, toGameHours }) => fromGameHours <= toGameHours, 'needs from no later than to'),
);

/**
 * A wave director: the compiler expands it per seed into ordinary event rules, before the session. See
 * `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Wave director".
 */
const WavesSchema = strictObject({
  /** Anchors a wave may arrive at, one drawn per wave. */
  edges: pipe(array(Id), nonEmpty('needs an edge anchor')),
  /** Waves are composed for the slots that start before it, so the schedule stays finite. */
  horizonGameHours: PositiveGameHours,
  /** At most one wave arrives in a slot. */
  slotGameHours: PositiveGameHours,
  /** Piecewise linear over the time since the run started; it holds its end knots beyond them. */
  threat: pipe(
    array(strictObject({ atGameHours: GameHours, threat: NonNegative })),
    nonEmpty('needs a threat knot'),
    check(
      (knots) => knots.every((knot, index) => index === 0 || knots[index - 1]!.atGameHours < knot.atGameHours),
      'needs its knots in rising time',
    ),
  ),
  /** Authored order is precedence: an earlier beat takes a slot two beats land in. */
  beats: pipe(
    array(
      strictObject({
        id: Id,
        firstSlot: Count,
        /** Slots to the beat's next wave, drawn by weight. */
        gaps: pipe(array(strictObject({ slots: pipe(Count, minValue(1)), weight: Positive })), nonEmpty('needs a gap')),
        /** The share of the threat a wave of this beat spends, drawn between the two. */
        share: pipe(
          tuple([pipe(NonNegative, maxValue(1)), pipe(Positive, maxValue(1))]),
          check(([least, most]) => least <= most, 'needs its least share no more than its most'),
        ),
        /** When in its slot a wave arrives. */
        within: ArrivalWindowSchema,
        /** A due wave waits for one of these phases; without them it arrives in any phase. */
        phases: optional(pipe(array(picklist(DAY_PHASES)), nonEmpty())),
        /** Only a slot starting before this time since the run started holds its wave to the phases. */
        phasesUntilGameHours: optional(GameHours),
        /** When in a slot that holds its wave to the phases the wave arrives; without it, `within`. */
        heldWithin: optional(ArrivalWindowSchema),
      }),
    ),
    nonEmpty('needs a beat'),
  ),
  /** The kinds a wave may spend its threat on, priced in this scenario. */
  roster: pipe(
    array(
      strictObject({
        actor: Id,
        cost: Positive,
        unlockGameHours: GameHours,
        most: optional(pipe(Count, minValue(1))),
      }),
    ),
    nonEmpty('needs a roster row'),
  ),
});

export type WavesDef = InferOutput<typeof WavesSchema>;

/** One authored connection: which placed gates the road joins, and the transition piece that mates them. */
const SiteLinkSchema = strictObject({
  id: Id,
  /** The already-placed ask whose exported gate the road leaves. */
  from: strictObject({ ask: Id, port: Id }),
  /** The ask being placed whose exported gate the road reaches; its placement retries until the road fits. */
  to: strictObject({ ask: Id, port: Id }),
  /** The transition assembly mated to both gates: `gate` docks with the compound, `outward` faces the track. */
  transition: strictObject({ assembly: Id, gate: Id, outward: Id }),
});

/** Least and most of a drawn value. */
const Span = pipe(
  tuple([Positive, Positive]),
  check(([least, most]) => least <= most, 'needs its least no more than its most'),
);
const CountSpan = pipe(
  tuple([Count, Count]),
  check(([least, most]) => least <= most, 'needs its least no more than its most'),
);
/**
 * A row's id names its seeded stream, so adding or reordering rows changes no other row's random draws; placement and
 * acceptance still depend on row order, since each candidate is tested against what earlier rows drew.
 */
const ReliefRowFields = { id: Id, /** How many forms of the row are drawn. */ count: CountSpan };
const LineFormFields = {
  ...ReliefRowFields,
  lengthMetres: Span,
  /** How far the form falls off its line, each side. */
  widthMetres: Span,
  /** Furthest the line's midpoint swings off straight. */
  bendMetres: NonNegative,
};

/**
 * The land's shape, drawn per seed into the layout's terrain. See `packages/deadvox/docs/decisions/0010-composed-sites.md`,
 * "Relief".
 */
const ReliefSchema = strictObject({
  /** Steepest rise per metre any mix of forms may reach; a block per half-metre column is 1, past which a walker
   * would need to climb. */
  maxGrade: pipe(
    Positive,
    check((grade) => grade < 1, 'must stay below 1'),
  ),
  /** Metres inside the bounds no form reaches, so the land meets the world around it, and edge arrivals, on calm ground. */
  edgeMetres: NonNegative,
  /** Metres around each fixed-spot ask, in any turn it takes, no form reaches. */
  aroundFixedMetres: NonNegative,
  /** Tries each form gets at a place where it fits; a form that finds none is left out. */
  attempts: pipe(Count, minValue(1)),
  forms: array(
    variant('kind', [
      strictObject({ kind: literal('ridge'), ...LineFormFields, riseMetres: Span }),
      strictObject({ kind: literal('valley'), ...LineFormFields, depthMetres: Span }),
      strictObject({
        kind: literal('hill'),
        ...ReliefRowFields,
        radiusMetres: Span,
        /** The long radius over the short. */
        aspect: pipe(
          Span,
          check(([least]) => least >= 1, 'must be 1 or more'),
        ),
        riseMetres: Span,
      }),
    ]),
  ),
  /** Standing water in hollows: each body cuts a basin where the land already lies lowest among its tries. */
  water: array(
    strictObject({
      ...ReliefRowFields,
      radiusMetres: Span,
      aspect: pipe(
        Span,
        check(([least]) => least >= 1, 'must be 1 or more'),
      ),
      depthMetres: Span,
      /** Least depth of water over the deepest bed, past the ground's noise. */
      leastDepthMetres: Positive,
      /** Dry rim kept above the water past the ground's noise, so no edge of the body stands as a wall. */
      freeboardMetres: NonNegative,
      shoreMetres: NonNegative,
    }),
  ),
});

export type ReliefDef = InferOutput<typeof ReliefSchema>;

export const ComposedSiteSchema = strictObject({
  id: Id,
  kind: literal(SCENARIO_KINDS.composedSite),
  attemptPolicy: optional(AttemptPolicySchema),
  outbreakAgeGameHours: PositiveGameHours,
  decalLimit: CityScenarioSchema.entries.decalLimit,
  body: Id,
  compression: Id,
  bounds: GridRect,
  ground: SiteLayoutSchema.entries.ground,
  lootContext: SiteLayoutSchema.entries.lootContext,
  aftermathOdds: SiteLayoutSchema.entries.aftermathOdds,
  settlementKind: Id,
  woodlands: optional(SiteLayoutSchema.entries.woodlands, []),
  cover: SiteLayoutSchema.entries.cover,
  knobs: SiteLayoutSchema.entries.knobs,
  relief: optional(ReliefSchema),
  start: strictObject({
    ask: Id,
    child: optional(Id),
    /**
     * Where the player starts: at the start ask's door facing out of its nearest side; at the same door facing into
     * the building, for a building whose entrance cell stands in front of what the start is about; or on the relief's
     * crest nearest its water, looking at it. `ridge` and `hill` take only that kind of landform for crests.
     */
    stand: optional(picklist(['door', 'inside', 'overlook', 'ridge', 'hill']), 'door'),
  }),
  placement: strictObject({
    apronMetres: NonnegativeFinite,
    attempts: pipe(Count, minValue(1)),
  }),
  asks: array(
    // A variant option must be a plain object schema, so the place ask's checks pipe the variant.
    pipe(
      variant('kind', [PlaceAskSchema, CompoundAskSchema, FillAskSchema, RoadsAskSchema]),
      check(
        (ask) => ask.kind !== 'place' || (ask.template === undefined) !== (ask.pool === undefined),
        'needs exactly one of template or pool',
      ),
      check(
        (ask) =>
          ask.kind !== 'compound' ||
          ask.children.every(({ template, pool }) => (template === undefined) !== (pool === undefined)),
        'each child needs exactly one of template or pool',
      ),
      check(
        (ask) =>
          ask.kind !== 'compound' ||
          ask.children.every(({ template, style }) => style === undefined || template !== undefined),
        "a child's style needs a template",
      ),
      check(
        (ask) => ask.kind !== 'place' || ask.style === undefined || ask.template !== undefined,
        'style needs a template',
      ),
      check(
        (ask) => ask.kind !== 'place' || ask.at === undefined || ask.distance === undefined,
        'needs at or distance, not both',
      ),
      check(
        (ask) => ask.kind !== 'place' || ask.vehicles === undefined || ask.template !== undefined,
        'vehicles need a template',
      ),
    ),
  ),
  /** Authored connection graph: an edge counts only once its gates, transitions and track actually fit. */
  links: optional(array(SiteLinkSchema), []),
  guarantee: record(Id, Count),
  anchors: optional(array(AnchorSchema), []),
  population: strictObject({
    authoredMarkers: vBoolean(),
    /** Groups that wander the land between its buildings, each starting at an anchor. */
    roaming: optional(
      array(
        strictObject({
          id: Id,
          at: Id,
          members: pipe(
            tuple([pipe(Count, minValue(1)), pipe(Count, minValue(1))]),
            check(([fewest, most]) => fewest <= most, 'needs its fewest members no more than its most'),
          ),
        }),
      ),
      [],
    ),
  }),
  eventRules: optional(array(AnchoredEventRuleSchema), []),
  waves: optional(WavesSchema),
  /** Safety ceiling the scenario pack can afford for one release, the sum of its members. */
  hordeCountBudget: optional(pipe(Count, minValue(1))),
});

export const ScenarioSchema = variant('kind', [CityScenarioSchema, ComposedSiteSchema]);
export type ComposedSiteDef = InferOutput<typeof ComposedSiteSchema>;
export type PlaceAskDef = Extract<ComposedSiteDef['asks'][number], { kind: 'place' }>;
export type FillAskDef = Extract<ComposedSiteDef['asks'][number], { kind: 'fill' }>;
export type CompoundAskDef = Extract<ComposedSiteDef['asks'][number], { kind: 'compound' }>;
export type RoadsAskDef = Extract<ComposedSiteDef['asks'][number], { kind: 'roads' }>;
