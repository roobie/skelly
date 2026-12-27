/**
 * Drives that are saved at a moment a restore could get wrong: each states the whole situation it is named after, so a
 * drive that no longer gets there fails rather than saving something else.
 */

import { compareCodeUnits } from '@skelly/engine/packs';
import type { DriveInput, MotionStep } from '@skelly/engine/vehicles';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import type { RapierPortState } from '../src/vehicleMotion/rapierPort.ts';
import { DEFAULT_REACH, pieceKey, windowRange, windowTiles } from '../src/vehicleMotion/terrainColliders.ts';
import { type BlockWindow, patchOf, pieceColliders, type TerrainPatch } from '../src/vehicleMotion/terrainSurfaces.ts';
import { scale } from './snapshotTestSupport.ts';
import type { DrivableCar, Driven } from './vehicleRapierSupport.ts';
import { api, FLAT, GROUND_BLOCK, type Ground, handShiftedCars, sourceOf } from './vehicleTestSupport.ts';

/** Fixture ground that edits raise and dig a column at a time. */
export const editableGround = (base: Ground) => {
  const edits = new Map<string, number>();
  const source = sourceOf((x, z) => base(x, z) + (edits.get(`${x},${z}`) ?? 0));
  return {
    source,
    /** Moves the top of each column of `moved` by `blocks`. */
    edit: (moved: readonly (readonly [number, number])[], blocks: number) => {
      for (const [x, z] of moved) {
        edits.set(`${x},${z}`, (edits.get(`${x},${z}`) ?? 0) + blocks);
        const top = base(x, z);
        source.fire({ min: [x, top - 2, z], max: [x + 1, top + 4, z + 1] });
      }
    },
  };
};

export type EditableGround = ReturnType<typeof editableGround>;

/** The columns of a rectangle from (`x0`, `z0`), `width` along x and `length` along z. */
const columns = (x0: number, z0: number, width: number, length: number): [number, number][] =>
  Array.from({ length: width * length }, (_, i) => [x0 + (i % width), z0 + Math.floor(i / width)]);

/** What one moment of a drive is judged by when picking where to save it: what the last step left. */
export interface Moment {
  readonly tick: number;
  readonly driven: Driven;
  readonly last: MotionStep;
  readonly ground: EditableGround;
}

export interface Drive {
  readonly ground: Ground;
  /** The car driven, where the drive needs other than the fixture hatch. */
  readonly car?: () => DrivableCar;
  readonly input: (tick: number, car: DrivableCar) => Partial<DriveInput>;
  /** Changes the ground before the step of a tick, and so before a save taken then. */
  readonly act?: (tick: number, ground: EditableGround) => void;
  /** Whether to save before the step of this moment's tick; the first moment it holds is saved. */
  readonly saveAt: (moment: Moment) => boolean;
  /** How many steps the drive is compared over after the save. */
  readonly compareSteps: number;
}

/** The solver's state as a save would take it. */
const saved = (driven: Driven) => driven.port.snapshot() as RapierPortState;

/** The cells the shared voxel collider holds. */
const voxelData = (driven: Driven): [number, number, number][] => {
  const { data } = driven.port.world()!.getCollider(saved(driven).terrain.voxels).shape as unknown as {
    readonly data: Int32Array;
  };
  return Array.from({ length: data.length / 3 }, (_, i) => [data[3 * i]!, data[3 * i + 1]!, data[3 * i + 2]!]);
};

/**
 * The cells the voxel collider ends with, in one order. A cell left behind by a piece that was cleared wrongly stays for
 * good, out of the car's reach and so out of its trace.
 */
export const voxelCells = (driven: Driven): string[] =>
  voxelData(driven)
    .map((cell) => cell.join())
    .sort(compareCodeUnits);

const cellsOfPatch = ({ cells }: TerrainPatch): string =>
  Array.from({ length: cells.length / 3 }, (_, i) => cells.slice(3 * i, 3 * i + 3).join())
    .sort(compareCodeUnits)
    .join(';');

