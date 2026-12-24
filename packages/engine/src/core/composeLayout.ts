import {
  buildingIdentityIssues,
  FOUNDATION_TOLERANCE,
  foundationFits,
  type GroundLot,
  type GroundProfile,
  levelledFloor,
  pavingSurfaceProblem,
  walkableAround,
} from './authoredLayout.ts';
import { buildingFootprint, buildingSource, layoutBuildingSite, parkedLots, placementOf } from './authoredPlacement.ts';
import { groundIndex, lotOf, surfaceFoundation } from './authoredTerrain.mjs';
import { createAuthoredGround } from './authoredTerrainEvaluator.ts';
import { createBaselineCover } from './baselineCover.ts';
import { claimed } from './capabilities.ts';
import { type CompoundTurn, compoundSpan, opensOutOfPlan, turnedPlanRect } from './composeCompound.ts';
import {
  claimCells,
  curveWeight,
  distanceOrderIssue,
  drawBuildings,
  type FillCell,
  type FillRow,
  type FillSite,
  fillCells,
  fillShapeIssues,
  type OccupantSpot,
  occupantArea,
  occupantIssues,
  occupantSpawns,
} from './composeFill.ts';
import {
  type CrestKind,
  composeRelief,
  overlookStand,
  type Relief,
  type ReliefRowRecord,
  reliefIssues,
} from './composeRelief.ts';
import {
  drawThrough,
  joinNetwork,
  RoadGrid,
  type RoadNetwork,
  type RoadPoint,
  type RoadRouter,
  type RouteRefusal,
  roadNetwork,
  roadPieces,
  roadRouter,
  startAt,
} from './composeRoads.ts';
import type { Registry } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import { frontDoorstep, NORMAL } from './lotApproach.ts';
import { parkedVehicleIssues } from './parkedVehicles.ts';
import { drawOnPlacementGrid, placementGridBetween, snapToPlacementGrid } from './placementGrid.ts';
import { pickWeighted, Rng } from './random.ts';
import type {
  ComposedSiteDef,
  CompoundAskDef,
  EventRuleDef,
  FillAskDef,
  PlaceAskDef,
  RoadsAskDef,
} from './schema/scenarios.ts';
import type { KitPort, LayoutVehicle, MapAssemblyDef, MapPoolDef, SiteLayoutDef } from './schema.ts';
import { eligibilityExclusion, frontFacingTurn } from './settlementPools.ts';
import { TEMPLATE_BLOCK_SIZE } from './settlementSpawns.ts';
import type { Rect } from './site.ts';
import { boundingRect, grow, rectContains, rectsOverlap, segmentEntersRect } from './site.ts';
import { layoutGround, layoutPieces } from './siteGround.ts';
import { clearStartEntrance } from './templateSpatial.ts';
import {
  type CompiledTemplate,
  compileAssembly,
  contentPointer,
  footprint,
  type Placement,
  placedPoint,
  placedPort,
  portsMate,
  type Turn as QuarterTurn,
  turned,
  turnToward,
} from './templates.ts';
import { parkedOutline, turnedFacing } from './vehicleProjection.ts';
import { composeWaves, wavesIssues } from './waveDirector.ts';

export interface SiteReservation {
  ask: string;
  kind: 'building' | 'track' | 'anchor' | 'start' | 'water';
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}

/** A fill ask's row: a mix row by its index, or the rest row. */
export type FillRowId = number | 'rest';

/**
 * What placed one building of the layout: a place ask, which may have drawn it from a pool; a compound ask, as one of
 * its children; a fill ask's cell, through one of its rows; or a link, as one of its road's transitions. A value class
 * is the pool a building was drawn from; why: `packages/deadvox/docs/review-map.md`, "Destinations".
 */
export type BuildingOrigin =
  | { role: 'ask'; ask: string; pool?: string }
  | { role: 'compound'; ask: string; child: string; part: CompoundAskDef['children'][number]['part']; pool?: string }
  | { role: 'cell'; ask: string; fillRow: FillRowId; pool: string; cell: [column: number, row: number] }
  | { role: 'transition'; link: string };

/** The last candidate a place ask or a fill cell refused: its footprint, and why when the attempt named a reason. */
interface PlacementRefusal {
  reason?: string;
  rect: Rect;
}

/**
 * What became of one fill cell: an ask placed before it stands on it, a compound's plan and an earlier fill's cells
 * included but no road
 * transition (`held`); its row placed a building (`placed`); the building drawn for it found no room (`crowded`); the
 * rest row claimed it but its pool's `atMost` caps ran out first, which validation rules out for a mix row (`short`);
 * or no row claimed it, which the rest row's `emptyShare` leaves (`open`).
 */
interface FillCellRecord {
  column: number;
  row: number;
  rect: Rect;
  outcome: 'held' | 'placed' | 'crowded' | 'short' | 'open';
  fillRow?: FillRowId;
  template?: string;
  style?: string;
  refusal?: PlacementRefusal;
  occupants?: { wanted: number; placed: number };
}

/** One fill row's counts: the cells it asked for, claimed, drew buildings for, and placed buildings on. */
interface FillRowRecord {
  fillRow: FillRowId;
  pool: string;
  asked: number;
  claimed: number;
  drawn: number;
  placed: number;
}

interface FillRecord {
  ask: string;
  cellMetres: number;
  rows: FillRowRecord[];
  /** Every cell of the grid, once, in `fillCells` order. */
  cells: FillCellRecord[];
}

type Facing = Exclude<KitPort['facing'], 'up' | 'down'>;

/**
 * Where a compound stands: the rectangle its plan spans, the quarter turn the seed drew for it, and its gates. A gate
 * is a road port of a gate child, at the middle of its mouth, facing out of the plan, with the width its clearance
 * opens along the edge, as the child stands turned; in plan order.
 */
interface CompoundRecord {
  ask: string;
  rect: Rect;
  turn: CompoundTurn;
  gates: {
    child: string;
    port: string;
    /** The road profile the port opens onto. */
    type: string;
    at: [x: number, z: number];
    side: Facing;
    widthMetres: number;
  }[];
}

/**
 * One road class of a roads ask as a seed laid it: its through road's exits, and each target it joined to the network
 * with the layout track its road became, or why it could not.
 */
export interface RoadRecord {
  ask: string;
  road: string;
  profile: string;
  maxGrade: number;
  /** A through road's exits on the bounds, in its order; none when the class has no through road or none was laid. */
  exits: [x: number, z: number][];
  joins: {
    /** The kind of join it came from: the through road, a named ask's, or one of a fill's drawn cells. */
    kind: RoadsAskDef['roads'][number]['joins'][number]['kind'];
    target: string;
    outcome: 'joined' | 'unjoined';
    reason?: string;
    /** The layout track the target's road became; absent when it joined on another target's road. */
    track?: number;
  }[];
}

/**
 * Whether the network promises a join's target a road: the through road and a named ask's are part of the site's
 * design, so one left unjoined is a failure; a fill's cell is one of a share some tracks reach, so it is not.
 */
export const promisedJoin = (kind: RoadRecord['joins'][number]['kind']): boolean => kind !== 'fill';

/**
 * How one seed composed its site, as plain data, so a review tool and a seed sweep read the composer's own outcomes
 * rather than re-deriving them. `buildings` runs parallel to the layout's buildings.
 */
export interface SiteComposition {
  buildings: BuildingOrigin[];
  compounds: CompoundRecord[];
  /** The compound asks this seed did not draw: nothing stands for them, which is no failure. */
  absent: string[];
  fills: FillRecord[];
  anchors: { id: string; kind: ComposedSiteDef['anchors'][number]['kind']; at: [number, number, number] }[];
  /** Each relief row's draws, so a review sees which forms and bodies a seed left out. */
  relief: ReliefRowRecord[];
  /** Each road class of every roads ask, in order, so a review sees which targets a seed left unjoined. */
  roads: RoadRecord[];
}

type Issue = [path: string, message: string];
type LayoutBuilding = SiteLayoutDef['buildings'][number];
type Ask = PlaceAskDef;
type AskVehicle = NonNullable<Ask['vehicles']>[number];

/**
 * A refused place or compound ask: its id, the rectangle it owns when it names one, why when an attempt named a reason,
 * and the footprint of its last candidate when it had one. A compound that found no free cell had no candidate.
 */
interface RefusedAsk {
  ask: string;
  within?: Rect;
  reason?: string;
  rect?: Rect;
}

/**
 * A place or compound ask that could not stand, with what the seed composed before it, as plain data, so a review tool
 * can draw how far the site got. The game refuses the whole site all the same; why:
 * `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Refused asks".
 */
export class ComposedSiteRefusal extends Error {
  readonly refused: RefusedAsk;
  /** The site's bounds, the layout's buildings, tracks and paving placed before the refusal, and their record. */
  readonly partial: {
    bounds: SiteLayoutDef['bounds'];
    buildings: LayoutBuilding[];
    tracks: SiteLayoutDef['tracks'];
    paving: NonNullable<SiteLayoutDef['paving']>;
    composition: SiteComposition;
  };

  constructor(message: string, refused: RefusedAsk, partial: ComposedSiteRefusal['partial']) {
    super(message);
    this.name = 'ComposedSiteRefusal';
    this.refused = refused;
    this.partial = partial;
  }
}

/** The asks that each place one building; a fill ask's cells are placed as asks of this kind too. */
const placeAsks = (scenario: ComposedSiteDef): Ask[] => scenario.asks.filter((ask): ask is Ask => ask.kind === 'place');
type PoolRef = MapPoolDef['choices'][number]['ref'];
type AskBuilding = Pick<LayoutBuilding, 'template' | 'style'>;
interface AskSite {
  scenario: ComposedSiteDef;
  ask: Ask;
  path: string;
}

export const guaranteeIssues = (scenario: ComposedSiteDef): Issue[] =>
  Object.entries(scenario.guarantee).flatMap(([material, required]) => {
    const count = placeAsks(scenario).filter((ask) => ask.supplies.includes(material)).length;
    return count < required
      ? [[`.guarantee.${material}`, `needs ${required} sources of "${material}", found ${count}`] as Issue]
      : [];
  });

/** Why one building an ask may place cannot stand at this site, at the paths a template ask reports them. */
const askBuildingIssues = (registry: Registry, { scenario, ask, path }: AskSite, ref: PoolRef): Issue[] => {
  const identity = buildingIdentityIssues(registry, { template: ref.id, style: ref.style }, path);
  const source = buildingSource(registry, { template: ref.id });
  if (!source || identity.length > 0) {
    return identity;
  }
  const { definition } = source;
  const issues: Issue[] = [];
  // An ask reserves its own footprint, so only the settlement kind can exclude it; the fit and the turn agree so the
  // size test stays vacuous whatever edge the building declares its front.
  const turn = frontFacingTurn(definition.access?.front);
  const [along, depth] = footprint({ template: definition, turn });
  const fit = { along, depth, turn };
  const excluded =
    definition.eligibility && eligibilityExclusion(registry, ref, ask.settlementKind ?? scenario.settlementKind, fit);
  if (excluded) {
    issues.push([`${path}.template`, `ask "${ask.id}" ${ref.kind} "${ref.id}": ${excluded}`]);
  }
  if (ask.id === scenario.start.ask && !definition.access) {
    issues.push([`${path}.template`, `start ask "${ask.id}" needs a building entrance`]);
  }
  return issues;
};

/** An ask's vehicle where its building stands: the building's turn carries its spot and its facing, on the lot's floor. */
const parkedBeside = (
  registry: Registry,
  building: LayoutBuilding,
  { at, facing, ...vehicle }: AskVehicle,
): LayoutVehicle => {
  const s = TEMPLATE_BLOCK_SIZE;
  const turn = (building.rotation / 90) as QuarterTurn;
  const [u, v] = turned(buildingSource(registry, building)!.definition.size, turn, at[0] - 0.5, at[1] - 0.5);
  const [x, floor, z] = building.position;
  return {
    ...vehicle,
    position: [x + (u + 0.5) * s, floor + s, z + (v + 0.5) * s],
    facing: turnedFacing(facing, turn),
  };
};

/** Whether an ask's vehicle stands on its own building, judged unturned, since a turn carries both alike. */
const standsOnBuilding = (registry: Registry, template: string, vehicle: AskVehicle): boolean => {
  const unturned: LayoutBuilding = { template, position: [0, 0, 0], rotation: 0 };
  return rectsOverlap(
    parkedOutline(registry, parkedBeside(registry, unturned, vehicle)),
    buildingFootprint(registry, unturned),
  );
};

/** Parked vehicles across every ask: content they name, and placement keys unique across the site. */
const askVehiclesIssues = (registry: Registry, scenario: ComposedSiteDef): Issue[] => {
  const parked = scenario.asks.flatMap((ask, a) =>
    ask.kind === 'place'
      ? (ask.vehicles ?? []).map((vehicle, v) => ({ ask, vehicle, path: `.asks[${a}].vehicles[${v}]` }))
      : [],
  );
  const issues = parkedVehicleIssues(
    registry,
    parked.map(({ vehicle }) => vehicle),
  ).map(([index, path, message]): Issue => [`${parked[index]!.path}${path}`, message]);
  for (const { ask, vehicle, path } of parked) {
    const { template } = ask;
    const known =
      issues.some(([issuePath]) => issuePath.startsWith(`${path}.`)) ||
      template === undefined ||
      !buildingSource(registry, { template });
    if (!known && standsOnBuilding(registry, template, vehicle)) {
      issues.push([`${path}.at`, 'stands on its building']);
    }
  }
  return issues;
};

/** A template ask answers for its template; a pool ask for every row it can draw, since any of them may stand there. */
const placeAskIssues = (registry: Registry, site: AskSite): Issue[] => {
  const { ask, path } = site;
  if (ask.template !== undefined) {
    const kind = buildingSource(registry, { template: ask.template })?.kind ?? 'template';
    return askBuildingIssues(registry, site, { kind, id: ask.template, style: ask.style });
  }
  const pool = registry.mapPools.get(ask.pool!);
  if (!pool) {
    return [[`${path}.pool`, `no map pool "${ask.pool}"`]];
  }
  return pool.choices.flatMap(({ ref, weight, atLeast, atMost }): Issue[] => {
    if (weight <= 0) {
      return [];
    }
    const row = `pool "${pool.id}" row "${ref.id}"`;
    const counted: Issue[] =
      atLeast === undefined && atMost === undefined
        ? []
        : [[`${path}.pool`, `${row}: an ask places one building, so atLeast and atMost mean nothing`]];
    return [
      ...counted,
      ...askBuildingIssues(registry, site, ref).map(([, message]): Issue => [`${path}.pool`, `${row}: ${message}`]),
    ];
  });
};

/** Every draw an ask can place, with the row that names it, so a link endpoint checks each one it can draw. */
const askDraws = (registry: Registry, ask: Ask) => {
  if (ask.template !== undefined) {
    return [{ source: buildingSource(registry, { template: ask.template }), row: ask.template, style: ask.style }];
  }
  return (registry.mapPools.get(ask.pool!)?.choices ?? [])
    .filter(({ weight }) => weight > 0)
    .map(({ ref }) => ({ source: buildingSource(registry, { template: ref.id }), row: ref.id, style: ref.style }));
};

/** A compound's child as the place ask it answers like, so a child is admitted as any placed building is. */
const childAsk = (ask: CompoundAskDef, child: CompoundAskDef['children'][number]): Ask => ({
  kind: 'place',
  id: `${ask.id}.${child.id}`,
  ...(child.template === undefined ? { pool: child.pool! } : { template: child.template }),
  ...(child.style === undefined ? {} : { style: child.style }),
  supplies: [],
});

/** Why nothing that needs a compound to stand in every run may name one that a seed can leave out. */
const absentCompoundIssue = (ask: string): string => `compound "${ask}" has a chance, so a run may lack it`;

