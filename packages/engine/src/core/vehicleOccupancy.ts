import { ChangeJournal } from './changeJournal.ts';
import type { Registry } from './content.ts';
import {
  boxRelation,
  type Contact,
  type ConvexPiece,
  levelAwayFrom,
  piecesOverlap,
  type RayHit,
  rayConvex,
  sweepBox,
  type TurnedBox,
  turnedBoxBounds,
} from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import type { SkyBlocker } from './skylight.ts';
import type { VehicleInstances } from './vehicleInstances.ts';
import { VehicleParts } from './vehicleParts.ts';
import {
  blockingBoxes,
  cellsOfBox,
  type HullId,
  type PlacedHull,
  type VehiclePartProjection,
} from './vehicleProjection.ts';

/** Derived physical cells from the same occupied fitting boxes as rendering and picking. */
export type VehicleObstructionChannel = 'sight' | 'light' | 'sound' | 'combat';

/** One cell a build blocks, and the largest share of the channel its parts stop there. */
interface Claim {
  readonly at: Readonly<Vec3>;
  readonly strength: number;
}

interface OccupiedCell {
  /** Each build blocking the cell, with the share it stops there. */
  readonly owners: Map<number, number>;
  /** The largest share any owner stops. */
  strength: number;
}

/** One column of occupied cells by height, and its blocker runs until a cell in it changes. */
interface OccupiedColumn {
  readonly x: number;
  readonly z: number;
  readonly cells: Map<number, OccupiedCell>;
  runs: readonly SkyBlocker[] | undefined;
}

const NO_CLAIMS: readonly Claim[] = [];

/** The first piece a box moving through a displacement meets. */
export interface HullHit extends Contact {
  readonly id: HullId;
  /** The piece's faces are too steep to stand on. */
  readonly steep: boolean;
  /** The level direction from the piece's middle to the box: the way off a piece whose top lies flat. */
  readonly away: Vec3;
}

/** What moving a box does against the pieces of standing builds. */
export interface HullSweep {
  /** The earliest contact; of the pieces first met together, the first in `VehicleParts.hullsNear` order. */
  readonly hit: HullHit | undefined;
  /** The pieces the box strictly overlaps where it starts, which have no first contact. */
  readonly penetrating: readonly HullId[];
}

/** The nearest piece a ray enters. */
export interface HullRayHit extends RayHit {
  readonly id: HullId;
}

const growBounds = (
  a: { min: Readonly<Vec3>; max: Readonly<Vec3> },
  b: { min: Readonly<Vec3>; max: Readonly<Vec3> },
) => ({
  min: a.min.map((value, axis) => Math.min(value, b.min[axis]!)) as Vec3,
  max: a.max.map((value, axis) => Math.max(value, b.max[axis]!)) as Vec3,
});

/**
 * The cells standing builds block on one channel, kept per build. The collection's journal
 * (`VehicleInstances.changesSince`) names the builds that changed, and only those are rasterized again, from the
 * shared per-build projection (`VehicleParts`), so a door on one car or a build coming to stand leaves every other
 * build's cells as they were.
 */
export class VehicleOccupancy {
  private static readonly owners = new WeakMap<
    VehicleInstances,
    Map<number, Map<VehicleObstructionChannel | undefined, VehicleOccupancy>>
  >();

  /** Every standing build's claimed cells; a standing build none of whose parts stop the channel claims none. */
  private readonly claims = new Map<number, readonly Claim[]>();
  /** Occupied columns by x, then z. */
  private readonly columns = new Map<number, Map<number, OccupiedColumn>>();
  /** The columns in x, then z order, until a column comes or goes. */
  private ordered: OccupiedColumn[] | undefined;
  /** The builds whose claims changed, each step of `version`. */
  private readonly journal = new ChangeJournal<number>();
  private seen = -1;
  private runs: { version: number; boxes: readonly SkyBlocker[] } = { version: -1, boxes: [] };

  private readonly registry: Registry;
  private readonly vehicles: VehicleInstances;
  private readonly blockSize: number;
  private readonly channel: VehicleObstructionChannel | undefined;
  private readonly parts: VehicleParts;

  private constructor(
    registry: Registry,
    vehicles: VehicleInstances,
    blockSize: number,
    channel: VehicleObstructionChannel | undefined,
  ) {
    this.registry = registry;
    this.vehicles = vehicles;
    this.blockSize = blockSize;
    this.channel = channel;
    this.parts = VehicleParts.of(registry, vehicles, blockSize);
  }

