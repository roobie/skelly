import type { ModelBox } from '@skelly/thing-core/schema';
import { boxColumns, ColumnIndex } from './columnIndex.ts';
import type { Registry } from './content.ts';
import { type ConvexPiece, rayConvex } from './convexQuery.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import type { VehicleInstances } from './vehicleInstances.ts';
import {
  blockingBoxes,
  blockingHulls,
  hullRunsOf,
  type PlacedHull,
  projectBuild,
  type VehiclePartProjection,
} from './vehicleProjection.ts';

/**
 * One build's occupied parts where it is, the boxes they and their kit block with, and the bounds holding every box
 * that blocks or is aimed at, in world metres; likewise, made when first asked for, a box holding its convex pieces,
 * the runs of them and the pieces themselves. A shipped vehicle bakes thousands, of which a query prepares only the
 * runs it comes near, and a carried one is projected every step, while the cell projections read only its boxes.
 */
interface ProjectedBuild {
  readonly parts: readonly VehiclePartProjection[];
  readonly boxes: readonly ModelBox[];
  /** Absent for a build with no box, which nothing can touch or aim at. */
  readonly bounds: ModelBox | undefined;
  /**
   * A box holding every piece, grown by `PRUNE_MARGIN` against rounding; absent for a build without pieces, which only
   * its boxes make solid. Pieces may reach past the boxes, so this is not `bounds`.
   */
  readonly pieceBounds: () => ModelBox | undefined;
  /** Its pieces in the order `hullsNear` answers them, run by run. */
  readonly runs: () => readonly PieceRun[];
  /** Every piece, prepared. */
  readonly hulls: () => readonly ConvexPiece[];
}

const NO_PARTS: readonly VehiclePartProjection[] = [];
const NO_BOXES: readonly ModelBox[] = [];
const NO_HULLS: readonly ConvexPiece[] = [];

/** Metres every bound is grown by when a query prunes, so a piece touching the query is never pruned by rounding. */
const PRUNE_MARGIN = 1e-6;

const boundsOf = (boxes: readonly ModelBox[]): ModelBox | undefined =>
  boxes.length === 0
    ? undefined
    : {
        min: [0, 1, 2].map((axis) => Math.min(...boxes.map(({ min }) => min[axis]!))) as Vec3,
        max: [0, 1, 2].map((axis) => Math.max(...boxes.map(({ max }) => max[axis]!))) as Vec3,
      };

/** Written out axis by axis: a step asks this of every run of a build, several times over. */
const meets = ({ min, max }: ModelBox, low: Readonly<Vec3>, high: Readonly<Vec3>): boolean =>
  min[0] <= high[0] &&
  max[0] >= low[0] &&
  min[1] <= high[1] &&
  max[1] >= low[1] &&
  min[2] <= high[2] &&
  max[2] >= low[2];

/**
 * Whether the segment from `origin` to `reach` lengths of `direction` on touches a box grown by `PRUNE_MARGIN`. An axis
 * the direction does not move along bounds nothing but where the origin stands on it.
 */
const crosses = ({ min, max }: ModelBox, origin: Readonly<Vec3>, direction: Readonly<Vec3>, reach: number): boolean => {
  let enter = 0;
  let exit = reach;
  for (let axis = 0; axis < 3; axis++) {
    const low = min[axis]! - PRUNE_MARGIN - origin[axis]!;
    const high = max[axis]! + PRUNE_MARGIN - origin[axis]!;
    const step = direction[axis]!;
    if (step === 0) {
      if (low > 0 || high < 0) {
        return false;
      }
    } else {
      enter = Math.max(enter, (step > 0 ? low : high) / step);
      exit = Math.min(exit, (step > 0 ? high : low) / step);
    }
  }
  return enter <= exit;
};

const grown = ({ min, max }: ModelBox): ModelBox => ({
  min: min.map((value) => value - PRUNE_MARGIN) as Vec3,
  max: max.map((value) => value + PRUNE_MARGIN) as Vec3,
});

/** Pieces that follow each other in a build's order, prepared when first read, and a box holding them. */
interface PieceRun {
  readonly bounds: ModelBox;
  readonly placed: () => readonly PlacedHull[];
}

/** A part's runs as `blockingHulls` orders and names their pieces, each box grown by `PRUNE_MARGIN` against rounding. */
const runsOfPart = (part: VehiclePartProjection): PieceRun[] =>
  hullRunsOf(part).map(({ slot, first, bounds, hulls }) => {
    let placed: readonly PlacedHull[] | undefined;
    return {
      bounds: grown(bounds),
      placed: () => {
        placed ??= hulls().map((piece, index) => ({
          id: { vehicleId: part.vehicleId, fittingId: part.fittingId, slot, piece: first + index },
          piece,
        }));
        return placed;
      },
    };
  });