interface CompoundTarget {
  ask: string;
  child: string;
  furniture?: string;
}

const childDrawIssue = (
  registry: Registry,
  scenario: ComposedSiteDef,
  draw: ReturnType<typeof askDraws>[number],
  furniture: string | undefined,
): string | undefined => {
  const { row, style } = draw;
  const alternatives: CompiledTemplate['pieces'][number][] = [];
  const count = (pieces: CompiledTemplate['pieces']) => pieces.filter((piece) => piece.furniture === furniture).length;
  let varies = false;
  const { template } = placementOf(
    registry,
    { template: row, style, rotation: 0, position: [0, 0, 0] },
    scenario.lootContext,
    {
      ...layoutBuildingSite(0, scenario, 0),
      onVariants: (_, variants) => {
        // Independent slots add their counts. Agreement at each nested choice makes the root count seed-independent.
        if (furniture === undefined) {
          alternatives.push(...variants.flat());
        } else {
          varies ||= new Set(variants.map(count)).size > 1;
        }
      },
    },
  );
  if (furniture !== undefined) {
    return varies || count(template.pieces) !== 1
      ? `"${row}" must place exactly one "${furniture}" in every draw`
      : undefined;
  }
  return clearStartEntrance(registry, { ...template, pieces: [...template.pieces, ...alternatives] })
    ? undefined
    : `"${row}" needs a supported entrance clear with doors closed in every draw`;
};

export const compoundTargetIssues = (
  registry: Registry,
  scenario: ComposedSiteDef,
  target: CompoundTarget,
  path: string,
): Issue[] => {
  const ask = scenario.asks.find((candidate) => candidate.id === target.ask);
  if (ask?.kind !== 'compound') {
    return [[`${path}.ask`, `no compound ask "${target.ask}"`]];
  }
  if (ask.chance !== undefined) {
    return [[`${path}.ask`, absentCompoundIssue(ask.id)]];
  }
  const child = ask.children.find((candidate) => candidate.id === target.child);
  if (!child) {
    return [[`${path}.child`, `no child "${target.child}" in "${ask.id}"`]];
  }
  const draws = askDraws(registry, childAsk(ask, child));
  if (draws.length === 0) {
    return [[`${path}.child`, `no drawable building for "${child.id}"`]];
  }
  const field = target.furniture === undefined ? 'child' : 'furniture';
  return draws.flatMap((draw): Issue[] => {
    try {
      const issue = childDrawIssue(registry, scenario, draw, target.furniture);
      return issue ? [[`${path}.${field}`, issue]] : [];
    } catch (error) {
      return [[`${path}.child`, error instanceof Error ? error.message : String(error)]];
    }
  });
};

/** Its footprint on the unturned plan, at the child's spot and in its own turn. */
const planFootprint = (registry: Registry, child: CompoundAskDef['children'][number], template: string): Rect =>
  buildingFootprint(registry, { template, position: [child.at[0], 0, child.at[1]], rotation: child.rotation });

/**
 * The road ports a building opens along the ground, which a gate child offers the compound as its ways in: walked,
 * horizontal ports whose type is a road profile, so a road can dock there.
 */
const roadPorts = (registry: Pick<Registry, 'roadProfiles'>, template: Pick<CompiledTemplate, 'ports'>): KitPort[] =>
  (template.ports ?? []).filter(
    (port) => port.traversal === 'walk' && horizontalPort(port) && registry.roadProfiles.has(port.type),
  );

/**
 * Why a gate child is no way in: it must place an assembly whose every road port, at the child's spot on the unturned
 * plan, opens out through the plan's edge, and it must have one.
 */
const gateChildIssues = (
  { registry, compile }: Pick<LinkContext, 'registry' | 'compile'>,
  ask: CompoundAskDef,
  child: CompoundAskDef['children'][number],
  path: string,
): Issue[] => {
  const assembly = child.template === undefined ? undefined : registry.mapAssemblies.get(child.template);
  if (!assembly) {
    return [[`${path}.template`, `gate "${child.id}" must name a map assembly, which carries its road ports`]];
  }
  const compiled = compile(assembly);
  const ports = compiled ? roadPorts(registry, compiled) : [];
  if (!compiled || ports.length === 0) {
    return [[`${path}.template`, `gate "${child.id}" assembly "${assembly.id}" has no road port`]];
  }
  const s = TEMPLATE_BLOCK_SIZE;
  const placement: Placement = {
    template: compiled,
    origin: [child.at[0] / s, 0, child.at[1] / s],
    turn: (child.rotation / 90) as QuarterTurn,
  };
  return ports
    .filter((port) => !opensOutOfPlan(ask.size, placedPort(placement, port)))
    .map(
      (port): Issue => [`${path}.at`, `gate "${child.id}" port "${port.id}" does not open out through the plan's edge`],
    );
};

/**
 * A compound answers for its plan: every child it can draw is admitted at the site and stands on the plan apart from
 * every other child, every gate child's road ports open out through the plan's edge, and the plan with its apron fits
 * one cell in any turn. No seed then fails inside the plan: only the land or a full grid can refuse the compound when
 * it is placed, see `placeCompound`.
 */
const compoundIssues = (
  { registry, compile }: Pick<LinkContext, 'registry' | 'compile'>,
  { scenario, ask, path }: { scenario: ComposedSiteDef; ask: CompoundAskDef; path: string },
): Issue[] => {
  const issues: Issue[] = [];
  const [w, d] = ask.size;
  const longest = Math.max(w, d) + 2 * scenario.placement.apronMetres;
  if (longest > ask.cellMetres) {
    issues.push([`${path}.size`, `${longest} m with its apron does not fit a ${ask.cellMetres} m cell`]);
  }
  if (fillCells(scenario.bounds, ask.cellMetres).length === 0) {
    issues.push([`${path}.cellMetres`, `the bounds hold no whole cell of ${ask.cellMetres} m`]);
  }
  issues.push(...occupantIssues(registry, ask, path));
  const plan: Rect = { x0: 0, z0: 0, x1: w, z1: d };
  if (ask.paving) {
    const { surface, rects } = ask.paving;
    const problem = pavingSurfaceProblem(registry, surface);
    if (problem) {
      issues.push([`${path}.paving.surface`, problem]);
    }
    rects.forEach((rect, i) => {
      if (!rectContains(plan, rect)) {
        issues.push([`${path}.paving.rects[${i}]`, `overhangs the plan of ${w} by ${d} m`]);
      }
    });
  }
  const placed: { child: string; rect: Rect }[] = [];
  const childIds = new Set<string>();
  ask.children.forEach((child, index) => {
    const childPath = `${path}.children[${index}]`;
    if (childIds.has(child.id)) {
      issues.push([`${childPath}.id`, `duplicate child "${child.id}"`]);
    }
    childIds.add(child.id);
    const own = placeAskIssues(registry, { scenario, ask: childAsk(ask, child), path: childPath });
    issues.push(...own);
    if (own.length > 0) {
      return;
    }
    for (const { row } of askDraws(registry, childAsk(ask, child))) {
      const rect = planFootprint(registry, child, row);
      if (!(rect.x0 >= plan.x0 && rect.z0 >= plan.z0 && rect.x1 <= plan.x1 && rect.z1 <= plan.z1)) {
        issues.push([`${childPath}.at`, `child "${child.id}" "${row}" overhangs the plan of ${w} by ${d} m`]);
      }
      const crossed = placed.find((other) => other.child !== child.id && rectsOverlap(other.rect, rect));
      if (crossed) {
        issues.push([`${childPath}.at`, `child "${child.id}" "${row}" crosses child "${crossed.child}"`]);
      }
      placed.push({ child: child.id, rect });
    }
    if (child.part === 'gate') {
      issues.push(...gateChildIssues({ registry, compile }, ask, child, childPath));
    }
  });
  return issues;
};

interface LinkContext {
  readonly registry: Registry;
  readonly scenario: ComposedSiteDef;
  readonly compile: (assembly: MapAssemblyDef) => CompiledTemplate | undefined;
}

/** One compiled answer per assembly id, shared by every static link check of a scenario. */
const linkCompiler = (registry: Registry): LinkContext['compile'] => {
  const cache = new Map<string, CompiledTemplate | undefined>();
  return (assembly) => {
    if (!cache.has(assembly.id)) {
      let compiled: CompiledTemplate | undefined;
      try {
        compiled = compileAssembly(registry, assembly, {
          seed: 0,
          siteId: `validation:${assembly.id}`,
          pieceCache: new Map(),
        });
      } catch {
        compiled = undefined;
      }
      cache.set(assembly.id, compiled);
    }
    return cache.get(assembly.id);
  };
};

/** Whether the port faces along the ground, so a road can dock with it. */
const horizontalPort = (port: KitPort): boolean => port.facing !== 'up' && port.facing !== 'down';

interface LinkGateContract {
  readonly type: string;
  readonly aperture: readonly [number, number];
}

/** The static contract a link endpoint needs from every draw its ask can place at that gate: each draw must be an
 * assembly carrying that road gate, so no runtime draw can surprise the link with a missing gate. */
const linkEndpointIssues = (
  { registry, scenario, compile }: LinkContext,
  link: ComposedSiteDef['links'][number],
  end: 'from' | 'to',
  path: string,
): { issues: Issue[]; gates: LinkGateContract[] } => {
  const endpoint = link[end];
  const ask = placeAsks(scenario).find((candidate) => candidate.id === endpoint.ask);
  if (!ask) {
    return { issues: [[`${path}.${end}.ask`, `link "${link.id}" names no ask "${endpoint.ask}"`]], gates: [] };
  }
  const issues: Issue[] = [];
  const gates: LinkGateContract[] = [];
  for (const { source, row } of askDraws(registry, ask)) {
    if (source?.kind !== 'assembly') {
      issues.push([
        `${path}.${end}.ask`,
        `link "${link.id}" endpoint "${endpoint.ask}" must place an assembly carrying gate "${endpoint.port}", not "${row}"`,
      ]);
      continue;
    }
    const compiled = compile(source.definition);
    const port = compiled?.ports?.find((candidate) => candidate.id === endpoint.port);
    if (!(compiled && port)) {
      issues.push([
        `${path}.${end}.port`,
        `link "${link.id}" endpoint "${endpoint.ask}.${endpoint.port}" has no gate on assembly "${row}"`,
      ]);
      continue;
    }
    if (port.traversal !== 'walk' || !horizontalPort(port)) {
      issues.push([
        `${path}.${end}.port`,
        `link "${link.id}" endpoint "${endpoint.ask}.${endpoint.port}" on assembly "${row}" must be a ground-level walk gate`,
      ]);
      continue;
    }
    if (!registry.roadProfiles.has(port.type)) {
      issues.push([
        `${path}.${end}.port`,
        `link "${link.id}" endpoint "${endpoint.ask}.${endpoint.port}" on assembly "${row}" names no road profile "${port.type}"`,
      ]);
      continue;
    }
    gates.push({ type: port.type, aperture: port.aperture });
  }
  return { issues, gates };
};

/** Whether a point sits on a port's mouth, point for point. */
const onPortMouth = (point: Vec3, port: KitPort): boolean => port.at.every((value, axis) => value === point[axis]);

/** The transition piece's own static contract: it compiles, its two named ports share one walk road profile and
 * aperture with both gates, and its route runs between those two ports' mouths, in either authored order. */
const transitionIssues = (
  { registry, compile }: Pick<LinkContext, 'registry' | 'compile'>,
  link: ComposedSiteDef['links'][number],
  path: string,
  gates: readonly LinkGateContract[],
): Issue[] => {
  const transition = registry.mapAssemblies.get(link.transition.assembly);
  if (!transition) {
    return [[`${path}.transition.assembly`, `no map assembly "${link.transition.assembly}"`]];
  }
  const compiled = compile(transition);
  const portOf = (role: 'gate' | 'outward') =>
    compiled?.ports?.find((candidate) => candidate.id === link.transition[role]);
  const [gate, outward] = [portOf('gate'), portOf('outward')];
  if (!(compiled && gate && outward)) {
    return [
      [
        `${path}.transition`,
        `transition "${link.transition.assembly}" does not compile with gates "${link.transition.gate}" and "${link.transition.outward}"`,
      ],
    ];
  }
  const issues: Issue[] = [];
  const surfaceOf = (type: string): string | undefined => registry.roadProfiles.get(type)?.surface;
  const surfaces = new Set(
    [...gates.map((contract) => contract.type), gate.type, outward.type]
      .map(surfaceOf)
      .filter((surface) => surface !== undefined),
  );
  if (surfaces.size > 1) {
    issues.push([
      `${path}.transition`,
      `link "${link.id}" joins road profiles of different surfaces through transition "${link.transition.assembly}", which does not change surface`,
    ]);
  } else if (
    [gate, outward].some((port) => port.traversal !== 'walk' || !horizontalPort(port)) ||
    gate.type !== outward.type ||
    gate.aperture.some((value, axis) => value !== outward.aperture[axis]) ||
    gates.some(
      (contract) =>
        contract.type !== gate.type || contract.aperture.some((value, axis) => value !== gate.aperture[axis]),
    )
  ) {
    issues.push([
      `${path}.transition`,
      `link "${link.id}" gates and transition "${link.transition.assembly}" must share one walk road profile and aperture`,
    ]);
  }
  const { route } = compiled;
  const runsBetween = (a: KitPort, b: KitPort): boolean =>
    route !== undefined &&
    ((onPortMouth(route[0]!, a) && onPortMouth(route.at(-1)!, b)) ||
      (onPortMouth(route[0]!, b) && onPortMouth(route.at(-1)!, a)));
  if (!runsBetween(gate, outward)) {
    issues.push([
      `${path}.transition`,
      `transition "${link.transition.assembly}" needs a route between ports "${link.transition.gate}" and "${link.transition.outward}"`,
    ]);
  }
  return issues;
};

const linkIssues = ({ registry, scenario, compile }: LinkContext): Issue[] => {
  const issues: Issue[] = [];
  const askIndex = new Map(placeAsks(scenario).map((ask, index) => [ask.id, index]));
  const linkIds = new Set<string>();
  scenario.links.forEach((link, index) => {
    const path = `.links[${index}]`;
    if (linkIds.has(link.id)) {
      issues.push([`${path}.id`, `duplicate link "${link.id}"`]);
    }
    linkIds.add(link.id);
    const from = askIndex.get(link.from.ask);
    const to = askIndex.get(link.to.ask);
    if (from !== undefined && to !== undefined && from >= to) {
      issues.push([`${path}.from.ask`, `link "${link.id}" must leave an ask placed before "${link.to.ask}"`]);
    }
    const ends = (['from', 'to'] as const).map((end) =>
      linkEndpointIssues({ registry, scenario, compile }, link, end, path),
    );
    issues.push(...ends.flatMap(({ issues: endIssues }) => endIssues));
    issues.push(
      ...transitionIssues(
        { registry, compile },
        link,
        path,
        ends.flatMap(({ gates }) => gates),
      ),
    );
  });
  return issues;
};

/**
 * A fill ask answers for its shape and for every building any of its rows can draw: each must be admitted at the site
 * and stand whole inside a cell with its apron in either turn, so a cell left empty is crowding, not a content error.
 */