  /**
   * The one occupancy of a collection at a scale on a channel, none for the physical body, so every reader of a
   * channel shares its cells rather than each rasterizing the builds again.
   */
  static of(
    registry: Registry,
    vehicles: VehicleInstances,
    blockSize: number,
    channel?: VehicleObstructionChannel,
  ): VehicleOccupancy {
    let scales = VehicleOccupancy.owners.get(vehicles);
    if (!scales) {
      scales = new Map();
      VehicleOccupancy.owners.set(vehicles, scales);
    }
    let channels = scales.get(blockSize);
    if (!channels) {
      channels = new Map();
      scales.set(blockSize, channels);
    }
    let occupancy = channels.get(channel);
    if (!occupancy) {
      occupancy = new VehicleOccupancy(registry, vehicles, blockSize, channel);
      channels.set(channel, occupancy);
    } else if (occupancy.registry !== registry) {
      throw new Error('A vehicle collection is projected with one registry');
    }
    return occupancy;
  }

  /**
   * Goes up when a standing build changes, or a build comes to stand or leaves: what any channel blocks may then
   * differ, whatever this channel's share. A moving build's step leaves it, since such a build blocks nothing,
   * unless this occupancy fell behind the collection's journal: then it rebuilds every build and goes up.
   */
  get version(): number {
    this.refresh();
    return this.journal.stamp;
  }

  /**
   * The builds whose cells may have changed since `version` had the given value, repeats included; undefined when
   * the journal no longer reaches back that far, so the reader must look at every build.
   */
  changesSince(version: number): readonly number[] | undefined {
    this.refresh();
    return this.journal.since(version);
  }

  /** The cells build `vehicleId` blocks on this channel; none for a build that does not stand. */
  cellsOf(vehicleId: number): readonly Readonly<Vec3>[] {
    this.refresh();
    return (this.claims.get(vehicleId) ?? NO_CLAIMS).map(({ at }) => at);
  }

  isSolid(x: number, y: number, z: number): boolean {
    return this.cellAt(x, y, z) !== undefined;
  }

  /** Solid because of some vehicle other than this one, so a car's own body can be ignored without ignoring its neighbours. */
  isSolidExcept(vehicleId: number, x: number, y: number, z: number): boolean {
    const owners = this.cellAt(x, y, z)?.owners;
    return owners !== undefined && [...owners.keys()].some((owner) => owner !== vehicleId);
  }

  /** Solid because of this vehicle, whatever else shares the cell. */
  isSolidFor(vehicleId: number, x: number, y: number, z: number): boolean {
    return this.cellAt(x, y, z)?.owners.has(vehicleId) ?? false;
  }

  /** The part blocking a cell on this channel, of the lowest build id when builds share it. */
  partAt(x: number, y: number, z: number): VehiclePartProjection | undefined {
    const owners = this.cellAt(x, y, z)?.owners;
    if (!owners) {
      return undefined;
    }
    const cell: Vec3 = [x, y, z];
    for (const vehicleId of [...owners.keys()].sort((a, b) => a - b)) {
      const part = this.parts
        .partsOf(vehicleId)
        .find(
          (candidate) =>
            this.shareOf(candidate) > 0 &&
            blockingBoxes(candidate).some((box) =>
              cell.every(
                (value, axis) =>
                  value >= Math.floor(box.min[axis]! / this.blockSize) &&
                  value < Math.ceil(box.max[axis]! / this.blockSize),
              ),
            ),
        );
      if (part) {
        return part;
      }
    }
    return undefined;
  }

  /**
   * Moves a box through a displacement against the convex pieces of the builds that stand, in metres. Pieces are
   * physical, so only the occupancy of no channel answers; a build that moves blocks nothing.
   */
  sweepHulls(box: TurnedBox, displacement: Readonly<Vec3>, except?: number): HullSweep {
    const end = { ...box, centre: box.centre.map((value, axis) => value + displacement[axis]!) as Vec3 };
    const { min, max } = growBounds(turnedBoxBounds(box), turnedBoxBounds(end));
    let hit: HullHit | undefined;
    const penetrating: HullId[] = [];
    for (const { id, piece } of this.standingHulls(min, max, except)) {
      const outcome = sweepBox(box, displacement, piece);
      if (outcome.kind === 'penetrating') {
        penetrating.push(id);
      } else if (outcome.kind === 'hit' && (hit === undefined || outcome.fraction < hit.fraction)) {
        hit = {
          id,
          fraction: outcome.fraction,
          normal: outcome.normal,
          feature: outcome.feature,
          steep: piece.steep,
          away: levelAwayFrom(piece, box.centre),
        };
      }
    }
    return { hit, penetrating };
  }