/**
 * Every build's occupied part projections where it is. A build is projected again only when the collection's
 * journal names it (`VehicleInstances.changesSince`), so a door on one car or a drive of another leaves the rest as
 * they were, and each build is filed by its bounds, so a bounded query asks only the builds near it. A build that does
 * not stand waits to be asked after by name or by bounds: a driven one changes every step, and the query of pieces that
 * every step makes has nothing to ask of it.
 */
export class VehicleParts {
  private static readonly owners = new WeakMap<VehicleInstances, Map<number, VehicleParts>>();

  private readonly builds = new Map<number, ProjectedBuild>();
  /** Each build with bounds, filed by them in blocks, as a query asks. */
  private readonly index = new ColumnIndex<number>([], (vehicleId) => {
    const { min, max } = this.builds.get(vehicleId)!.bounds!;
    return boxColumns(this.toBlocks(min), this.toBlocks(max), CHUNK);
  });
  /** Each build with convex pieces, filed by the box holding them. */
  private readonly hullIndex = new ColumnIndex<number>([], (vehicleId) => {
    const { min, max } = this.builds.get(vehicleId)!.pieceBounds()!;
    return boxColumns(this.toBlocks(min), this.toBlocks(max), CHUNK);
  });
  /** The standing builds projected since the pieces were last asked after, which `hullIndex` does not file yet. */
  private readonly unfiled = new Set<number>();
  /** The builds that do not stand and changed since they were last projected. */
  private readonly unprojected = new Set<number>();
  private seen = -1;

  private readonly registry: Registry;
  private readonly vehicles: VehicleInstances;
  private readonly blockSize: number;

  private constructor(registry: Registry, vehicles: VehicleInstances, blockSize: number) {
    this.registry = registry;
    this.vehicles = vehicles;
    this.blockSize = blockSize;
  }

  /**
   * The one projection of a collection at a scale, so reach, picking and the session share each build's projection
   * rather than each redoing it.
   */
  static of(registry: Registry, vehicles: VehicleInstances, blockSize: number): VehicleParts {
    let scales = VehicleParts.owners.get(vehicles);
    if (!scales) {
      scales = new Map();
      VehicleParts.owners.set(vehicles, scales);
    }
    let parts = scales.get(blockSize);
    if (!parts) {
      parts = new VehicleParts(registry, vehicles, blockSize);
      scales.set(blockSize, parts);
    } else if (parts.registry !== registry) {
      throw new Error('A vehicle collection is projected with one registry');
    }
    return parts;
  }

  /** One build's occupied parts where it is; none for an unknown build. */
  partsOf(vehicleId: number): readonly VehiclePartProjection[] {
    return this.buildOf(vehicleId)?.parts ?? NO_PARTS;
  }

  /** The boxes one build's parts and their kit block with, in world metres; none for an unknown build. */
  boxesOf(vehicleId: number): readonly ModelBox[] {
    return this.buildOf(vehicleId)?.boxes ?? NO_BOXES;
  }

  /** The convex pieces one build's parts and their kit block with, in world metres; none for an unknown build. */
  hullsOf(vehicleId: number): readonly ConvexPiece[] {
    return this.buildOf(vehicleId)?.hulls() ?? NO_HULLS;
  }

  /**
   * How far along the segment from `origin` to `reach` lengths of `direction` on, in world metres, the first piece of
   * one build stands across it, standing or not. A piece holding the origin, as the seat under a rider does, is not
   * across it.
   */
  pieceAlong(vehicleId: number, origin: Readonly<Vec3>, direction: Readonly<Vec3>, reach: number): number | undefined {
    let nearest: number | undefined;
    for (const run of this.buildOf(vehicleId)?.runs() ?? []) {
      if (crosses(run.bounds, origin, direction, nearest ?? reach)) {
        for (const { piece } of run.placed()) {
          const distance = rayConvex(origin, direction, piece, nearest ?? reach)?.distance;
          if (distance !== undefined && distance > 0) {
            nearest = distance;
          }
        }
      }
    }
    return nearest;
  }

  /** The builds whose bounds meet a box in world metres, by ascending id. */
  near(low: Readonly<Vec3>, high: Readonly<Vec3>): number[] {
    this.refresh();
    for (const vehicleId of this.unprojected) {
      this.project(vehicleId);
    }
    this.unprojected.clear();
    return [...new Set(this.index.across(boxColumns(this.toBlocks(low), this.toBlocks(high), CHUNK)))]
      .filter((vehicleId) => meets(this.builds.get(vehicleId)!.bounds!, low, high))
      .sort((a, b) => a - b);
  }

  /**
   * The convex pieces of standing builds whose bounds meet a box in world metres, by ascending build id and, within a
   * build, in its projection's order: each part's own pieces, then its kit's.
   */
  hullsNear(low: Readonly<Vec3>, high: Readonly<Vec3>, except?: number): PlacedHull[] {
    const [from, to] = [
      low.map((value) => value - PRUNE_MARGIN) as Vec3,
      high.map((value) => value + PRUNE_MARGIN) as Vec3,
    ];
    return this.piecesWhere(from, to, except, (box) => meets(box, from, to));
  }