const fillIssues = (registry: Registry, site: FillSite, earlier: ReadonlySet<string>): Issue[] => {
  const { scenario, ask, path } = site;
  const issues = fillShapeIssues(registry, site, earlier);
  const rows = [
    ...ask.mix.map(({ pool }, index) => [pool, `${path}.mix[${index}]`] as const),
    [ask.rest.pool, `${path}.rest`] as const,
  ];
  for (const [poolId, rowPath] of rows) {
    const pool = registry.mapPools.get(poolId);
    for (const { ref, weight, atLeast } of pool?.choices ?? []) {
      if (weight <= 0 && atLeast === undefined) {
        continue;
      }
      const row = `pool "${poolId}" row "${ref.id}"`;
      const cell: Ask = { kind: 'place', id: ask.id, template: ref.id, style: ref.style, supplies: [] };
      const building = askBuildingIssues(registry, { scenario, ask: cell, path: rowPath }, ref);
      issues.push(...building.map(([, message]): Issue => [`${rowPath}.pool`, `${row}: ${message}`]));
      const source = buildingSource(registry, { template: ref.id });
      if (!source || building.length > 0) {
        continue;
      }
      const [along, , depth] = source.definition.size;
      const longest = Math.max(along, depth) * TEMPLATE_BLOCK_SIZE + 2 * scenario.placement.apronMetres;
      if (longest > ask.cellMetres) {
        issues.push([`${rowPath}.pool`, `${row}: ${longest} m with its apron does not fit a ${ask.cellMetres} m cell`]);
      }
    }
  }
  return issues;
};

/** A compound takes one cell of the fill's grid, so a compound and a fill on different grids would split a cell. */
const cellGridIssues = (scenario: ComposedSiteDef): Issue[] => {
  const fills = scenario.asks.filter((ask): ask is FillAskDef => ask.kind === 'fill');
  return scenario.asks.flatMap((ask, index): Issue[] =>
    ask.kind === 'compound'
      ? fills
          .filter((fill) => fill.cellMetres !== ask.cellMetres)
          .map(
            (fill): Issue => [
              `.asks[${index}].cellMetres`,
              `compound "${ask.id}" takes a ${ask.cellMetres} m cell, but fill "${fill.id}" lays ${fill.cellMetres} m cells`,
            ],
          )
      : [],
  );
};

/** The road classes, across every roads ask, that lay a through road, so an exit anchor can name one. */
const throughRoads = (scenario: ComposedSiteDef): Set<string> =>
  new Set(
    scenario.asks.flatMap((ask) =>
      ask.kind === 'roads'
        ? ask.roads.filter(({ joins }) => joins.some(({ kind }) => kind === 'through')).map(({ id }) => id)
        : [],
    ),
  );

/** Why one join of a road class names nothing it can reach, among the asks before its roads ask; none when it can. */
const roadJoinIssue = (
  { registry, compile }: Pick<LinkContext, 'registry' | 'compile'>,
  {
    earlier,
    ask,
    row,
  }: { earlier: ReadonlyMap<string, ComposedSiteDef['asks'][number]>; ask: string; row: RoadsAskDef['roads'][number] },
  join: Exclude<RoadsAskDef['roads'][number]['joins'][number], { kind: 'through' }>,
): string[] => {
  const target = earlier.get(join.ask);
  if (join.kind === 'fill') {
    return target?.kind === 'fill' ? [] : [`no fill ask "${join.ask}" before roads ask "${ask}"`];
  }
  if (target?.kind === 'compound') {
    const types = target.children
      .filter(({ part }) => part === 'gate')
      .flatMap((child) => {
        const assembly = child.template === undefined ? undefined : registry.mapAssemblies.get(child.template);
        const compiled = assembly && compile(assembly);
        return compiled ? roadPorts(registry, compiled).map(({ type }) => type) : [];
      });
    return types.includes(row.profile) ? [] : [`compound "${join.ask}" has no gate onto road profile "${row.profile}"`];
  }
  if (target?.kind !== 'place') {
    return [`no place or compound ask "${join.ask}" before roads ask "${ask}"`];
  }
  return askDraws(registry, target).flatMap(({ source, row: drawn }) =>
    source?.definition.access ? [] : [`ask "${join.ask}" building "${drawn}" has no front for a road to reach`],
  );
};

/**
 * A roads ask answers for every class: its profile exists, its row id is unique across the site's roads asks, it
 * lays at most one through road, so an exit anchor names one pair of exits, and each join names what it can reach: a
 * place ask before it whose building has a front, a compound before it with a gate onto the class's profile, or a
 * fill before it.
 */
/**
 * Whether a surface eases its one-block rises into slopes. A routed road climbs the land's rises along its length, so
 * a surface that keeps them square would leave a car a stair of hard risers; see
 * `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Road networks".
 */
const easesAlong = (registry: Registry, surface: string): boolean => {
  const id = registry.blockIds.get(surface);
  return id !== undefined && (registry.blocks[id]?.rampLength ?? 0) > 0;
};

const roadsIssues = (
  context: Pick<LinkContext, 'registry' | 'compile'>,
  { scenario, index, path }: { scenario: ComposedSiteDef; index: number; path: string },
): Issue[] => {
  const ask = scenario.asks[index] as RoadsAskDef;
  const issues: Issue[] = [];
  const earlier = new Map(scenario.asks.slice(0, index).map((other) => [other.id, other]));
  const rowIds = scenario.asks
    .slice(0, index)
    .flatMap((other) => (other.kind === 'roads' ? other.roads.map(({ id }) => id) : []));
  ask.roads.forEach((row, rowIndex) => {
    const rowPath = `${path}.roads[${rowIndex}]`;
    if (rowIds.includes(row.id)) {
      issues.push([`${rowPath}.id`, `duplicate road class "${row.id}"`]);
    }
    rowIds.push(row.id);
    const profile = context.registry.roadProfiles.get(row.profile);
    if (!profile) {
      issues.push([`${rowPath}.profile`, `no road profile "${row.profile}"`]);
    } else if (!easesAlong(context.registry, profile.surface)) {
      issues.push([
        `${rowPath}.profile`,
        `road profile "${row.profile}" surface "${profile.surface}" sets no ramp length`,
      ]);
    }
    if (row.joins.filter(({ kind }) => kind === 'through').length > 1) {
      issues.push([`${rowPath}.joins`, `road class "${row.id}" lays at most one through road`]);
    }
    row.joins.forEach((join, joinIndex) => {
      if (join.kind !== 'through') {
        for (const message of roadJoinIssue(context, { earlier, ask: ask.id, row }, join)) {
          issues.push([`${rowPath}.joins[${joinIndex}].ask`, message]);
        }
      }
    });
  });
  return issues;
};

/**
 * One ask's own issues in authored order: a fill must follow every place and compound ask, and a distance curve
 * measures from a place ask before it, among `placed`.
 */
const askInOrderIssues = (
  { registry, compile }: Pick<LinkContext, 'registry' | 'compile'>,
  { scenario, index }: { scenario: ComposedSiteDef; index: number },
  placed: ReadonlySet<string>,
): Issue[] => {
  const ask = scenario.asks[index]!;
  const path = `.asks[${index}]`;
  if (ask.kind === 'roads') {
    return roadsIssues({ registry, compile }, { scenario, index, path });
  }
  if (ask.kind === 'fill') {
    const late = scenario.asks.slice(index + 1).some((later) => later.kind === 'place' || later.kind === 'compound');
    const order: Issue[] = [
      [path, `fill ask "${ask.id}" must follow every place and compound ask, which have first claim on the ground`],
    ];
    return [...fillIssues(registry, { scenario, ask, path }, placed), ...(late ? order : [])];
  }
  const distance: Issue[] =
    ask.distance && !placed.has(ask.distance.from) ? [distanceOrderIssue(path, ask.distance.from, ask.id)] : [];
  const own =
    ask.kind === 'compound'
      ? compoundIssues({ registry, compile }, { scenario, ask, path })
      : placeAskIssues(registry, { scenario, ask, path });
  return [...distance, ...own];
};

/** Every ask's issues, duplicate ids, and whether the start names a place ask or a compound with a way in. */
const askListIssues = (context: Pick<LinkContext, 'registry' | 'compile'>, scenario: ComposedSiteDef): Issue[] => {
  const issues: Issue[] = [];
  const ids = new Set<string>();
  const placed = new Set<string>();
  scenario.asks.forEach((ask, index) => {
    if (ids.has(ask.id)) {
      issues.push([`.asks[${index}].id`, `duplicate ask "${ask.id}"`]);
    }
    issues.push(...askInOrderIssues(context, { scenario, index }, placed));
    ids.add(ask.id);
    if (ask.kind === 'place') {
      placed.add(ask.id);
    }
  });
  const start = scenario.asks.find(({ id }) => id === scenario.start.ask);
  const gated = start?.kind === 'compound' && start.children.some(({ part }) => part === 'gate');
  const { ask: startAsk, child } = scenario.start;
  if (!(start?.kind === 'place' || gated)) {
    issues.push(['.start.ask', `no start ask "${startAsk}": a place ask, or a compound ask with a gate`]);
  } else if (start.kind === 'compound' && start.chance !== undefined) {
    issues.push(['.start.ask', absentCompoundIssue(startAsk)]);
  } else if (child !== undefined) {
    issues.push(...compoundTargetIssues(context.registry, scenario, { ask: startAsk, child }, '.start'));
  }
  if (scenario.start.stand === 'inside' && start?.kind !== 'place') {
    issues.push(['.start.stand', 'standing inside needs a place start ask, whose door the player stands at']);
  }
  return issues;
};

/** Whether the start stands on a relief crest rather than at a door. */
const startsOnCrest = ({ start }: ComposedSiteDef): boolean => start.stand !== 'door' && start.stand !== 'inside';

/** The one kind of crest a start names, none when it takes any. */
const crestKindOf = ({ start }: ComposedSiteDef): CrestKind | undefined =>
  start.stand === 'ridge' || start.stand === 'hill' ? start.stand : undefined;

export const composedSiteIssues = (registry: Registry, scenario: ComposedSiteDef): Issue[] => {
  const issues = guaranteeIssues(scenario);
  const compile = linkCompiler(registry);
  issues.push(...askListIssues({ registry, compile }, scenario));
  issues.push(...cellGridIssues(scenario));
  if (scenario.relief) {
    issues.push(...reliefIssues(scenario.relief, scenario.bounds, TEMPLATE_BLOCK_SIZE));
    // A cell anchor names its height, which ground drawn per seed cannot be held to.
    scenario.anchors.forEach((anchor, index) => {
      if (anchor.kind === 'cell') {
        issues.push([`.anchors[${index}].kind`, 'a cell anchor cannot stand on a relief; use an edge or open anchor']);
      }
    });
  }
  const named = crestKindOf(scenario);
  const crestKinds: string[] = named ? [named] : ['ridge', 'hill'];
  if (startsOnCrest(scenario) && scenario.start.child !== undefined) {
    issues.push(['.start.stand', 'a child entrance cannot be an overlook']);
  } else if (
    startsOnCrest(scenario) &&
    !(
      scenario.relief?.forms.some((row) => crestKinds.includes(row.kind) && row.count[1] > 0) &&
      scenario.relief.water.some((row) => row.count[1] > 0)
    )
  ) {
    issues.push(['.start.stand', `an overlook needs a relief that can draw a ${crestKinds.join(' or a ')}, and water`]);
  }
  issues.push(...askVehiclesIssues(registry, scenario));
  const anchors = new Set<string>();
  scenario.anchors.forEach((anchor, index) => {
    if (anchors.has(anchor.id)) {
      issues.push([`.anchors[${index}].id`, `duplicate anchor "${anchor.id}"`]);
    }
    anchors.add(anchor.id);
    if (anchor.kind === 'exit' && !throughRoads(scenario).has(anchor.road)) {
      issues.push([`.anchors[${index}].road`, `no road class "${anchor.road}" with a through road`]);
    }
  });
  scenario.eventRules.forEach((rule, index) => {
    rule.effects.forEach((effect, effectIndex) => {
      for (const id of typeof effect.at === 'string' ? [effect.at] : effect.at) {
        if (!anchors.has(id)) {
          issues.push([`.eventRules[${index}].effects[${effectIndex}].at`, `no anchor "${id}"`]);
        }
      }
    });
  });
  issues.push(...wavesIssues(registry, scenario, anchors));
  const roaming = new Set<string>();
  scenario.population.roaming.forEach((group, index) => {
    if (roaming.has(group.id)) {
      issues.push([`.population.roaming[${index}].id`, `duplicate roaming group "${group.id}"`]);
    }
    roaming.add(group.id);
    if (!anchors.has(group.at)) {
      issues.push([`.population.roaming[${index}].at`, `no anchor "${group.at}"`]);
    }
  });
  if (roaming.size > 0 && !claimed(registry.actors, 'settlementHorde')) {
    issues.push(['.population.roaming', 'missing required capability "settlementHorde"']);
  }
  issues.push(...linkIssues({ registry, scenario, compile }));
  return issues;
};

const overlaps = (a: SiteReservation, b: SiteReservation): boolean =>
  a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1;

// Integrating r * weight(r) makes the curve a density per area, not per radius.
const ringIntegral = ({ a, wa, b, wb }: { a: number; wa: number; b: number; wb: number }, radius: number): number => {
  const slope = (wb - wa) / (b - a);
  const t = radius - a;
  return a * wa * t + ((wa + a * slope) * t * t) / 2 + (slope * t * t * t) / 3;
};

const weightedRadius = (rng: Rng, curve: [number, number][]): number => {
  const segments = curve.slice(1).map(([b, wb], i) => {
    const [a, wa] = curve[i]!;
    return { a, wa, b, wb, mass: ringIntegral({ a, wa, b, wb }, b) };
  });
  let target = rng.next() * segments.reduce((sum, segment) => sum + segment.mass, 0);
  for (const segment of segments) {
    if (target > segment.mass) {
      target -= segment.mass;
      continue;
    }
    let low = segment.a;
    let high = segment.b;
    while (true) {
      const mid = low + (high - low) / 2;
      if (mid === low || mid === high) {
        return mid;
      }
      if (ringIntegral(segment, mid) < target) {
        low = mid;
      } else {
        high = mid;
      }
    }
  }
  return curve.at(-1)![0];
};

/** An anchor's column, in blocks: which half-metre cell it stands on, before its height is known. */
type AnchorColumn = readonly [x: number, z: number];

const anchorReservation = (anchor: ComposedSiteDef['anchors'][number], [cx, cz]: AnchorColumn): SiteReservation => ({
  ask: anchor.id,
  kind: 'anchor',
  x0: cx * 0.5 - anchor.spawnMarginMetres,
  x1: (cx + 1) * 0.5 + anchor.spawnMarginMetres,
  z0: cz * 0.5 - anchor.spawnMarginMetres,
  z1: (cz + 1) * 0.5 + anchor.spawnMarginMetres,
});

export const anchorCleared = (
  anchor: ComposedSiteDef['anchors'][number],
  column: AnchorColumn,
  layout: SiteLayoutDef,
  {
    reservations,
    densityAt,
  }: {
    reservations: readonly SiteReservation[];
    densityAt: (x: number, z: number) => number;
  },
): boolean => {
  const x = column[0] * 0.5;
  const z = column[1] * 0.5;
  const reserved = anchorReservation(anchor, column);
  return (
    x >= layout.bounds.x0 &&
    x < layout.bounds.x1 &&
    z >= layout.bounds.z0 &&
    z < layout.bounds.z1 &&
    Math.hypot(x - layout.player.position[0], z - layout.player.position[2]) >= anchor.minDistance &&
    !reservations.some(
      (other) =>
        (other.kind === 'anchor' ||
          other.kind === 'water' ||
          (anchor.clearOf.includes('building') && (other.kind === 'building' || other.kind === 'start'))) &&
        overlaps(reserved, other),
    ) &&
    !(anchor.clearOf.includes('woodland') && densityAt(x, z) >= anchor.woodlandDensityFloor)
  );
};