  /** Whether a standing build but `except` has a convex piece strictly overlapping `piece`, as a swinging part's. */
  piecesOverlap(piece: ConvexPiece, except?: number, margin = 0): boolean {
    const low = piece.bounds.min.map((value) => value - margin) as Vec3;
    const high = piece.bounds.max.map((value) => value + margin) as Vec3;
    return this.standingHulls(low, high, except).some((held) => piecesOverlap(held.piece, piece, margin));
  }

  /**
   * The convex pieces of every build but `except` that may reach into the box between two corners, in metres, the
   * passable ones included: what a part swung through one would be left inside it.
   */
  hullsWithin(low: Readonly<Vec3>, high: Readonly<Vec3>, except: number): ConvexPiece[] {
    const passable = [...this.vehicles.records].flatMap(([id]) =>
      id === except || this.vehicles.stands(id) ? [] : this.parts.hullsOf(id),
    );
    return [...this.standingHulls(low, high, except).map(({ piece }) => piece), ...passable];
  }

  /**
   * The convex pieces of standing builds a box strictly overlaps, as `sweepHulls` orders them; touching is not overlap.
   * A build named in `except` is not asked, as a seat's own build is not what stands between it and the ground.
   */
  overlappingHulls(box: TurnedBox, except?: number): HullId[] {
    return this.overlapping(box, except).map(({ id }) => id);
  }

  /** The pieces `overlappingHulls` names, themselves: the same objects while the builds stand as they are. */
  overlappingPieces(box: TurnedBox, except?: number): ConvexPiece[] {
    return this.overlapping(box, except).map(({ piece }) => piece);
  }

  /**
   * Whether the box strictly overlaps a piece of any build where it is now. Unlike a body, what shuts must also heed
   * the moving and passable builds: it would be left through them.
   */
  anyBuildOverlaps(box: TurnedBox): boolean {
    return (
      this.overlapping(box).length > 0 ||
      [...this.vehicles.records].some(
        ([id]) =>
          !this.vehicles.stands(id) &&
          this.parts.hullsOf(id).some((piece) => boxRelation(box, piece) === 'penetrating'),
      )
    );
  }

  private overlapping(box: TurnedBox, except?: number): PlacedHull[] {
    const { min, max } = turnedBoxBounds(box);
    return this.standingHulls(min, max, except).filter(({ piece }) => boxRelation(box, piece) === 'penetrating');
  }

  /**
   * The nearest convex piece of a standing build that a ray enters within `reach` of its direction's length, in
   * metres. A ray that starts inside a piece hits it at once with no normal. The reach must be finite: the index is
   * asked for the columns of the box around the ray, and an unbounded ray has no such box.
   */
  castRayAtHulls(
    origin: Readonly<Vec3>,
    direction: Readonly<Vec3>,
    reach: number,
    except?: number,
  ): HullRayHit | undefined {
    if (!Number.isFinite(reach)) {
      throw new RangeError('A ray at convex pieces needs a finite reach');
    }
    let nearest: HullRayHit | undefined;
    for (const { id, piece } of this.physical().hullsAlong(origin, direction, reach, except)) {
      const hit = rayConvex(origin, direction, piece, reach);
      if (hit && (nearest === undefined || hit.distance < nearest.distance)) {
        nearest = { ...hit, id };
      }
    }
    return nearest;
  }

  /** Whether any convex piece of a standing build has bounds meeting the box between two corners, in metres. */
  hasHullsNear(low: Readonly<Vec3>, high: Readonly<Vec3>, except?: number): boolean {
    return this.standingHulls(low, high, except).length > 0;
  }

  private standingHulls(low: Readonly<Vec3>, high: Readonly<Vec3>, except?: number): PlacedHull[] {
    return this.physical().hullsNear(low, high, except);
  }

  /** The projection pieces are asked of, which only the physical occupancy has a say over. */
  private physical(): VehicleParts {
    if (this.channel) {
      throw new Error(`Convex pieces are physical, not the ${this.channel} channel's`);
    }
    return this.parts;
  }

  /**
   * The occupied cells as vertical runs of one strength, one box per unbroken run in a column, in blocks; a run's
   * shade is the share of the channel its cells stop. Columns come in x, then z order and runs bottom up, so the
   * order follows from the occupied cells alone, never from the order the builds changed in.
   */
  boxes(): readonly SkyBlocker[] {
    const { version } = this;
    if (this.runs.version !== version) {
      this.ordered ??= [...this.columns.values()]
        .flatMap((zs) => [...zs.values()])
        .sort((a, b) => a.x - b.x || a.z - b.z);
      this.runs = { version, boxes: this.ordered.flatMap(columnRuns) };
    }
    return this.runs.boxes;
  }