  /**
   * As `hullsNear`, of the pieces whose bounds the segment from `origin` to `reach` lengths of `direction` on touches.
   * The box around a long slanted segment holds far more than the segment passes, so it only finds the candidates.
   */
  hullsAlong(origin: Readonly<Vec3>, direction: Readonly<Vec3>, reach: number, except?: number): PlacedHull[] {
    const end = origin.map((value, axis) => value + direction[axis]! * reach);
    return this.piecesWhere(
      origin.map((value, axis) => Math.min(value, end[axis]!) - PRUNE_MARGIN) as Vec3,
      origin.map((value, axis) => Math.max(value, end[axis]!) + PRUNE_MARGIN) as Vec3,
      except,
      (box) => crosses(box, origin, direction, reach),
    );
  }

  /**
   * The pieces of standing builds filed under the columns from `from` to `to` whose bounds `touches`. A build is pruned
   * by the box holding all its pieces, and then each run of them by its own, before any is prepared; each build is asked
   * once however many columns it is filed under.
   */
  private piecesWhere(
    from: Vec3,
    to: Vec3,
    except: number | undefined,
    touches: (box: ModelBox) => boolean,
  ): PlacedHull[] {
    this.refresh();
    this.fileHulls();
    return [...new Set(this.hullIndex.across(boxColumns(this.toBlocks(from), this.toBlocks(to), CHUNK)))]
      .filter((vehicleId) => vehicleId !== except)
      .sort((a, b) => a - b)
      .flatMap((vehicleId) => {
        const build = this.builds.get(vehicleId)!;
        const near: PlacedHull[] = [];
        if (!touches(build.pieceBounds()!)) {
          return near;
        }
        for (const run of build.runs()) {
          if (!touches(run.bounds)) {
            continue;
          }
          for (const placed of run.placed()) {
            if (touches(placed.piece.bounds)) {
              near.push(placed);
            }
          }
        }
        return near;
      });
  }

  private fileHulls(): void {
    for (const vehicleId of this.unfiled) {
      if (this.builds.get(vehicleId)?.pieceBounds()) {
        this.hullIndex.put(vehicleId);
      }
    }
    this.unfiled.clear();
  }

  private refresh(): void {
    const { revision } = this.vehicles;
    if (this.seen === revision) {
      return;
    }
    const changed = this.vehicles.changesSince(this.seen);
    if (!changed) {
      this.builds.clear();
      this.index.clear();
      this.hullIndex.clear();
      this.unfiled.clear();
      this.unprojected.clear();
    }
    for (const vehicleId of new Set(changed ?? [...this.vehicles.records].map(([id]) => id))) {
      this.builds.delete(vehicleId);
      this.index.remove(vehicleId);
      this.hullIndex.remove(vehicleId);
      this.unfiled.delete(vehicleId);
      if (this.vehicles.stands(vehicleId)) {
        this.unprojected.delete(vehicleId);
        this.project(vehicleId);
      } else {
        this.unprojected.add(vehicleId);
      }
    }
    this.seen = revision;
  }

  private buildOf(vehicleId: number): ProjectedBuild | undefined {
    this.refresh();
    if (this.unprojected.delete(vehicleId)) {
      this.project(vehicleId);
    }
    return this.builds.get(vehicleId);
  }

  private project(vehicleId: number): void {
    if (!this.vehicles.get(vehicleId)) {
      return;
    }
    const parts = projectBuild(this.registry, this.vehicles, this.blockSize, vehicleId);
    const boxes = parts.flatMap(blockingBoxes);
    // A look asks by these, and kit with no collision box is still aimed at (`StowedKitProjection.aimBoxes`). The wider
    // bounds change no other answer: what blocks and what is reached is measured box by box.
    const bounds = boundsOf([...boxes, ...parts.flatMap(({ stowed }) => stowed.flatMap((kit) => kit.aimBoxes))]);
    let hulls: readonly ConvexPiece[] | undefined;
    let runs: readonly PieceRun[] | undefined;
    let held: { readonly box: ModelBox | undefined } | undefined;
    this.builds.set(vehicleId, {
      parts,
      boxes,
      bounds,
      pieceBounds: () => {
        if (!held) {
          const box = boundsOf(parts.flatMap(({ pieceBounds }) => pieceBounds ?? []));
          held = { box: box && grown(box) };
        }
        return held.box;
      },
      runs: () => {
        runs ??= parts.flatMap(runsOfPart);
        return runs;
      },
      hulls: () => {
        hulls ??= parts.flatMap(blockingHulls).map(({ piece }) => piece);
        return hulls;
      },
    });
    if (bounds) {
      this.index.put(vehicleId);
    }
    // A build that does not stand blocks nobody, so its pieces are never filed. Coming to stand is journaled, which
    // projects it again.
    if (this.vehicles.stands(vehicleId)) {
      this.unfiled.add(vehicleId);
    }
  }

  private toBlocks(point: Readonly<Vec3>): Vec3 {
    return point.map((value) => value / this.blockSize) as Vec3;
  }
}