const edgeCell = (
  rng: Rng,
  bounds: SiteLayoutDef['bounds'],
  side?: Extract<ComposedSiteDef['anchors'][number], { kind: 'edge' }>['side'],
): [number, number] => {
  if (side !== undefined) {
    const horizontal = side === 'n' || side === 's';
    const fixedX = side === 'w' ? bounds.x0 : bounds.x1 - 0.5;
    const fixedZ = side === 'n' ? bounds.z0 : bounds.z1 - 0.5;
    const x = horizontal ? rng.range(bounds.x0, bounds.x1) : fixedX;
    const z = horizontal ? fixedZ : rng.range(bounds.z0, bounds.z1);
    return [Math.floor(x * 2), Math.floor(z * 2)];
  }
  const width = bounds.x1 - bounds.x0;
  const depth = bounds.z1 - bounds.z0;
  const along = rng.next() * 2 * (width + depth);
  let point: [number, number];
  if (along < width) {
    point = [bounds.x0 + along, bounds.z0];
  } else if (along < width + depth) {
    point = [bounds.x1 - 0.5, bounds.z0 + along - width];
  } else if (along < 2 * width + depth) {
    point = [bounds.x1 - (along - width - depth), bounds.z1 - 0.5];
  } else {
    point = [bounds.x0, bounds.z1 - (along - 2 * width - depth)];
  }
  return [Math.floor(point[0] * 2), Math.floor(point[1] * 2)];
};

/**
 * The column a metre-step further along a through road from one of its exits, for each attempt an exit anchor makes:
 * the road's own end on the bounds' last row of cells first, as an edge anchor stands, then inward along the road, so
 * a wave arriving by the road still meets it when the exit itself has no room. None when the class laid no through
 * road, which validation and the roads ask's refusal rule out.
 */
const exitCell = (
  { bounds, tracks }: Pick<SiteLayoutDef, 'bounds' | 'tracks'>,
  road: RoadRecord | undefined,
  { end, attempt }: { end: 0 | 1; attempt: number },
): AnchorColumn | undefined => {
  const track = road?.joins.find(({ target, track: laid }) => target === 'through' && laid !== undefined)?.track;
  if (track === undefined) {
    return undefined;
  }
  const points = end === 0 ? tracks[track]!.points : [...tracks[track]!.points].reverse();
  let left = attempt * EXIT_STEP_METRES;
  let [x, z] = points[0]!;
  for (let i = 1; i < points.length && left > 0; i++) {
    const [bx, bz] = points[i]!;
    const length = Math.hypot(bx - x, bz - z);
    const t = Math.min(1, left / length);
    [x, z] = [x + (bx - x) * t, z + (bz - z) * t];
    left -= length * t;
  }
  return [
    Math.floor(Math.min(Math.max(x, bounds.x0), bounds.x1 - 0.5) * 2),
    Math.floor(Math.min(Math.max(z, bounds.z0), bounds.z1 - 0.5) * 2),
  ];
};

/** How far along its road an exit anchor steps for each further attempt. */
const EXIT_STEP_METRES = 1;

const openCell = (rng: Rng, bounds: SiteLayoutDef['bounds']): [number, number] => [
  Math.floor(rng.range(bounds.x0, bounds.x1) * 2),
  Math.floor(rng.range(bounds.z0, bounds.z1) * 2),
];

/** The middle of a column, in metres, where a horde started at that anchor stands. */
const columnCentre = ([cx, cz]: AnchorColumn): [number, number] => [(cx + 0.5) * 0.5, (cz + 0.5) * 0.5];

/** Each anchor's column, drawn clear of reservations, water and woodland, each reserved as it is found. */
const anchorColumns = ({
  seed,
  scenario,
  layout,
  reservations,
  roads,
  densityAt,
}: {
  seed: number;
  scenario: ComposedSiteDef;
  layout: SiteLayoutDef;
  reservations: SiteReservation[];
  roads: readonly RoadRecord[];
  densityAt: (x: number, z: number) => number;
}): Map<string, AnchorColumn> => {
  const candidate = (
    anchor: ComposedSiteDef['anchors'][number],
    rng: Rng,
    attempt: number,
  ): AnchorColumn | undefined => {
    if (anchor.kind === 'cell') {
      return [anchor.at[0], anchor.at[2]];
    }
    if (anchor.kind === 'exit') {
      return exitCell(
        layout,
        roads.find(({ road }) => road === anchor.road),
        { end: anchor.end, attempt },
      );
    }
    return anchor.kind === 'edge' ? edgeCell(rng, layout.bounds, anchor.side) : openCell(rng, layout.bounds);
  };
  const columns = new Map<string, AnchorColumn>();
  for (const anchor of scenario.anchors) {
    const rng = Rng.stream(seed, `site:${scenario.id}:anchor:${anchor.id}`);
    const attempts = anchor.kind === 'cell' ? 1 : scenario.placement.attempts;
    for (let attempt = 0; attempt < attempts && !columns.has(anchor.id); attempt++) {
      const column = candidate(anchor, rng, attempt);
      if (column && anchorCleared(anchor, column, layout, { reservations, densityAt })) {
        columns.set(anchor.id, column);
        reservations.push(anchorReservation(anchor, column));
      }
    }
    if (!columns.has(anchor.id)) {
      throw new Error(`Composed site "${scenario.id}": anchor "${anchor.id}" could not resolve`);
    }
  }
  return columns;
};

/** Where something standing at a column in metres stands on the built ground: a block above its surface, in metres. */
const standingOn = (
  ground: ReturnType<typeof createAuthoredGround>,
  scenario: ComposedSiteDef,
  x: number,
  z: number,
): number => (ground.height(Math.floor(x * 2), Math.floor(z * 2), scenario.ground * 2) + 1) * TEMPLATE_BLOCK_SIZE;

/**
 * Each anchor's cell, and the height of everything placed by its column alone: the anchors, the occupants, the roaming
 * groups and an overlook start. The anchor columns are drawn first, clear of reservations, water and woodland; the
 * heights then come from the ground the site will build, which flattens around every spawn, so each stands on the
 * shaped ground and not inside a hill. The ground reads only a spawn's column, so the layout it is built from carries
 * the site's ground as every such height until this sets it.
 */
function settleOnGround({
  seed,
  registry,
  scenario,
  layout,
  reservations,
  roads,
  occupants,
}: {
  seed: number;
  registry: Registry;
  scenario: ComposedSiteDef;
  layout: SiteLayoutDef;
  reservations: SiteReservation[];
  roads: readonly RoadRecord[];
  occupants: readonly OccupantSpot[];
}): { layout: SiteLayoutDef; anchors: Record<string, [number, number, number]> } {
  const tuning = claimed(registry.siteGeneration, 'authoredSite');
  if (!tuning) {
    throw new Error('Missing authored site generation tuning');
  }
  const columnOnly = (x: number, z: number): [number, number, number] => [x, scenario.ground, z];
  const standing: SiteLayoutDef = {
    ...layout,
    actors: [...layout.actors, ...occupants.map(({ type, at }) => ({ type, position: columnOnly(...at) }))],
  };
  const pieces = layoutPieces(registry, seed, standing);
  const cover = createBaselineCover({
    ground: createAuthoredGround(layoutGround(registry, seed, standing, pieces)),
    regions: layout.woodlands,
    rules: layout.cover,
    vegetation: tuning.vegetation,
  });
  const columns = anchorColumns({ seed, scenario, layout, reservations, roads, densityAt: cover.densityAt });
  const hordes = scenario.population.roaming.map(({ id, at, members }) => ({
    id,
    position: columnOnly(...columnCentre(columns.get(at)!)),
    members,
  }));
  const ground = createAuthoredGround(layoutGround(registry, seed, { ...standing, hordes }, pieces));
  const anchors: Record<string, [number, number, number]> = Object.create(null);
  for (const anchor of scenario.anchors) {
    const [cx, cz] = columns.get(anchor.id)!;
    anchors[anchor.id] =
      anchor.kind === 'cell' ? [...anchor.at] : [cx, ground.height(cx, cz, scenario.ground * 2) + 1, cz];
  }
  const stood = (x: number, z: number): [number, number, number] => [x, standingOn(ground, scenario, x, z), z];
  const settled: SiteLayoutDef = {
    ...standing,
    actors: [...layout.actors, ...occupants.map(({ type, at }) => ({ type, position: stood(...at) }))],
    ...(startsOnCrest(scenario)
      ? { player: { ...layout.player, position: stood(layout.player.position[0], layout.player.position[2]) } }
      : {}),
    ...(hordes.length > 0
      ? { hordes: hordes.map((horde) => ({ ...horde, position: stood(horde.position[0], horde.position[2]) })) }
      : {}),
  };
  return { layout: settled, anchors };
}

/**
 * The building an ask places: its own template, or one pool row drawn from a stream of its own, so a pool ask leaves
 * every placement stream as a template ask would.
 */
const askBuilding = (seed: number, registry: Registry, scenario: ComposedSiteDef, ask: Ask): AskBuilding => {
  const { id: template, style } =
    ask.template === undefined
      ? pickWeighted(
          registry.mapPools.get(ask.pool!)!.choices,
          Rng.stream(seed, `site:${scenario.id}:ask:${ask.id}:pool`),
        )!.ref
      : { id: ask.template, style: ask.style };
  return { template, ...(style ? { style } : {}) };
};

/** The outward horizontal step of a facing, in blocks. */
const PORT_NORMAL: Record<Exclude<KitPort['facing'], 'up' | 'down'>, readonly [number, number]> = {
  n: [0, -1],
  s: [0, 1],
  e: [1, 0],
  w: [-1, 0],
};

/** One attribution for every way a link can fail, so source and destination refusals name the same contract. */
const linkDiagnostic = (registry: Registry, link: ComposedSiteDef['links'][number], profileId: string): string =>
  `link "${link.id}" cannot join ask "${link.from.ask}" port "${link.from.port}" to ask "${link.to.ask}" ` +
  `port "${link.to.port}" through road profile "${profileId}" with transition "${link.transition.assembly}" ` +
  `(${contentPointer(registry, 'mapAssemblies', link.transition.assembly)})`;

/** The rectangle a road's lead occupies past a mouth: one shoulder wide, reaching an apron beyond the mouth. */
const leadRect = (outward: KitPort, profile: { widthMetres: number }, apron: number): Rect => {
  const normal = PORT_NORMAL[outward.facing as keyof typeof PORT_NORMAL];
  const [mx, mz] = [outward.at[0] * TEMPLATE_BLOCK_SIZE, outward.at[2] * TEMPLATE_BLOCK_SIZE];
  const [dx, dz] = [normal[0] * (profile.widthMetres / 2 + apron), normal[1] * (profile.widthMetres / 2 + apron)];
  return {
    x0: Math.min(mx, mx + dx) - profile.widthMetres / 2,
    z0: Math.min(mz, mz + dz) - profile.widthMetres / 2,
    x1: Math.max(mx, mx + dx) + profile.widthMetres / 2,
    z1: Math.max(mz, mz + dz) + profile.widthMetres / 2,
  };
};

const insideBounds = (rect: Rect, bounds: Rect): boolean =>
  rect.x0 >= bounds.x0 && rect.z0 >= bounds.z0 && rect.x1 <= bounds.x1 && rect.z1 <= bounds.z1;

/** Why part of an ask's envelope leaves the rectangle the ask owns, naming the ask, the rectangle and the overhang
 * on each side; none when the ask owns no rectangle or the part lies inside it. */
const containmentFailure = (ask: Ask, part: string, rect: Rect): string | undefined => {
  const { within } = ask;
  if (!within) {
    return undefined;
  }
  const sides = (
    [
      ['west', within.x0 - rect.x0],
      ['north', within.z0 - rect.z0],
      ['east', rect.x1 - within.x1],
      ['south', rect.z1 - within.z1],
    ] as const
  ).filter(([, by]) => by > 0);
  if (sides.length === 0) {
    return undefined;
  }
  const overhang = sides.map(([side, by]) => `${side} ${Number(by.toFixed(3))} m`).join(', ');
  return (
    `ask "${ask.id}" ${part} overhangs its rectangle x ${within.x0}..${within.x1}, z ${within.z0}..${within.z1} ` +
    `by ${overhang}`
  );
};

const askById = (scenario: ComposedSiteDef, id: string): Ask => placeAsks(scenario).find((ask) => ask.id === id)!;

/**
 * Whether a link's source gate can host its road at all: the transition that docks there must stand inside the
 * bounds beside the placing building, clear of the buildings and reservations already placed, with a lead past its
 * outward mouth. A source that blocks its own exit is retried here, because no later placement can unblock it.
 */
const fromExitFits = (
  { seed, registry, scenario, buildings, reservations, pieceCache, vehicles, profile }: LinkFit,
  link: ComposedSiteDef['links'][number],
  building: LayoutBuilding,
): string | undefined => {
  const describe = (profileId: string, reason: string): string =>
    `${linkDiagnostic(registry, link, profileId)}: ${reason}`;
  const gateAt = (placed: LayoutBuilding, at: number): KitPort | undefined => {
    const placement = placementOf(registry, placed, scenario.lootContext, layoutBuildingSite(seed, scenario, at));
    const port = placement.template.ports?.find((candidate) => candidate.id === link.from.port);
    return port && placedPort(placement, port);
  };
  const gate = gateAt(building, buildings.length);
  const road = gate && registry.roadProfiles.get(gate.type);
  const transition = registry.mapAssemblies.get(link.transition.assembly);
  if (!(gate && road && transition)) {
    return describe(gate?.type ?? '?', 'the named gate, road profile or transition is missing');
  }
  const compiled = compileAssembly(registry, transition, {
    ...layoutBuildingSite(seed, scenario, buildings.length + 1),
    pieceCache,
  });
  const dock = dockingPlacement(compiled, link.transition.gate, gate);
  const outwardPort = dock?.placement.template.ports?.find((candidate) => candidate.id === link.transition.outward);
  if (!(dock && outwardPort)) {
    return describe(
      gate.type,
      `transition "${link.transition.assembly}" cannot mate gate port "${link.transition.gate}"`,
    );
  }
  const transitionBuilding: LayoutBuilding = {
    template: link.transition.assembly,
    position: dock.placement.origin.map((value) => value * TEMPLATE_BLOCK_SIZE) as [number, number, number],
    rotation: (dock.placement.turn * 90) as 0 | 90 | 180 | 270,
  };
  const rect = buildingFootprint(registry, transitionBuilding);
  const uncontained = containmentFailure(
    askById(scenario, link.from.ask),
    `transition "${link.transition.assembly}" of link "${link.id}"`,
    rect,
  );
  if (uncontained) {
    return uncontained;
  }
  if (!foundationFits(profile, surfaceFoundation(transitionBuilding), rect)) {
    return describe(
      gate.type,
      `transition "${link.transition.assembly}" cannot be levelled on the land beside the gate`,
    );
  }
  const withShoulder = grow(rect, road.widthMetres / 2);
  const outward = placedPort(dock.placement, outwardPort);
  // The road must also have somewhere to go: a lead past the outward mouth, one shoulder wide, inside the bounds.
  const lead = leadRect(outward, road, scenario.placement.apronMetres);
  const blocked =
    !(insideBounds(withShoulder, scenario.bounds) && insideBounds(lead, scenario.bounds)) ||
    buildings.some((placed) => rectsOverlap(buildingFootprint(registry, placed), rect)) ||
    vehicles.some((vehicle) => {
      const outline = parkedOutline(registry, vehicle);
      return rectsOverlap(outline, rect) || rectsOverlap(outline, lead);
    }) ||
    reservations.some(
      (other) =>
        other.ask !== link.from.ask &&
        (overlaps({ ask: link.id, kind: 'track', ...rect }, other) ||
          overlaps({ ask: link.id, kind: 'track', ...lead }, other)),
    );
  return blocked ? describe(gate.type, `no room beside ask "${link.from.ask}" for the road to leave`) : undefined;
};