const cellsInBox = (all: readonly (readonly [number, number, number])[], { min, max }: BlockWindow): string =>
  all
    .filter((cell) => cell.every((at, axis) => at >= min[axis]! && at < max[axis]!))
    .map((cell) => cell.join())
    .sort(compareCodeUnits)
    .join(';');

const verticesOf = (shape: unknown): string => (shape as { readonly vertices: Float64Array }).vertices.join();

/** Each stale piece still in place: the ground it would be built from now, and whether its cells and ramps are that. */
const stalePieces = (driven: Driven, ground: EditableGround) => {
  const { pieces, stale } = saved(driven).terrain;
  const all = voxelData(driven);
  const world = driven.port.world()!;
  return pieces
    .filter(({ box }) => stale.includes(pieceKey(box)))
    .map(({ box, colliders }) => {
      const now = patchOf(ground.source, box);
      return {
        cellsCurrent: cellsInBox(all, box) === cellsOfPatch(now),
        rampsCurrent:
          colliders.map((handle) => verticesOf(world.getCollider(handle).shape)).join('|') ===
          pieceColliders(api, now)
            .map((desc) => verticesOf(desc.shape))
            .join('|'),
      };
    });
};

/** Whether a piece in place still has other cells than the ground. */
const cellsStale = (driven: Driven, ground: EditableGround): boolean =>
  stalePieces(driven, ground).some(({ cellsCurrent }) => !cellsCurrent);

/** Whether a stale piece's own cells are still the ground's, so that only its ramps are out of date. */
const rampsAloneStale = (driven: Driven, ground: EditableGround): boolean =>
  stalePieces(driven, ground).some(({ cellsCurrent, rampsCurrent }) => cellsCurrent && !rampsCurrent);

/** Whether a piece in place holds ground above the flat fixture's own, as only a piece built since a raise does. */
const showsRaise = (driven: Driven): boolean => voxelData(driven).some(([, y]) => y > GROUND_BLOCK);

/** Whether the next step's window drops an installed piece that holds voxel cells. */
const aboutToDropCells = ({ driven, last, ground }: Moment): boolean => {
  const range = windowRange(ground.source, last.pose.position, DEFAULT_REACH);
  const wanted = new Set(windowTiles(ground.source, range).map(pieceKey));
  const all = voxelData(driven);
  return saved(driven).terrain.pieces.some(({ box }) => !wanted.has(pieceKey(box)) && cellsInBox(all, box) !== '');
};

const blockOf = (metres: number): number => Math.floor(metres / scale.blockSize);

/** Ground that falls two blocks past `z`, a ledge the arcade model will still drive over. */
const ledgeAt =
  (edge: number): Ground =>
  (_x, z) =>
    GROUND_BLOCK - (z >= edge ? 2 : 0);

/** A one-in-six climb ahead of the start and fall behind it. */
const SLOPE: Ground = (_x, z) => GROUND_BLOCK + Math.floor(z / 6);

const topGearOf = ({ model }: DrivableCar): number => model.drive!.gearbox!.ratios.length;

const FULL_THROTTLE: Partial<DriveInput> = { throttle: 1 };
const seconds = (count: number): number => Math.round(count / STEP_SECONDS);

/** How fast the car moves across its own nose, along the ground. */
const sidewaysSpeed = ({ pose: { rotation }, velocity }: MotionStep): number => {
  const { x, y, z, w } = rotation;
  return Math.abs(
    velocity.x * (1 - 2 * (y * y + z * z)) + velocity.y * 2 * (x * y + z * w) + velocity.z * 2 * (x * z - y * w),
  );
};

const airborne = ({ wheels }: MotionStep): boolean => wheels.length > 0 && wheels.every(({ inContact }) => !inContact);

/**
 * Below this speed along the ground the car counts as standing still: the arcade model's hold lets a car on a grade
 * down a few centimetres a second. It is read along the ground because a held car's body still reads the fall one step
 * of gravity gives it.
 */
const STILL = 0.05;

/** Whether the car stands on its wheels, and under the raycast model on a tyre its hold has let creep. */
const held = ({ driven, last: { velocity, wheels } }: Moment): boolean => {
  if (Math.hypot(velocity.x, velocity.z) >= STILL || !wheels.every(({ inContact }) => inContact)) {
    return false;
  }
  const { contact } = saved(driven);
  return (
    contact.model !== 'raycast' ||
    (contact.wheels.every(({ load }) => load > 0) &&
      contact.wheels.some(({ creep }) => creep.along !== 0 || creep.across !== 0))
  );
};