  /**
   * How much of the channel a part and its kit stop: all of it with no channel, the part's content share or flag
   * otherwise. Obstruction is authored per vehicle part, and kit is cargo rather than a fitting, so it stops what the
   * part holding it does.
   */
  shareOf(part: VehiclePartProjection): number {
    return this.channel ? Number(this.registry.items.get(part.item.type)?.vehicle?.obstruction[this.channel] ?? 0) : 1;
  }

  private cellAt(x: number, y: number, z: number): OccupiedCell | undefined {
    this.refresh();
    return this.columns.get(x)?.get(z)?.cells.get(y);
  }

  private refresh(): void {
    const { revision } = this.vehicles;
    if (this.seen === revision) {
      return;
    }
    const changed = this.vehicles.changesSince(this.seen);
    if (changed) {
      for (const vehicleId of new Set(changed)) {
        const had = this.release(vehicleId);
        if (this.claim(vehicleId) || had) {
          this.journal.record(vehicleId, this.claims.size);
        }
      }
    } else {
      this.claims.clear();
      this.columns.clear();
      this.ordered = undefined;
      for (const [vehicleId] of this.vehicles.records) {
        this.claim(vehicleId);
      }
      this.journal.restart();
    }
    this.seen = revision;
  }

  /** Gives up the cells a build claimed; whether it had claimed any, standing. */
  private release(vehicleId: number): boolean {
    const claims = this.claims.get(vehicleId);
    if (!claims) {
      return false;
    }
    this.claims.delete(vehicleId);
    for (const {
      at: [x, y, z],
    } of claims) {
      const zs = this.columns.get(x)!;
      const column = zs.get(z)!;
      const cell = column.cells.get(y)!;
      cell.owners.delete(vehicleId);
      if (cell.owners.size === 0) {
        column.cells.delete(y);
      } else {
        cell.strength = Math.max(...cell.owners.values());
      }
      column.runs = undefined;
      if (column.cells.size === 0) {
        zs.delete(z);
        if (zs.size === 0) {
          this.columns.delete(x);
        }
        this.ordered = undefined;
      }
    }
    return true;
  }

  /** Claims the cells a build blocks where it stands; whether it stands. */
  private claim(vehicleId: number): boolean {
    if (!(this.vehicles.get(vehicleId) && this.vehicles.stands(vehicleId))) {
      return false;
    }
    const claims = this.claimsOf(vehicleId);
    this.claims.set(vehicleId, claims);
    for (const claim of claims) {
      this.place(vehicleId, claim);
    }
    return true;
  }

  /** Each cell a build's parts block, at the strongest share any of them claims there. */
  private claimsOf(vehicleId: number): Claim[] {
    const claimed = new Map<string, Claim>();
    for (const part of this.parts.partsOf(vehicleId)) {
      const strength = this.shareOf(part);
      if (strength <= 0) {
        continue;
      }
      for (const box of blockingBoxes(part)) {
        for (const at of cellsOfBox(box, this.blockSize)) {
          const key = at.join(',');
          if ((claimed.get(key)?.strength ?? 0) < strength) {
            claimed.set(key, { at, strength });
          }
        }
      }
    }
    return [...claimed.values()];
  }

  /** Adds one build's claim to its cell. */
  private place(vehicleId: number, { at: [x, y, z], strength }: Claim): void {
    let zs = this.columns.get(x);
    if (!zs) {
      zs = new Map();
      this.columns.set(x, zs);
    }
    let column = zs.get(z);
    if (!column) {
      column = { x, z, cells: new Map(), runs: undefined };
      zs.set(z, column);
      this.ordered = undefined;
    }
    const cell = column.cells.get(y);
    if (cell) {
      cell.owners.set(vehicleId, strength);
      cell.strength = Math.max(cell.strength, strength);
    } else {
      column.cells.set(y, { owners: new Map([[vehicleId, strength]]), strength });
    }
    column.runs = undefined;
  }
}

/** A column's runs, kept until its cells change. */
const columnRuns = (column: OccupiedColumn): readonly SkyBlocker[] => {
  column.runs ??= runsOf(column);
  return column.runs;
};

/** A column's cells as unbroken runs of one strength, bottom up. */
const runsOf = ({ x, z, cells }: OccupiedColumn): SkyBlocker[] => {
  const heights = [...cells].map(([y, { strength }]) => ({ y, strength })).sort((a, b) => a.y - b.y);
  const runs: SkyBlocker[] = [];
  let start = 0;
  for (let at = 1; at <= heights.length; at++) {
    const [previous, next] = [heights[at - 1]!, heights[at]];
    if (next?.y !== previous.y + 1 || next.strength !== previous.strength) {
      runs.push({ min: [x, heights[start]!.y, z], max: [x + 1, previous.y + 1, z + 1], shade: previous.strength });
      start = at;
    }
  }
  return runs;
};