type Turn = LayoutBuilding['rotation'];
const TURNS: readonly Turn[] = [0, 90, 180, 270];
const randomTurn = (rng: Rng): Turn => TURNS[rng.int(0, TURNS.length - 1)]!;

/** A seeded corner coordinate from `low` to `high`; when the turn leaves no room, `low`'s, so the attempt is refused
 * with the overhang it names. */
const cornerOnGrid = (rng: Rng, low: number, high: number): number =>
  drawOnPlacementGrid(rng, low, high) ?? snapToPlacementGrid(low);

/**
 * @internal Exported so a test can prove the preferred turn on geometry it controls.
 * One try at where an ask's building stands: its fixed spot, else around the ask it keeps its distance from, else
 * anywhere in the rectangle it owns or the bounds. In a rectangle the turn is drawn from those whose footprint with its
 * apron fits, and the corner only where it fits, so a building that fits with little slack is not left to chance.
 */
export const askCandidate = (
  rng: Rng,
  ask: Ask,
  scenario: ComposedSiteDef,
  {
    placements,
    span,
    prefer,
  }: { placements: ReadonlyMap<string, LayoutBuilding>; span: (turn: Turn) => Rect; prefer: Turn | undefined },
): Pick<LayoutBuilding, 'position' | 'rotation'> => {
  const snapped = (east: number, south: number): Pick<LayoutBuilding, 'position' | 'rotation'> => ({
    position: [snapToPlacementGrid(east), scenario.ground, snapToPlacementGrid(south)],
    rotation: randomTurn(rng),
  });
  if (ask.at) {
    return snapped(...ask.at);
  }
  if (ask.distance) {
    const from = placements.get(ask.distance.from)!;
    const radius = weightedRadius(rng, ask.distance.curve);
    const angle = rng.next() * Math.PI * 2;
    return snapped(from.position[0] + Math.cos(angle) * radius, from.position[2] + Math.sin(angle) * radius);
  }
  const area = ask.within ?? scenario.bounds;
  const apron = scenario.placement.apronMetres;
  /** Where the turned building's corner may stand on each axis, from low to high. */
  const corners = (turn: Turn): [[number, number], [number, number]] => {
    const { x1: along, z1: across } = span(turn);
    return [
      [area.x0 + apron, area.x1 - apron - along],
      [area.z0 + apron, area.z1 - apron - across],
    ];
  };
  const fitting = TURNS.filter((turn) => corners(turn).every(([low, high]) => placementGridBetween(low, high)));
  // With no turn that fits, any turn is tried, and the attempt is refused with the overhang it names. The draw is made
  // even when a preferred turn fits, so a preference never shifts the stream the rest of the attempt draws from.
  const drawn = fitting.length > 0 ? fitting[rng.int(0, fitting.length - 1)]! : randomTurn(rng);
  const rotation = prefer !== undefined && fitting.includes(prefer) ? prefer : drawn;
  const [[x0, x1], [z0, z1]] = corners(rotation);
  return { position: [cornerOnGrid(rng, x0, x1), scenario.ground, cornerOnGrid(rng, z0, z1)], rotation };
};

interface PlannedTransition {
  readonly building: LayoutBuilding;
  readonly rect: Rect;
  readonly outward: KitPort;
  readonly route: readonly Vec3[];
}

interface PlannedRoad {
  readonly link: ComposedSiteDef['links'][number];
  readonly transitions: readonly PlannedTransition[];
  readonly corridor: Rect;
  readonly track: SiteLayoutDef['tracks'][number];
}

/** The turn and origin that dock one of a template's ports exactly against an already-placed gate. */
const dockingPlacement = (
  template: CompiledTemplate,
  portId: string,
  gate: KitPort,
): { placement: Placement } | undefined => {
  const port = template.ports?.find((candidate) => candidate.id === portId);
  if (!port) {
    return undefined;
  }
  for (const turn of [0, 1, 2, 3] as const) {
    const offset = placedPoint({ template, origin: [0, 0, 0], turn }, port.at);
    const placement: Placement = {
      template,
      origin: gate.at.map((value, axis) => value - offset[axis]!) as Vec3,
      turn,
    };
    if (portsMate(gate, placedPort(placement, port))) {
      return { placement };
    }
  }
  return undefined;
};

interface LinkFit {
  readonly seed: number;
  readonly registry: Registry;
  readonly scenario: ComposedSiteDef;
  readonly buildings: readonly LayoutBuilding[];
  readonly indices: ReadonlyMap<string, number>;
  readonly reservations: readonly SiteReservation[];
  readonly pieceCache: Map<string, CompiledTemplate>;
  /** Roads this ask already accepted in the same attempt, so a later link cannot cross an earlier one. */
  readonly plannedRoads: readonly PlannedRoad[];
  /** Every vehicle parked so far and the placing ask's own, which no road may run through, its own asks' included. */
  readonly vehicles: readonly LayoutVehicle[];
  readonly profile: GroundProfile;
}

/** A route oriented from one named mouth to the other, in whichever order it was authored. */
const orientedRoute = (
  route: readonly Vec3[],
  from: readonly number[],
  to: readonly number[],
): readonly Vec3[] | undefined => {
  const on = (point: Vec3, mouth: readonly number[]): boolean => point.every((value, axis) => value === mouth[axis]);
  const [first, last] = [route[0]!, route.at(-1)!];
  if (on(first, from) && on(last, to)) {
    return route;
  }
  if (on(first, to) && on(last, from)) {
    return [...route].reverse();
  }
  return undefined;
};

/** One docked transition of a link: where the piece stands, its outward mouth, and its projected route oriented
 * from the docked gate mouth to the outward mouth. */
const dockedTransition = (
  { seed, registry, scenario, pieceCache }: LinkFit,
  link: ComposedSiteDef['links'][number],
  gatePort: KitPort,
  siteIndex: number,
): { plan: PlannedTransition } | { failure: string } => {
  const transition = registry.mapAssemblies.get(link.transition.assembly);
  if (!transition) {
    return { failure: 'the transition assembly is missing' };
  }
  const compiled = compileAssembly(registry, transition, {
    ...layoutBuildingSite(seed, scenario, siteIndex),
    pieceCache,
  });
  const dock = dockingPlacement(compiled, link.transition.gate, gatePort);
  const portOf = (id: string) => dock?.placement.template.ports?.find((candidate) => candidate.id === id);
  const dockGate = dock && portOf(link.transition.gate);
  const outwardPort = dock && portOf(link.transition.outward);
  if (!(dock && dockGate && outwardPort)) {
    return { failure: `transition "${link.transition.assembly}" cannot mate gate port "${link.transition.gate}"` };
  }
  const outward = placedPort(dock.placement, outwardPort);
  const route = orientedRoute(dock.placement.template.route ?? [], dockGate.at, outwardPort.at);
  if (!route) {
    return { failure: 'its route does not run between the transition gate and outward mouths' };
  }
  const building: LayoutBuilding = {
    template: link.transition.assembly,
    position: dock.placement.origin.map((value) => value * TEMPLATE_BLOCK_SIZE) as [number, number, number],
    rotation: (dock.placement.turn * 90) as 0 | 90 | 180 | 270,
  };
  return {
    plan: {
      building,
      rect: buildingFootprint(registry, building),
      outward,
      route: route.map((point) => placedPoint(dock.placement, point)),
    },
  };
};

interface LinkSpace {
  readonly scenario: ComposedSiteDef;
  readonly profile: GroundProfile;
  readonly footprints: readonly { rect: Rect; label: string }[];
  readonly reserved: readonly SiteReservation[];
  readonly ownAsks: ReadonlySet<string>;
  readonly margin: number;
}

/** Whether both docked transitions stand inside the bounds with a shoulder of the road's width, off every building
 * footprint and every other ask's or link's reserved area. */
const transitionsFit = (
  { scenario, profile, footprints, reserved, ownAsks, margin }: LinkSpace,
  transitions: readonly PlannedTransition[],
): string | undefined => {
  for (const plan of transitions) {
    if (!insideBounds(grow(plan.rect, margin), scenario.bounds)) {
      return 'a transition of the road leaves the site bounds';
    }
    if (!foundationFits(profile, surfaceFoundation(plan.building), plan.rect)) {
      return 'a transition of the road cannot be levelled on the land at its gate';
    }
    const crossed = footprints.find(({ rect }) => rectsOverlap(rect, plan.rect));
    if (crossed) {
      return `a transition of the road crosses the footprint of ${crossed.label}`;
    }
    const crossing = reserved
      .filter((other) => !ownAsks.has(other.ask))
      .find((other) => overlaps({ ask: '', kind: 'track', ...plan.rect }, other));
    if (crossing) {
      return `a transition of the road crosses the reserved area of ask "${crossing.ask}"`;
    }
  }
  return undefined;
};

const metres = (point: Vec3): [number, number] => [point[0] * TEMPLATE_BLOCK_SIZE, point[2] * TEMPLATE_BLOCK_SIZE];

/** The straight corridor between the two outward mouths, clear of buildings and other reservations and inside the
 * bounds with its apron, or the reason it cannot be. */
const roadCorridor = (
  { scenario, footprints, reserved, ownAsks, margin }: LinkSpace,
  transitions: readonly PlannedTransition[],
): { rect: Rect } | { failure: string } => {
  const from = metres(transitions[0]!.outward.at);
  const to = metres(transitions[1]!.outward.at);
  const crossedBuilding = footprints.find(({ rect }) => segmentEntersRect(from, to, grow(rect, margin)));
  if (crossedBuilding) {
    return { failure: `the road crosses ${crossedBuilding.label}` };
  }
  const crossedReservation = reserved
    .filter((other) => !ownAsks.has(other.ask))
    .find((other) => segmentEntersRect(from, to, grow(other, margin)));
  if (crossedReservation) {
    return { failure: `the road crosses the reserved area of ask "${crossedReservation.ask}"` };
  }
  const corridor = grow(
    {
      x0: Math.min(from[0], to[0]),
      z0: Math.min(from[1], to[1]),
      x1: Math.max(from[0], to[0]),
      z1: Math.max(from[1], to[1]),
    },
    margin + scenario.placement.apronMetres,
  );
  const outside =
    !insideBounds(corridor, scenario.bounds) ||
    reserved.some((other) => !ownAsks.has(other.ask) && overlaps({ ask: '', kind: 'track', ...corridor }, other));
  return outside
    ? { failure: 'the road leaves the site bounds or crosses a reserved area of another ask' }
    : { rect: corridor };
};

/**
 * One try at joining a link's gates: dock the authored transition at each gate with its route oriented gate to
 * outward, then check the transitions and the between-transition track against the bounds, the buildings'
 * footprints and every other reservation.
 */
const planLink = (
  fit: LinkFit,
  link: ComposedSiteDef['links'][number],
  toBuilding: LayoutBuilding,
): { road: PlannedRoad } | { failure: string } => {
  const { seed, registry, scenario, buildings, indices, reservations, plannedRoads } = fit;
  const gateAt = (building: LayoutBuilding, index: number, portId: string): KitPort | undefined => {
    const placement = placementOf(registry, building, scenario.lootContext, layoutBuildingSite(seed, scenario, index));
    const port = placement.template.ports?.find((candidate) => candidate.id === portId);
    return port && placedPort(placement, port);
  };
  const fromIndex = indices.get(link.from.ask) ?? 0;
  const fromGate = gateAt(buildings[fromIndex]!, fromIndex, link.from.port);
  const toGate = gateAt(toBuilding, buildings.length, link.to.port);
  if (!(fromGate && toGate)) {
    return {
      failure: `${linkDiagnostic(registry, link, fromGate?.type ?? toGate?.type ?? '?')}: a named gate is missing from its placed assembly`,
    };
  }
  const profile = registry.roadProfiles.get(fromGate.type);
  if (!profile) {
    return { failure: `${linkDiagnostic(registry, link, fromGate.type)}: the road profile is missing` };
  }
  const describe = (reason: string): { failure: string } => ({
    failure: `${linkDiagnostic(registry, link, fromGate.type)}: ${reason}`,
  });
  const transitions: PlannedTransition[] = [];
  for (const gatePort of [fromGate, toGate]) {
    const docked = dockedTransition(fit, link, gatePort, buildings.length + 1 + transitions.length);
    if ('failure' in docked) {
      return describe(docked.failure);
    }
    transitions.push(docked.plan);
  }
  // The transition docked at the arriving ask's gate belongs to that ask's envelope, before any road is fitted.
  const uncontained = containmentFailure(
    askById(scenario, link.to.ask),
    `transition "${link.transition.assembly}" of link "${link.id}"`,
    transitions[1]!.rect,
  );
  if (uncontained) {
    return { failure: uncontained };
  }
  const space: LinkSpace = {
    scenario,
    profile: fit.profile,
    footprints: [
      ...buildings.map((building) => ({
        rect: buildingFootprint(registry, building),
        label: `building "${building.template}"`,
      })),
      ...plannedRoads.flatMap((road) =>
        road.transitions.map((planned) => ({ rect: planned.rect, label: `building "${planned.building.template}"` })),
      ),
      { rect: buildingFootprint(registry, toBuilding), label: `building "${toBuilding.template}"` },
      // The asks the road joins are exempt from each other's reservations, but not from the vehicles parked there.
      ...fit.vehicles.map((vehicle) => ({
        rect: parkedOutline(registry, vehicle),
        label: `parked vehicle "${vehicle.placementKey}"`,
      })),
    ],
    reserved: [
      ...reservations,
      ...plannedRoads.flatMap((road) => [
        ...road.transitions.map((planned) => ({ ask: road.link.id, kind: 'track' as const, ...planned.rect })),
        { ask: road.link.id, kind: 'track' as const, ...road.corridor },
      ]),
    ],
    ownAsks: new Set([link.from.ask, link.to.ask]),
    margin: profile.widthMetres / 2,
  };
  const unfit = transitionsFit(space, transitions);
  if (unfit) {
    return describe(unfit);
  }
  const corridor = roadCorridor(space, transitions);
  if ('failure' in corridor) {
    return describe(corridor.failure);
  }
  const track = {
    points: [
      ...transitions[0]!.route.map((point) => metres(point)),
      ...[...transitions[1]!.route].reverse().map((point) => metres(point)),
    ],
    width: profile.widthMetres,
    surface: profile.surface,
  };
  return { road: { link, transitions, corridor: corridor.rect, track } };
};

/** The compass bearing of a horizontal facing. */
const BEARING: Record<Exclude<KitPort['facing'], 'up' | 'down'>, number> = { n: 0, e: 90, s: 180, w: 270 };

const entrancePlayer = (placement: Placement, start: LayoutBuilding, inward = false): SiteLayoutDef['player'] => {
  const { template } = placement;
  const { entrance } = template.access!;
  const position = placedPoint(placement, entrance).map((v) => v * 0.5) as [number, number, number];
  const [x, , z] = entrance;
  const sides = [z, template.size[0] - 1 - x, template.size[2] - 1 - z, x];
  const facing = sides.indexOf(Math.min(...sides)) + (inward ? 2 : 0);
  return { position, bearing: (facing * 90 + start.rotation) % 360 };
};

/**
 * The player just outside a road port's mouth, facing out along the road or in through the port. A start building
 * whose own gate opens onto a road faces out, so a review walks straight out onto the link; a compound's start faces
 * in, at the site it opens on.
 */
const gatePlayer = (
  placement: Placement,
  portId: string,
  facing: 'out' | 'in' = 'out',
): SiteLayoutDef['player'] | undefined => {
  const port = placement.template.ports?.find((candidate) => candidate.id === portId);
  if (!port || port.facing === 'up' || port.facing === 'down') {
    return undefined;
  }
  const placed = placedPort(placement, port);
  const normal = PORT_NORMAL[placed.facing as keyof typeof PORT_NORMAL];
  return {
    position: [placed.at[0] + normal[0], placed.at[1], placed.at[2] + normal[1]].map((v) => v * 0.5) as [
      number,
      number,
      number,
    ],
    bearing: (BEARING[placed.facing as keyof typeof BEARING] + (facing === 'in' ? 180 : 0)) % 360,
  };
};