/** Speeds up and then steers gently, so a step the contact model skips still has a steer to show. */
const cornering = (tick: number): Partial<DriveInput> => ({ throttle: 0.7, steer: tick > seconds(1) ? 0.15 : 0 });

/** The row of columns a car from the start reaches, at the first row of a tile, so what eases up to it is the tile before. */
const RAISED_ROW = 32;
const EDIT_TICK = seconds(2);

export const DRIVES = {
  'a slide': {
    ground: FLAT,
    input: (tick) => (tick < seconds(3) ? FULL_THROTTLE : { steer: 1, handbrake: true }),
    saveAt: ({ last }) => sidewaysSpeed(last) > 2,
    compareSteps: seconds(1.5),
  },
  'a jump': {
    ground: ledgeAt(30),
    input: () => FULL_THROTTLE,
    saveAt: ({ tick, last }) => tick > seconds(1) && airborne(last),
    compareSteps: seconds(1.5),
  },
  'a loaded hold on a slope': {
    ground: SLOPE,
    input: () => ({ handbrake: true }),
    saveAt: (moment) => moment.tick >= seconds(2) && held(moment),
    compareSteps: seconds(1),
  },
  'a stalled engine in a high gear': {
    ground: FLAT,
    car: () => handShiftedCars()[0]!,
    input: (tick, car) => ({ throttle: 1, ...(tick === 0 && { shift: topGearOf(car) }) }),
    saveAt: ({ driven, last }) => last.reading?.stopped === true && last.reading.gear === topGearOf(driven.car),
    compareSteps: seconds(1),
  },
  'an edit not yet rebuilt': {
    ground: FLAT,
    input: cornering,
    // A trench across the car's path, and pieces all over the window, more than one step's work rebuilds.
    act: (tick, ground) => {
      if (tick === EDIT_TICK) {
        ground.edit(columns(-6, blockOf(9), 12, 3), -1);
        for (let z = -16; z < 40; z += 8) {
          ground.edit(
            [
              [-20, z],
              [19, z],
            ],
            1,
          );
        }
      }
    },
    saveAt: ({ tick, driven, ground }) => tick === EDIT_TICK && cellsStale(driven, ground) && !showsRaise(driven),
    compareSteps: seconds(1.5),
  },
  'an edit half rebuilt': {
    ground: FLAT,
    input: cornering,
    act: (tick, ground) => {
      if (tick === EDIT_TICK) {
        ground.edit(
          columns(-20, -16, 40, 56).filter(([x, z]) => x % 8 === 0 && z % 8 === 0),
          1,
        );
      }
    },
    saveAt: ({ tick, driven, ground }) => tick > EDIT_TICK && cellsStale(driven, ground) && showsRaise(driven),
    compareSteps: seconds(1),
  },
  'an edit of ramps alone': {
    ground: FLAT,
    input: () => ({ throttle: 0.6 }),
    // The raised row's ramps lie in the tile before it, whose own cells stay as they were. The row raised after the
    // save is one a restored world learns of only by watching its ground.
    act: (tick, ground) => {
      if (tick === EDIT_TICK) {
        ground.edit(columns(-8, RAISED_ROW, 16, 1), 1);
      }
      if (tick === EDIT_TICK + seconds(0.5)) {
        ground.edit(columns(-8, RAISED_ROW + 8, 16, 1), 1);
      }
    },
    saveAt: ({ tick, driven, ground }) => tick === EDIT_TICK && rampsAloneStale(driven, ground),
    compareSteps: seconds(2),
  },
  'a voxel piece about to leave': {
    ground: FLAT,
    input: () => FULL_THROTTLE,
    saveAt: (moment) => moment.tick > seconds(2) && aboutToDropCells(moment),
    compareSteps: seconds(1),
  },
} satisfies Record<string, Drive>;

export type DriveName = keyof typeof DRIVES;