/**
 * The player at the start building's entrance, facing out of its nearest side. It reads the building as the site will
 * compile it for this seed, so an assembly start uses the alternative that is stamped.
 */
const startPlayer = ({
  seed,
  registry,
  scenario,
  buildings,
  start,
}: {
  seed: number;
  registry: Registry;
  scenario: ComposedSiteDef;
  buildings: SiteLayoutDef['buildings'];
  start: LayoutBuilding;
}): SiteLayoutDef['player'] => {
  const placement = placementOf(
    registry,
    start,
    scenario.lootContext,
    layoutBuildingSite(seed, scenario, buildings.indexOf(start)),
  );
  const road = scenario.links.find((link) => link.from.ask === scenario.start.ask);
  const inward = scenario.start.stand === 'inside';
  return (
    (road && gatePlayer(placement, road.from.port, inward ? 'in' : 'out')) ?? entrancePlayer(placement, start, inward)
  );
};

interface PlacementState {
  readonly seed: number;
  readonly registry: Registry;
  readonly scenario: ComposedSiteDef;
  readonly buildings: SiteLayoutDef['buildings'];
  /** What placed each building, index for index. */
  readonly origins: BuildingOrigin[];
  readonly reservations: SiteReservation[];
  readonly placements: Map<string, LayoutBuilding>;
  readonly indices: Map<string, number>;
  readonly pieceCache: Map<string, CompiledTemplate>;
  readonly tracks: SiteLayoutDef['tracks'];
  readonly vehicles: LayoutVehicle[];
  readonly compounds: CompoundRecord[];
  /** The ground every standing compound paves, on the land. */
  readonly paving: NonNullable<SiteLayoutDef['paving']>;
  readonly absent: string[];
  /** The land's raw shape, which every foundation is levelled against. */
  readonly profile: GroundProfile;
  /** The level ground every building, transition and parked vehicle placed so far holds. */
  readonly lots: GroundLot[];
  /** The relief's record, drawn before any ask, so a refusal carries it too. */
  readonly relief: readonly ReliefRowRecord[];
  /** The relief's ground forms, which the roads are routed over with the lots. */
  readonly terrain: SiteLayoutDef['terrain'];
  /** What every roads ask so far laid, so a refusal carries it too. */
  readonly roads: RoadRecord[];
}

/** The ask's own reserved rectangle: `rect` grown by `apron`, which is a place ask's footprint and parked vehicles with
 * the placement apron, or a compound's whole cell with none. */
const askReservation = (
  scenario: ComposedSiteDef,
  ask: Pick<Ask, 'id'>,
  rect: Rect,
  apron: number,
): SiteReservation => ({
  ask: ask.id,
  kind: ask.id === scenario.start.ask ? 'start' : 'building',
  x0: rect.x0 - apron,
  z0: rect.z0 - apron,
  x1: rect.x1 + apron,
  z1: rect.z1 + apron,
});

/** One try at placing an ask's chosen building: inside its owned rectangle and the bounds, clear of other
 * reservations, hosting every road that
 * leaves it, and joining every road that arrives at it. */
const tryAttempt = (
  state: PlacementState,
  ask: Ask,
  candidate: LayoutBuilding,
):
  | {
      building: LayoutBuilding;
      reserved: SiteReservation;
      roads: readonly PlannedRoad[];
      vehicles: readonly LayoutVehicle[];
      lots: readonly GroundLot[];
    }
  | { failure: string | undefined } => {
  const { registry, scenario, buildings, indices, reservations, pieceCache, seed, profile } = state;
  const outlines = [
    buildingFootprint(registry, candidate),
    ...(ask.vehicles ?? []).map((vehicle) => parkedOutline(registry, parkedBeside(registry, candidate, vehicle))),
  ];
  const rect = boundingRect(outlines);
  const reserved = askReservation(scenario, ask, rect, scenario.placement.apronMetres);
  const uncontained = containmentFailure(ask, 'footprint with its apron', reserved);
  if (uncontained) {
    return { failure: uncontained };
  }
  if (!insideBounds(reserved, scenario.bounds) || reservations.some((other) => overlaps(reserved, other))) {
    return { failure: undefined };
  }
  // The building and its parked vehicles share one floor, levelled from the land they stand on.
  const floor = levelledFloor(profile, outlines);
  if (floor === undefined) {
    return { failure: `ask "${ask.id}" needs more than ${FOUNDATION_TOLERANCE} m of cut or fill to level` };
  }
  const building: LayoutBuilding = {
    ...candidate,
    position: [candidate.position[0], floor, candidate.position[2]],
  };
  const vehicles = (ask.vehicles ?? []).map((vehicle) => parkedBeside(registry, building, vehicle));
  const own = [lotOf(building, outlines[0]!), ...parkedLots(registry, vehicles, [outlines[0]!])];
  if (!walkable(profile, [...state.lots, ...own], own)) {
    return { failure: `ask "${ask.id}" would leave ground steeper than a walk around its lot` };
  }
  const parked = [...state.vehicles, ...vehicles];
  // A source building whose gate cannot host its road is retried like any other bad candidate; only a
  // destination's full road is fitted below, once its own placement exists to fit against.
  const exitFailure = scenario.links
    .filter((link) => link.from.ask === ask.id && link.to.ask !== ask.id)
    .map((link) =>
      fromExitFits(
        {
          seed,
          registry,
          scenario,
          buildings,
          indices,
          reservations,
          pieceCache,
          plannedRoads: [],
          vehicles: parked,
          profile,
        },
        link,
        building,
      ),
    )
    .find((reason): reason is string => reason !== undefined);
  if (exitFailure) {
    return { failure: exitFailure };
  }
  // A link counts only once its gates mate, its transitions stand clear and its track connects, so an ask that
  // blocks the road is refused with the link's own reason rather than silently dropping the join.
  const roads: PlannedRoad[] = [];
  for (const link of scenario.links.filter(({ to }) => to.ask === ask.id)) {
    const planned = planLink(
      {
        seed,
        registry,
        scenario,
        buildings,
        indices,
        reservations,
        pieceCache,
        plannedRoads: roads,
        vehicles: parked,
        profile,
      },
      link,
      building,
    );
    if ('failure' in planned) {
      return { failure: planned.failure };
    }
    roads.push(planned.road);
  }
  const docked = roads.flatMap((road) => road.transitions.map(({ building: piece, rect: at }) => lotOf(piece, at)));
  if (!walkable(profile, [...state.lots, ...own, ...docked], docked)) {
    return { failure: `a road transition beside ask "${ask.id}" would leave ground steeper than a walk around it` };
  }
  return { building, reserved, roads, vehicles, lots: [...own, ...docked] };
};

/** Whether the ground each added lot shapes stays a walk among every lot of the site. */
const walkable = (profile: GroundProfile, site: readonly GroundLot[], added: readonly GroundLot[]): boolean =>
  added.every((lot) => walkableAround(profile, site, lot.rect));

/** The refusal kept after another refused candidate: a later one, unless only the earlier one names a reason, so the
 * footprint kept always matches the reason given. */
const keptRefusal = (
  kept: PlacementRefusal | undefined,
  reason: string | undefined,
  rect: () => Rect,
): PlacementRefusal => {
  if (reason !== undefined) {
    return { reason, rect: rect() };
  }
  return kept?.reason === undefined ? { rect: rect() } : kept;
};

/**
 * Try an ask's chosen building at seeded spots until one stands. Returns its reservation, or the last refused
 * candidate with a reason, else the last one.
 */
const placeChosen = (
  state: PlacementState,
  ask: Ask,
  chosen: AskBuilding,
  { origin, facing }: { origin: BuildingOrigin; facing?: Facing },
): { reserved: SiteReservation } | { refusal: PlacementRefusal } => {
  const { seed, registry, scenario, buildings, origins, reservations, placements, indices, tracks, vehicles } = state;
  const rng = Rng.stream(seed, `site:${scenario.id}:ask:${ask.id}`);
  const span = (rotation: Turn): Rect => buildingFootprint(registry, { ...chosen, position: [0, 0, 0], rotation });
  const { attempts } = scenario.placement;
  // A building with access fronts north unless it says otherwise, as its doorstep reads it.
  const access = buildingSource(registry, chosen)?.definition.access;
  const front = access ? (access.front ?? 'n') : undefined;
  const facingTurn = facing && front ? ((turnToward(front, facing) * 90) as Turn) : undefined;
  let refusal: PlacementRefusal | undefined;
  for (let attempt = 0; attempt < attempts; attempt++) {
    // The first half of the attempts keep to the preferred turn, so a building that does not fit facing its road
    // still stands in another turn rather than leaving its cell empty.
    const prefer = attempt < attempts / 2 ? facingTurn : undefined;
    const candidate = { ...chosen, ...askCandidate(rng, ask, scenario, { placements, span, prefer }) };
    const accepted = tryAttempt(state, ask, candidate);
    if ('failure' in accepted) {
      refusal = keptRefusal(refusal, accepted.failure, () => buildingFootprint(registry, candidate));
      continue;
    }
    const { building } = accepted;
    buildings.push(building);
    origins.push(origin);
    indices.set(ask.id, buildings.length - 1);
    placements.set(ask.id, building);
    reservations.push(accepted.reserved);
    vehicles.push(...accepted.vehicles);
    state.lots.push(...accepted.lots);
    for (const road of accepted.roads) {
      for (const transition of road.transitions) {
        buildings.push(transition.building);
        origins.push({ role: 'transition', link: road.link.id });
        reservations.push({ ask: road.link.id, kind: 'track', ...transition.rect });
      }
      reservations.push({ ask: road.link.id, kind: 'track', ...road.corridor });
      tracks.push(road.track);
    }
    return { reserved: accepted.reserved };
  }
  // Validation admits at least one attempt, so a refused ask has always refused a candidate.
  return { refusal: refusal! };
};

/** Place one ask; when no attempt could stand, its refusal, with the last attributable reason, a link's or the ask's
 * rectangle's. */
const placeAsk = (state: PlacementState, ask: Ask): RefusedAsk | undefined => {
  const { seed, registry, scenario } = state;
  const placed = placeChosen(state, ask, askBuilding(seed, registry, scenario, ask), {
    origin: ask.pool === undefined ? { role: 'ask', ask: ask.id } : { role: 'ask', ask: ask.id, pool: ask.pool },
  });
  return 'refusal' in placed
    ? { ask: ask.id, ...(ask.within ? { within: ask.within } : {}), ...placed.refusal }
    : undefined;
};

/**
 * The side of a fill cell its nearest road lies on, when a track laid before the fill passes within a cell's width of
 * the cell's centre: the cell's building then prefers a turn whose front faces it, so the approach can draw its
 * driveway. None when no road is that near.
 */
const roadSide = (
  tracks: readonly SiteLayoutDef['tracks'][number][],
  { rect }: FillCell,
  reach: number,
): { facing?: Facing } => {
  const centre: RoadPoint = [(rect.x0 + rect.x1) / 2, (rect.z0 + rect.z1) / 2];
  let nearest: { distance: number; at: RoadPoint } | undefined;
  for (const { points, width } of tracks) {
    for (let i = 1; i < points.length; i++) {
      const at = closestOnSegment(centre, points[i - 1]!, points[i]!);
      const distance = Math.hypot(at[0] - centre[0], at[1] - centre[1]) - width / 2;
      if (distance <= reach && (!nearest || distance < nearest.distance)) {
        nearest = { distance, at };
      }
    }
  }
  if (!nearest) {
    return {};
  }
  const [dx, dz] = [nearest.at[0] - centre[0], nearest.at[1] - centre[1]];
  if (Math.abs(dx) > Math.abs(dz)) {
    return { facing: dx > 0 ? 'e' : 'w' };
  }
  return { facing: dz > 0 ? 's' : 'n' };
};

/** The point of a segment nearest a point. */
const closestOnSegment = ([x, z]: RoadPoint, [ax, az]: RoadPoint, [bx, bz]: RoadPoint): RoadPoint => {
  const [dx, dz] = [bx - ax, bz - az];
  const length2 = dx * dx + dz * dz;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length2));
  return [ax + t * dx, az + t * dz];
};

const centreDistance = ({ rect }: FillCell, from: LayoutBuilding): number =>
  Math.hypot((rect.x0 + rect.x1) / 2 - from.position[0], (rect.z0 + rect.z1) / 2 - from.position[2]);

/**
 * Fill the grid's free cells: each mix row claims its cells and places what it draws for them, then the rest row takes
 * the cells left. A cell that already holds part of a placed ask's building or a compound's plan is that ask's
 * destination; one that only a reservation reaches into still tries, and the attempt's overlap check decides. A cell
 * whose building finds no room is left empty: only a `guarantee` is a hard count. Every cell's outcome is recorded, an
 * empty one's included.
 */
const placeFill = (state: PlacementState, ask: FillAskDef, occupied: OccupantSpot[]): FillRecord => {
  const { seed, registry, scenario, reservations, placements } = state;
  const stream = (part: string) => Rng.stream(seed, `site:${scenario.id}:ask:${ask.id}:${part}`);
  const built = [
    ...[...placements.values()].map((building) => buildingFootprint(registry, building)),
    ...state.compounds.map(({ rect }) => rect),
  ];
  const grid = fillCells(scenario.bounds, ask.cellMetres);
  const outcomes = new Map<FillCell, FillCellRecord>();
  const record = (cell: FillCell, outcome: Omit<FillCellRecord, 'column' | 'row' | 'rect'>) => {
    outcomes.set(cell, { column: cell.column, row: cell.row, rect: cell.rect, ...outcome });
  };
  for (const cell of grid) {
    if (built.some((other) => rectsOverlap(cell.rect, other))) {
      record(cell, { outcome: 'held' });
    }
  }
  let free = grid.filter((cell) => !outcomes.has(cell));
  const rows: FillRowRecord[] = [];
  const placeRow = (fillRow: FillRowId, row: FillRow, asked: number, cells: readonly FillCell[]): void => {
    const label = fillRow === 'rest' ? 'rest' : `mix:${fillRow}`;
    const refs = drawBuildings(stream(`${label}:pool`), registry.mapPools.get(row.pool)!, cells.length);
    let placedCount = 0;
    cells.forEach((cell, index) => {
      const ref = refs[index];
      if (!ref) {
        record(cell, { outcome: 'short', fillRow });
        return;
      }
      const drawn = { template: ref.id, ...(ref.style ? { style: ref.style } : {}) };
      const id = `${ask.id}:${cell.column},${cell.row}`;
      const placed = placeChosen(
        state,
        { kind: 'place', id, template: ref.id, style: ref.style, supplies: [], within: cell.rect },
        drawn,
        {
          origin: { role: 'cell', ask: ask.id, fillRow, pool: row.pool, cell: [cell.column, cell.row] },
          ...roadSide(state.tracks, cell, ask.cellMetres),
        },
      );
      if ('refusal' in placed) {
        record(cell, { outcome: 'crowded', fillRow, ...drawn, refusal: placed.refusal });
        return;
      }
      placedCount += 1;
      const occupants =
        row.occupants &&
        occupantSpawns(Rng.stream(seed, `site:${scenario.id}:ask:${id}:occupants`), row.occupants, {
          area: occupantArea(row.occupants, placed.reserved, cell.rect),
          taken: reservations,
          standing: occupied,
          actors: registry.actors,
        });
      occupied.push(...(occupants?.spawns ?? []));
      record(cell, {
        outcome: 'placed',
        fillRow,
        ...drawn,
        ...(occupants ? { occupants: { wanted: occupants.wanted, placed: occupants.spawns.length } } : {}),
      });
    });
    rows.push({ fillRow, pool: row.pool, asked, claimed: cells.length, drawn: refs.length, placed: placedCount });
  };
  ask.mix.forEach((row, index) => {
    const from = row.distance && placements.get(row.distance.from)!;
    const cells = claimCells(stream(`mix:${index}:cells`), free, row.count, (cell) =>
      from ? curveWeight(row.distance!.curve, centreDistance(cell, from)) : 1,
    );
    free = free.filter((cell) => !cells.includes(cell));
    placeRow(index, row, row.count, cells);
  });
  const kept = Math.round(free.length * (1 - ask.rest.emptyShare));
  placeRow(
    'rest',
    ask.rest,
    kept,
    claimCells(stream('rest:cells'), free, kept, () => 1),
  );
  return {
    ask: ask.id,
    cellMetres: ask.cellMetres,
    rows,
    cells: grid.map(
      (cell) => outcomes.get(cell) ?? { column: cell.column, row: cell.row, rect: cell.rect, outcome: 'open' },
    ),
  };
};

/** A compound's child as it stands: its own template, or one row of its pool drawn from a stream of its own. */
const compoundChildBuilding = (
  { seed, registry, scenario }: Pick<PlacementState, 'seed' | 'registry' | 'scenario'>,
  ask: CompoundAskDef,
  child: CompoundAskDef['children'][number],
): AskBuilding => {
  const { id: template, style } =
    child.template === undefined
      ? pickWeighted(
          registry.mapPools.get(child.pool!)!.choices,
          Rng.stream(seed, `site:${scenario.id}:ask:${ask.id}:child:${child.id}:pool`),
        )!.ref
      : { id: child.template, style: child.style };
  return { template, ...(style ? { style } : {}) };
};

/**
 * The cells a compound may take, in the order it tries them: those no earlier reservation reaches into, since the
 * compound takes its cell whole, drawn one after another by its distance curve when it has one.
 */
const compoundCells = (
  { scenario, reservations, placements }: Pick<PlacementState, 'scenario' | 'reservations' | 'placements'>,
  ask: CompoundAskDef,
  rng: Rng,
): FillCell[] => {
  const from = ask.distance && placements.get(ask.distance.from)!;
  const free = fillCells(scenario.bounds, ask.cellMetres).filter(({ rect }) => {
    const whole: SiteReservation = { ask: ask.id, kind: 'building', ...rect };
    return !reservations.some((other) => overlaps(whole, other));
  });
  return claimCells(rng, free, free.length, (candidate) =>
    from ? curveWeight(ask.distance!.curve, centreDistance(candidate, from)) : 1,
  );
};

/**
 * A compound's children as they would stand in one cell and turn, each levelled on its own floor like any placed
 * building, or why the land refuses them: a child needs more cut or fill than any building may, or the lots side by
 * side would leave ground steeper than a walk.
 */
const compoundCandidate = (
  { registry, profile, lots }: Pick<PlacementState, 'registry' | 'profile' | 'lots'>,
  {
    ask,
    drawn,
    cell,
    turn,
  }: { ask: CompoundAskDef; drawn: readonly AskBuilding[]; cell: FillCell; turn: CompoundTurn },
): { rect: Rect; children: { building: LayoutBuilding; rect: Rect }[]; lots: GroundLot[] } | { failure: string } => {
  const [w, d] = compoundSpan(ask.size, turn);
  const x0 = cell.rect.x0 + snapToPlacementGrid((ask.cellMetres - w) / 2);
  const z0 = cell.rect.z0 + snapToPlacementGrid((ask.cellMetres - d) / 2);
  const children: { building: LayoutBuilding; rect: Rect }[] = [];
  for (const [index, child] of ask.children.entries()) {
    const planRect = turnedPlanRect(ask.size, turn, planFootprint(registry, child, drawn[index]!.template));
    const rect: Rect = { x0: x0 + planRect.x0, z0: z0 + planRect.z0, x1: x0 + planRect.x1, z1: z0 + planRect.z1 };
    const floor = levelledFloor(profile, [rect]);
    if (floor === undefined) {
      return { failure: `child "${child.id}" needs more than ${FOUNDATION_TOLERANCE} m of cut or fill to level` };
    }
    const rotation = ((child.rotation + turn * 90) % 360) as Turn;
    children.push({ building: { ...drawn[index]!, position: [rect.x0, floor, rect.z0], rotation }, rect });
  }
  const own = children.map(({ building, rect }) => lotOf(building, rect));
  if (!walkable(profile, [...lots, ...own], own)) {
    return { failure: 'its children would leave ground steeper than a walk around their lots' };
  }
  return { rect: { x0, z0, x1: x0 + w, z1: z0 + d }, children, lots: own };
};

/**
 * Whether a gate opens onto the land: a road of its port's profile, a width out from its mouth, has a further width of
 * land on every side within the bounds. A gate facing the bounds' edge leads nowhere, so a compound needs one that does
 * not.
 */
export const gateOnLand = (
  bounds: Rect,
  width: number,
  { at: [x, z], side }: Pick<CompoundRecord['gates'][number], 'at' | 'side'>,
): boolean => {
  const [nx, nz] = NORMAL[side];
  const out = { x0: x + nx * width, z0: z + nz * width, x1: x + nx * width, z1: z + nz * width };
  return rectContains(grow(bounds, -width), out);
};

/**
 * A gate child's ways in: its road ports as the site compiles the child, at the middle of each mouth, with the width
 * its clearance opens along the edge.
 */
const childGates = (
  { seed, registry, scenario }: Pick<PlacementState, 'seed' | 'registry' | 'scenario'>,
  child: CompoundAskDef['children'][number],
  { building, index }: { building: LayoutBuilding; index: number },
): CompoundRecord['gates'] => {
  const placement = placementOf(registry, building, scenario.lootContext, layoutBuildingSite(seed, scenario, index));
  return roadPorts(registry, placement.template).map((port) => {
    const mouth = placedPort(placement, port);
    const along = mouth.facing === 'n' || mouth.facing === 's' ? 0 : 2;
    return {
      child: child.id,
      port: port.id,
      type: port.type,
      at: [mouth.at[0] * TEMPLATE_BLOCK_SIZE, mouth.at[2] * TEMPLATE_BLOCK_SIZE],
      side: mouth.facing as Facing,
      widthMetres: mouth.clearance.size[along]! * TEMPLATE_BLOCK_SIZE,
    };
  });
};

/** Stands a compound's accepted candidate: its children, their lots, its whole cell reserved, and its occupants. */
const standCompound = (
  state: PlacementState,
  {
    ask,
    cell,
    turn,
    gates,
    candidate: { rect, children, lots },
  }: {
    ask: CompoundAskDef;
    cell: FillCell;
    turn: CompoundTurn;
    gates: CompoundRecord['gates'];
    candidate: Extract<ReturnType<typeof compoundCandidate>, { rect: Rect }>;
  },
  occupied: OccupantSpot[],
): void => {
  const { seed, registry, scenario, buildings, origins, reservations, compounds } = state;
  ask.children.forEach((child, index) => {
    buildings.push(children[index]!.building);
    origins.push({
      role: 'compound',
      ask: ask.id,
      child: child.id,
      part: child.part,
      ...(child.pool === undefined ? {} : { pool: child.pool }),
    });
  });
  state.lots.push(...lots);
  // The whole cell, not the plan, so nothing placed after it shares its cell.
  reservations.push(askReservation(scenario, ask, cell.rect, 0));
  compounds.push({ ask: ask.id, rect, turn, gates });
  if (ask.paving) {
    const { surface, rects } = ask.paving;
    state.paving.push(
      ...rects.map((planRect) => {
        const { x0, z0, x1, z1 } = turnedPlanRect(ask.size, turn, planRect);
        return { rect: { x0: rect.x0 + x0, z0: rect.z0 + z0, x1: rect.x0 + x1, z1: rect.z0 + z1 }, surface };
      }),
    );
  }
  if (ask.occupants) {
    const stream = Rng.stream(seed, `site:${scenario.id}:ask:${ask.id}:occupants`);
    // Off each child by the placement apron, as a fill's occupants keep off reservations, so no body grazes a wall.
    const taken = children.map((placed) => grow(placed.rect, scenario.placement.apronMetres));
    occupied.push(
      ...occupantSpawns(stream, ask.occupants, { area: rect, taken, standing: occupied, actors: registry.actors })
        .spawns,
    );
  }
};

/**
 * Place a compound: stand its plan centred in a free cell, in a seeded quarter turn, and its children at their spots on
 * the turned plan, each on its own levelled lot as any placed building stands. The cells are tried in their drawn order,
 * each in the drawn turn and then the next ones, until the land takes every child. Validation keeps every child on the
 * plan and apart, so only the land or a full grid can refuse it; when no cell is free, the refusal names no candidate.
 * Its gates are its gate children's road ports as they stand, and its occupants stand on the plan's open ground, an
 * apron off its children.
 */
const placeCompound = (
  state: PlacementState,
  ask: CompoundAskDef,
  occupied: OccupantSpot[],
): RefusedAsk | undefined => {
  const { seed, scenario, buildings } = state;
  const rng = Rng.stream(seed, `site:${scenario.id}:ask:${ask.id}`);
  const drawnTurn = rng.int(0, TURNS.length - 1);
  const cells = compoundCells(state, ask, rng);
  if (cells.length === 0) {
    const which = ask.distance
      ? `no ${ask.cellMetres} m cell its distance curve from "${ask.distance.from}" weights`
      : `no ${ask.cellMetres} m cell`;
    return { ask: ask.id, reason: `${which} is free of the asks placed before it` };
  }
  const drawn = ask.children.map((child) => compoundChildBuilding(state, ask, child));
  let refusal: RefusedAsk = { ask: ask.id };
  for (const cell of cells) {
    for (let step = 0; step < TURNS.length; step++) {
      const turn = ((drawnTurn + step) % TURNS.length) as CompoundTurn;
      const candidate = compoundCandidate(state, { ask, drawn, cell, turn });
      if ('failure' in candidate) {
        refusal = { ask: ask.id, reason: candidate.failure, rect: cell.rect };
        continue;
      }
      const { children } = candidate;
      const gates = ask.children.flatMap((child, index) =>
        child.part === 'gate'
          ? childGates(state, child, { building: children[index]!.building, index: buildings.length + index })
          : [],
      );
      if (
        gates.length > 0 &&
        !gates.some((gate) =>
          gateOnLand(scenario.bounds, state.registry.roadProfiles.get(gate.type)!.widthMetres, gate),
        )
      ) {
        refusal = { ask: ask.id, reason: 'every gate opens off the land', rect: cell.rect };
        continue;
      }
      standCompound(state, { ask, cell, turn, gates, candidate }, occupied);
      return undefined;
    }
  }
  return {
    ...refusal,
    reason: `no free ${ask.cellMetres} m cell, in any turn, levels its children: ${refusal.reason}`,
  };
};

export const compoundIndex = (origins: readonly BuildingOrigin[], ask: string, child: string): number =>
  origins.findIndex((origin) => origin.role === 'compound' && origin.ask === ask && origin.child === child);

const compoundStartPlayer = (
  { seed, registry, scenario, buildings, origins }: PlacementState,
  compound: CompoundRecord,
): SiteLayoutDef['player'] => {
  const gate = compound.gates[0]!;
  const index = compoundIndex(origins, compound.ask, scenario.start.child ?? gate.child);
  const placement = placementOf(
    registry,
    buildings[index]!,
    scenario.lootContext,
    layoutBuildingSite(seed, scenario, index),
  );
  return scenario.start.child === undefined
    ? gatePlayer(placement, gate.port, 'in')!
    : entrancePlayer(placement, buildings[index]!);
};

const directedWaves = (
  seed: number,
  scenario: ComposedSiteDef,
  anchors: Record<string, [number, number, number]>,
): EventRuleDef[] => {
  if (!scenario.waves) {
    return [];
  }
  if (scenario.hordeCountBudget === undefined) {
    throw new Error(`Composed site "${scenario.id}": waves need a horde count budget`);
  }
  return composeWaves({
    seed,
    scenarioId: scenario.id,
    waves: scenario.waves,
    anchors,
    hordeCountBudget: scenario.hordeCountBudget,
  });
};

// Validation bounds authored releases and the director bounds its own; this guards the invariant the session relies on.
const assertReleasesWithinBudget = (scenario: ComposedSiteDef, rules: readonly EventRuleDef[]): void => {
  const budget = scenario.hordeCountBudget;
  for (const rule of rules) {
    for (const effect of rule.effects) {
      const total = effect.members.reduce((sum, { count }) => sum + count, 0);
      if (budget !== undefined && total > budget) {
        throw new Error(`Composed site "${scenario.id}": rule ${rule.id} releases ${total}, over its budget ${budget}`);
      }
    }
  }
};

/** A destination a road joins: its name in the record, the ground it stands on, and where its roads may start. */
interface RoadTarget {
  readonly join: 'ask' | 'fill';
  readonly name: string;
  readonly ask: string;
  /** The footprint or plan, which the road keeps off while the rest of the ask's reservation opens to it. */
  readonly rect: Rect;
  /** Each door or gate the road may leave from, as a point on the ground and its outward normal. */
  readonly ways: readonly { at: RoadPoint; normal: RoadPoint }[];
}

/** A placed building as a road's target: its footprint and the doorstep of its front. */
const buildingTarget = (
  state: PlacementState,
  { join, ask, index, name }: Pick<RoadTarget, 'join' | 'ask' | 'name'> & { index: number },
): RoadTarget => {
  const { seed, registry, scenario, buildings } = state;
  const building = buildings[index]!;
  const step = frontDoorstep(
    registry,
    placementOf(registry, building, scenario.lootContext, layoutBuildingSite(seed, scenario, index)),
  );
  const centre = (cell: number): number => (cell + 0.5) * TEMPLATE_BLOCK_SIZE;
  return {
    join,
    name,
    ask,
    rect: buildingFootprint(registry, building),
    ways: step ? [{ at: [centre(step.door[0]), centre(step.door[2])], normal: step.normal }] : [],
  };
};

/** The destinations one join of a road class reaches, a fill's drawn by its share. */
const roadTargets = (
  state: PlacementState,
  row: RoadsAskDef['roads'][number],
  join: Exclude<RoadsAskDef['roads'][number]['joins'][number], { kind: 'through' }>,
  rng: Rng,
): RoadTarget[] => {
  if (join.kind === 'fill') {
    const cells = state.origins.flatMap((origin, building) =>
      origin.role === 'cell' && origin.ask === join.ask ? [{ building, at: origin.cell }] : [],
    );
    const drawn = Math.round(join.share * cells.length);
    for (let i = cells.length - 1; i > 0; i--) {
      const j = rng.int(0, i);
      [cells[i], cells[j]] = [cells[j]!, cells[i]!];
    }
    return (
      cells
        .slice(0, drawn)
        // A cell's building reserves under the id its fill gives the cell's place, see `placeFill`.
        .map(({ building, at }) => {
          const id = `${join.ask}:${at[0]},${at[1]}`;
          return buildingTarget(state, { join: 'fill', ask: id, index: building, name: id });
        })
    );
  }
  // A compound the seed left out has no record here and no building below, so a join naming it reaches nothing.
  const compound = state.compounds.find(({ ask }) => ask === join.ask);
  if (compound) {
    return [
      {
        join: 'ask',
        name: join.ask,
        ask: join.ask,
        rect: compound.rect,
        ways: compound.gates
          .filter(({ type }) => type === row.profile)
          .map(({ at, side }) => ({ at: [at[0], at[1]], normal: NORMAL[side] })),
      },
    ];
  }
  const index = state.indices.get(join.ask);
  return index === undefined ? [] : [buildingTarget(state, { join: 'ask', ask: join.ask, index, name: join.ask })];
};

/** One road class being laid: its router, the ground it keeps off, the network it joins, and the record it fills. */
interface ClassLaying {
  readonly state: PlacementState;
  readonly ask: RoadsAskDef;
  readonly row: RoadsAskDef['roads'][number];
  readonly grid: RoadGrid;
  readonly network: RoadNetwork;
  /** What every road of the class keeps off, before growing by half its width: the router's closed list, in order. */
  readonly closed: readonly Rect[];
  readonly router: RoadRouter;
  readonly width: number;
  readonly surface: string;
  readonly record: RoadRecord;
}

/** Lays a routed road: a layout track the network grows by, its surface reserved. */
const layRoad = (
  laying: ClassLaying,
  { kind, target }: Pick<RoadRecord['joins'][number], 'kind' | 'target'>,
  points: RoadPoint[],
): void => {
  const { state, ask, grid, width, surface, record, network } = laying;
  record.joins.push({ kind, target, outcome: 'joined', track: state.tracks.length });
  state.tracks.push({ points: points.map(([x, z]): [number, number] => [x, z]), width, surface });
  joinNetwork(grid, network, points);
  for (const rect of roadPieces(points, width / 2)) {
    state.reservations.push({ ask: ask.id, kind: 'track', ...rect });
  }
};

/**
 * The class's through road, between exits drawn again until a route joins them or the attempts run out; then the
 * site refuses, since the map's one through road is what its road exits and every road after it hang on.
 */
const layThrough = (
  laying: ClassLaying,
  join: Extract<RoadsAskDef['roads'][number]['joins'][number], { kind: 'through' }>,
  rng: Rng,
): RefusedAsk | undefined => {
  const { state, ask, row, grid, width, network, record, router } = laying;
  let refusal: RouteRefusal = 'no route';
  for (let attempt = 0; attempt < state.scenario.placement.attempts; attempt++) {
    const [from, to] = drawThrough(rng, grid.land, width, join);
    const routed = router.route({ start: from, network, to });
    if (typeof routed !== 'string') {
      record.exits = [from, to].map(({ stub }) => [stub[0]![0], stub[0]![1]]);
      layRoad(laying, { kind: 'through', target: 'through' }, routed);
      return undefined;
    }
    refusal = routed;
  }
  return { ask: ask.id, reason: `road class "${row.id}" laid no through road: ${refusal}` };
};

/** A road from the first of the target's ways a route leaves by, or the target recorded unjoined. */
const joinTarget = (laying: ClassLaying, target: RoadTarget): void => {
  const { grid, width, network, record, router, closed } = laying;
  // The target's own reservation opens to its road, which keeps off its footprint or plan instead.
  const opened = closed.flatMap((rect, index) =>
    'ask' in rect && rect.ask === target.ask && rectContains(rect, target.rect) ? [index] : [],
  );
  const shut = grow(target.rect, width / 2);
  let refusal = 'no door or gate';
  for (const way of target.ways) {
    const routed = router.route({
      start: startAt(grid.land, width, { ...way, leaving: target.rect }),
      network,
      opened,
      shut,
    });
    if (typeof routed !== 'string') {
      layRoad(laying, { kind: target.join, target: target.name }, routed);
      return;
    }
    refusal = routed;
  }
  record.joins.push({ kind: target.join, target: target.name, outcome: 'unjoined', reason: refusal });
};

/**
 * Lays one roads ask: each class in order, its through road first, between exits drawn on opposite sides, then a
 * road from each target to the network laid so far. A road keeps off every reservation but the tracks, which it may
 * meet, and its own target's apron or cell, where it keeps off only the footprint or plan; each laid road reserves
 * its surface. A target no road can reach is recorded unjoined and never refuses the site, where a class's through
 * road that cannot be laid does: why, see `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Road networks".
 */
const layRoads = (state: PlacementState, ask: RoadsAskDef): RefusedAsk | undefined => {
  const { seed, registry, scenario, tracks, vehicles } = state;
  const shaped = groundIndex(
    { bounds: scenario.bounds, ground: scenario.ground, terrain: state.terrain },
    state.lots,
    CHUNK * TEMPLATE_BLOCK_SIZE,
  );
  const grid = new RoadGrid({
    bounds: scenario.bounds,
    gridMetres: ask.gridMetres,
    height: (x, z) => shaped.height([x, z], scenario.ground),
  });
  const network = roadNetwork(
    grid,
    tracks.map(({ points }) => points),
  );
  const parked = vehicles.map((vehicle) => parkedOutline(registry, vehicle));
  for (const row of ask.roads) {
    const profile = registry.roadProfiles.get(row.profile)!;
    const width = profile.widthMetres;
    // Laying a class adds only tracks, which no road keeps off, so one router serves every road of the class.
    const closed: Rect[] = [...state.reservations.filter(({ kind }) => kind !== 'track'), ...parked];
    const laying: ClassLaying = {
      state,
      ask,
      row,
      grid,
      network,
      closed,
      router: roadRouter(grid, { width, maxGrade: row.maxGrade, closed: closed.map((rect) => grow(rect, width / 2)) }),
      width,
      surface: profile.surface,
      record: { ask: ask.id, road: row.id, profile: row.profile, maxGrade: row.maxGrade, exits: [], joins: [] },
    };
    const rng = Rng.stream(seed, `site:${scenario.id}:roads:${ask.id}:${row.id}`);
    for (const join of row.joins) {
      if (join.kind === 'through') {
        const refused = layThrough(laying, join, rng);
        if (refused) {
          return refused;
        }
      } else {
        for (const target of roadTargets(state, row, join, rng)) {
          joinTarget(laying, target);
        }
      }
    }
    state.roads.push(laying.record);
  }
  return undefined;
};

/** Refuses the site over an ask that could not stand, with what was placed before it. */
const refuseSite = (state: PlacementState, refused: RefusedAsk, message: string): never => {
  const { scenario, buildings, tracks, paving, origins, compounds, absent, relief, roads } = state;
  throw new ComposedSiteRefusal(`Composed site "${scenario.id}": ${message}`, refused, {
    bounds: scenario.bounds,
    buildings: [...buildings],
    tracks: [...tracks],
    paving: [...paving],
    // Every fill follows every place and compound ask (see `composedSiteIssues`), and anchors resolve after the asks.
    composition: {
      buildings: [...origins],
      compounds: [...compounds],
      absent: [...absent],
      fills: [],
      anchors: [],
      relief: [...relief],
      roads: [...roads],
    },
  });
};

/** Places a place ask, or refuses the site with what was placed before it. */
const placeAskOrRefuse = (state: PlacementState, ask: Ask) => {
  const refused = placeAsk(state, ask);
  if (refused) {
    refuseSite(
      state,
      refused,
      `ask "${ask.id}" did not fit after ${state.scenario.placement.attempts} attempts` +
        (refused.reason ? `: ${refused.reason}` : ''),
    );
  }
};

/** Lays a roads ask, or refuses the site when a class's through road could not be laid. */
const layRoadsOrRefuse = (state: PlacementState, ask: RoadsAskDef) => {
  const refused = layRoads(state, ask);
  if (refused) {
    refuseSite(state, refused, `roads ask "${ask.id}" refused: ${refused.reason}`);
  }
};

/**
 * Whether the seed asks for a compound. Each ask draws from a stream of its own, so no other ask, added or removed,
 * changes the answer.
 */
const compoundDrawn = (seed: number, scenario: ComposedSiteDef, { id, chance }: CompoundAskDef): boolean =>
  chance === undefined || Rng.stream(seed, `site:${scenario.id}:ask:${id}:drawn`).next() < chance;

/** Places a compound ask, or refuses the site with what was placed before it. */
const placeCompoundOrRefuse = (state: PlacementState, ask: CompoundAskDef, occupied: OccupantSpot[]) => {
  const refused = placeCompound(state, ask, occupied);
  if (refused) {
    refuseSite(state, refused, `compound ask "${ask.id}" did not fit: ${refused.reason}`);
  }
};

/** Places every ask in authored order, each by its kind, refusing the site at the first that does not fit. */
const placeAsksInOrder = (state: PlacementState, occupants: OccupantSpot[]): FillRecord[] => {
  const fills: FillRecord[] = [];
  for (const ask of state.scenario.asks) {
    if (ask.kind === 'roads') {
      layRoadsOrRefuse(state, ask);
    } else if (ask.kind === 'fill') {
      fills.push(placeFill(state, ask, occupants));
    } else if (ask.kind === 'compound') {
      if (compoundDrawn(state.seed, state.scenario, ask)) {
        placeCompoundOrRefuse(state, ask, occupants);
      } else {
        state.absent.push(ask.id);
      }
    } else {
      placeAskOrRefuse(state, ask);
    }
  }
  return fills;
};

/** The ground around each fixed-spot ask that no landform reaches: its footprint and vehicles in every turn it may
 * take, grown by the relief's calm margin, so the ask always finds level ground at its spot. */
const calmRects = (seed: number, registry: Registry, scenario: ComposedSiteDef, margin: number): Rect[] =>
  placeAsks(scenario)
    .filter((ask) => ask.at)
    .map((ask) => {
      const chosen = askBuilding(seed, registry, scenario, ask);
      const outlines = TURNS.flatMap((rotation) => {
        const building: LayoutBuilding = { ...chosen, position: [ask.at![0], scenario.ground, ask.at![1]], rotation };
        return [
          buildingFootprint(registry, building),
          ...(ask.vehicles ?? []).map((vehicle) => parkedOutline(registry, parkedBeside(registry, building, vehicle))),
        ];
      });
      return grow(boundingRect(outlines), margin);
    });

/** The site's relief, drawn before any ask so every ask is levelled on it; none for a site that authors no relief. */
const drawRelief = (seed: number, registry: Registry, scenario: ComposedSiteDef): Relief => {
  const { relief } = scenario;
  if (!relief) {
    return { terrain: [], water: [], rows: [] };
  }
  const tuning = claimed(registry.siteGeneration, 'authoredSite');
  if (!tuning) {
    throw new Error('Missing authored site generation tuning');
  }
  return composeRelief(relief, {
    seed,
    id: scenario.id,
    bounds: scenario.bounds,
    ground: scenario.ground,
    calm: calmRects(seed, registry, scenario, relief.aroundFixedMetres),
    noiseMetres: tuning.topography.amplitudeMetres,
    blockMetres: TEMPLATE_BLOCK_SIZE,
  });
};

/** The player on the crest overlooking the nearest water, its height left to the shaped ground. */
const overlookPlayer = (
  scenario: ComposedSiteDef,
  relief: Relief,
  reservations: readonly SiteReservation[],
  profile: GroundProfile,
) => {
  const stand = overlookStand(relief, reservations, {
    land: grow(scenario.bounds, -(scenario.relief?.edgeMetres ?? 0)),
    profile,
    only: crestKindOf(scenario),
  });
  if (!stand) {
    throw new Error(`Composed site "${scenario.id}": its reservations leave no open land to stand an overlook on`);
  }
  return { position: [stand.at[0], scenario.ground, stand.at[1]] as [number, number, number], bearing: stand.bearing };
};

const sitePlayer = (state: PlacementState, relief: Relief): SiteLayoutDef['player'] => {
  const { seed, registry, scenario, buildings, placements, reservations, profile, compounds } = state;
  if (startsOnCrest(scenario)) {
    return overlookPlayer(scenario, relief, reservations, profile);
  }
  const startCompound = compounds.find(({ ask }) => ask === scenario.start.ask);
  return startCompound
    ? compoundStartPlayer(state, startCompound)
    : startPlayer({ seed, registry, scenario, buildings, start: placements.get(scenario.start.ask)! });
};

export const composeLayout = (
  seed: number,
  registry: Registry,
  scenario: ComposedSiteDef,
): {
  layout: SiteLayoutDef;
  reservations: SiteReservation[];
  anchors: Record<string, [number, number, number]>;
  eventRules: EventRuleDef[];
  composition: SiteComposition;
} => {
  const issues = composedSiteIssues(registry, scenario);
  if (issues.length > 0) {
    throw new Error(
      `Composed site "${scenario.id}": ${issues.map(([path, message]) => `${path}: ${message}`).join('; ')}`,
    );
  }
  const buildings: SiteLayoutDef['buildings'] = [];
  const origins: BuildingOrigin[] = [];
  const reservations: SiteReservation[] = [];
  const placements = new Map<string, LayoutBuilding>();
  const indices = new Map<string, number>();
  const pieceCache = new Map<string, CompiledTemplate>();
  const tracks: SiteLayoutDef['tracks'] = [];
  const vehicles: LayoutVehicle[] = [];
  const compounds: CompoundRecord[] = [];
  const paving: NonNullable<SiteLayoutDef['paving']> = [];
  const absent: string[] = [];
  const relief = drawRelief(seed, registry, scenario);
  for (const { row, reserved } of relief.water) {
    // Ids hold no colon, so no ask, anchor or link can share this name.
    reservations.push({ ask: `relief:${row}`, kind: 'water', ...reserved });
  }
  const state: PlacementState = {
    seed,
    registry,
    scenario,
    buildings,
    origins,
    reservations,
    placements,
    indices,
    pieceCache,
    tracks,
    vehicles,
    compounds,
    paving,
    absent,
    profile: groundIndex(
      { bounds: scenario.bounds, ground: scenario.ground, terrain: relief.terrain },
      [],
      CHUNK * TEMPLATE_BLOCK_SIZE,
    ).profile,
    lots: [],
    relief: relief.rows,
    terrain: relief.terrain,
    roads: [],
  };
  const occupants: OccupantSpot[] = [];
  const fills = placeAsksInOrder(state, occupants);
  const composed: SiteLayoutDef = {
    id: scenario.id,
    ...(scenario.attemptPolicy ? { attemptPolicy: scenario.attemptPolicy } : {}),
    lootContext: scenario.lootContext,
    ...(scenario.aftermathOdds ? { aftermathOdds: scenario.aftermathOdds } : {}),
    bounds: scenario.bounds,
    ground: scenario.ground,
    buildings,
    player: sitePlayer(state, relief),
    terrain: relief.terrain,
    ...(relief.water.length > 0 ? { water: relief.water.map(({ water }) => water) } : {}),
    actors: [],
    woodlands: scenario.woodlands,
    ...(scenario.cover ? { cover: scenario.cover } : {}),
    ...(scenario.knobs ? { knobs: scenario.knobs } : {}),
    tracks,
    ...(compounds.length > 0 ? { yards: compounds.map(({ rect }) => rect) } : {}),
    ...(paving.length > 0 ? { paving } : {}),
    ...(vehicles.length > 0 ? { vehicles } : {}),
  };
  const { layout, anchors } = settleOnGround({
    seed,
    registry,
    scenario,
    layout: composed,
    reservations,
    roads: state.roads,
    occupants,
  });
  const authored = scenario.eventRules.map((rule) => {
    const rng = Rng.stream(seed, `site:${scenario.id}:wave:${rule.id}`);
    return {
      ...rule,
      effects: rule.effects.map((effect) => {
        const ids = typeof effect.at === 'string' ? [effect.at] : effect.at;
        return { ...effect, at: [...anchors[ids[rng.int(0, ids.length - 1)]!]!] as [number, number, number] };
      }),
    };
  });
  const eventRules = [...authored, ...directedWaves(seed, scenario, anchors)];
  assertReleasesWithinBudget(scenario, eventRules);
  return {
    layout,
    reservations,
    anchors,
    eventRules,
    composition: {
      buildings: origins,
      compounds,
      absent,
      fills,
      anchors: scenario.anchors.map(({ id, kind }) => ({ id, kind, at: [...anchors[id]!] })),
      relief: relief.rows,
      roads: state.roads,
    },
  };
};
