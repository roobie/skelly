import { compareCodeUnits } from '@skelly/engine/packs';
import { type DriveInput, IDLE_INPUT, type PowertrainState } from '@skelly/engine/vehicles';
import { CONTACT_MODELS, type ContactModelName } from '../src/debug/driveSpike/contactModels.ts';
import {
  DEFAULT_REACH,
  type SpikeSnapshot,
  type SpikeState,
  SpikeWorld,
  STEP_SECONDS,
} from '../src/debug/driveSpike/spikeWorld.ts';
import { pieceKey, windowRange, windowTiles } from '../src/debug/driveSpike/terrainColliders.ts';
import { patchOf, type RampPatch } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { fixtureHatch } from './driveSpikeFixtureCar.ts';
import { api, FLAT, GROUND_BLOCK, type Ground, sourceOf } from './driveSpikeSupport.ts';
import { scale } from './snapshotTestSupport.ts';

/** Fixture ground that edits raise and dig a column at a time. */
const editableGround = (base: Ground) => {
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
export const columns = (x0: number, z0: number, width: number, length: number): [number, number][] =>
  Array.from({ length: width * length }, (_, i) => [x0 + (i % width), z0 + Math.floor(i / width)]);

/** What one moment of a drive is judged by when picking where to save it. */
export interface Moment {
  readonly tick: number;
  readonly spike: SpikeWorld;
  readonly ground: EditableGround;
}

export interface Drive {
  readonly ground: Ground;
  readonly input: (tick: number) => Partial<DriveInput>;
  /** Changes the ground or the world before the step of a moment's tick, and so before a save taken then. */
  readonly act?: (moment: Moment) => void;
  /**
   * Whether to save before the step of this moment's tick; the first moment it holds is saved. It states the whole
   * situation the drive is named after, so a drive that no longer gets there fails rather than saving something else.
   */
  readonly saveAt: (moment: Moment) => boolean;
  /** How many steps the drive is compared over after the save. */
  readonly compareSteps: number;
}

/** A save is looked for no longer than this. */
const SEARCH_STEPS = 600;

const car = fixtureHatch(1200);

const start = (drive: Drive, model: ContactModelName) => {
  const ground = editableGround(drive.ground);
  const spike = new SpikeWorld({ api, source: ground.source, surface: 'ramps' });
  spike.addCar(car.model, car.placement, 0, CONTACT_MODELS[model]);
  return { ground, spike };
};

const stepOf = (drive: Drive, spike: SpikeWorld, tick: number): void => {
  spike.driveInput = { ...IDLE_INPUT, ...drive.input(tick) };
  spike.step();
};

/** What `read` finds in the solver as a save would take it, which the spike's own readings do not all show. */
const inSolver = <T>(
  spike: SpikeWorld,
  read: (world: InstanceType<typeof api.World>, saved: SpikeSnapshot) => T,
): T => {
  const saved = spike.snapshot()!;
  const world = api.World.restoreSnapshot(saved.solver);
  const found = read(world, saved);
  world.free();
  return found;
};

/**
 * Every number the drive shows or keeps after a step. How far a wheel has turned is left out: it is only drawn, and a
 * save does not keep it.
 */
const traceOf = (spike: SpikeWorld) => {
  const { plan: _plan, ...powertrain } = { ...(spike.powertrain as unknown as Record<string, unknown>) };
  return {
    pose: spike.carPose(),
    appliedSteer: spike.appliedSteer,
    speedometer: spike.speedometerSpeed(),
    wheels: spike.wheelPoses().map(({ spinRadians: _drawn, ...wheel }) => wheel),
    reading: spike.driveReading(),
    powertrain,
    kept: spike.state(),
  };
};

/**
 * The cells the shared voxel collider ends with, in one order. A cell left behind by a piece that was cleared wrongly
 * stays for good, out of the car's reach and so out of its trace.
 */
const voxelCells = (spike: SpikeWorld): string[] =>
  inSolver(spike, (world, { terrain }) => {
    const { data } = world.getCollider(terrain.voxels).shape as unknown as { readonly data: Int32Array };
    return Array.from({ length: data.length / 3 }, (_, i) => data.slice(3 * i, 3 * i + 3).join()).sort(
      compareCodeUnits,
    );
  });

export interface Trace {
  readonly steps: readonly ReturnType<typeof traceOf>[];
  readonly voxelCellsAtEnd: readonly string[];
}

export interface Saved {
  readonly snapshot: SpikeSnapshot;
  readonly tick: number;
}

/** The drive that goes on: saved where `drive` asks, and traced from there on. */
export const driveOn = (drive: Drive, model: ContactModelName): { saved: Saved; trace: Trace } => {
  const { ground, spike } = start(drive, model);
  let saved: Saved | undefined;
  const trace: ReturnType<typeof traceOf>[] = [];
  for (let tick = 0; trace.length < drive.compareSteps; tick++) {
    drive.act?.({ tick, spike, ground });
    if (!saved && drive.saveAt({ tick, spike, ground })) {
      saved = { snapshot: spike.snapshot()!, tick };
    }
    if (!saved && tick === SEARCH_STEPS) {
      throw new Error('The drive never reached the moment it saves at');
    }
    stepOf(drive, spike, tick);
    if (saved) {
      trace.push(traceOf(spike));
    }
  }
  const voxelCellsAtEnd = voxelCells(spike);
  spike.dispose();
  return { saved: saved!, trace: { steps: trace, voxelCellsAtEnd } };
};

/** A save as it comes back from disk: the plain data through JSON, and the solver's bytes as they are. */
const stored = ({ solver, ...state }: SpikeSnapshot): SpikeSnapshot => ({
  ...(JSON.parse(JSON.stringify(state)) as Omit<SpikeSnapshot, 'solver'>),
  solver: solver.slice(),
});

/**
 * The same drive from `saved` on, in a fresh world. The powertrain is made from its saved state, taken from a second
 * run of the drive up to the save.
 */
export const driveFrom = (
  drive: Drive,
  model: ContactModelName,
  { snapshot, tick: savedAt }: Saved,
): { restored: SpikeState; trace: Trace } => {
  const { ground, spike: before } = start(drive, model);
  for (let tick = 0; tick < savedAt; tick++) {
    drive.act?.({ tick, spike: before, ground });
    stepOf(drive, before, tick);
  }
  drive.act?.({ tick: savedAt, spike: before, ground });
  const powertrain: PowertrainState = JSON.parse(JSON.stringify(before.powertrain!.state()));
  before.dispose();
  const spike = new SpikeWorld({ api, source: ground.source, surface: 'ramps' });
  spike.restoreCar(car.model, stored(snapshot), CONTACT_MODELS[model], powertrain);
  const restored = spike.state()!;
  const trace: ReturnType<typeof traceOf>[] = [];
  for (let tick = savedAt; trace.length < drive.compareSteps; tick++) {
    if (tick > savedAt) {
      drive.act?.({ tick, spike, ground });
    }
    stepOf(drive, spike, tick);
    trace.push(traceOf(spike));
  }
  const voxelCellsAtEnd = voxelCells(spike);
  spike.dispose();
  return { restored, trace: { steps: trace, voxelCellsAtEnd } };
};

/** The first value in which `actual` differs from `expected`, bit for bit, by its path; none when they are the same. */
export const firstDifference = (expected: unknown, actual: unknown, path = 'step'): string | undefined => {
  if (Object.is(expected, actual)) {
    return undefined;
  }
  if (typeof expected !== 'object' || typeof actual !== 'object' || expected === null || actual === null) {
    return `${path}: ${String(expected)} became ${String(actual)}`;
  }
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const key of keys) {
    const found = firstDifference(
      (expected as Record<string, unknown>)[key],
      (actual as Record<string, unknown>)[key],
      `${path}.${key}`,
    );
    if (found) {
      return found;
    }
  }
  return undefined;
};

const FULL_THROTTLE: Partial<DriveInput> = { throttle: 1 };
const seconds = (count: number): number => Math.round(count / STEP_SECONDS);

const speedOf = (spike: SpikeWorld): number => spike.carPose()!.speed;

/** How fast the car moves across its own nose, along the ground. */
const sidewaysSpeed = (spike: SpikeWorld): number => {
  const { rotation, velocity } = spike.carPose()!;
  const { x, y, z, w } = rotation;
  return Math.abs(
    velocity.x * (1 - 2 * (y * y + z * z)) + velocity.y * 2 * (x * y + z * w) + velocity.z * 2 * (x * z - y * w),
  );
};

const airborne = (spike: SpikeWorld): boolean =>
  spike.wheelPoses().length > 0 && spike.wheelPoses().every(({ inContact }) => !inContact);

/**
 * Below this speed along the ground the car counts as standing still: the arcade model's hold lets a car on a grade
 * down a few centimetres a second. It is read along the ground because a held car's body still reads the fall one step
 * of gravity gives it.
 */
const STILL = 0.05;

/** Whether the car stands on its wheels, and under the raycast model on a tyre its hold has let creep. */
const held = (spike: SpikeWorld): boolean => {
  const { contact } = spike.state()!;
  const { velocity } = spike.carPose()!;
  return (
    Math.hypot(velocity.x, velocity.z) < STILL &&
    spike.wheelPoses().every(({ inContact }) => inContact) &&
    (contact.model !== 'raycast' ||
      (contact.wheels.every(({ load }) => load > 0) &&
        contact.wheels.some(({ creep }) => creep.along !== 0 || creep.across !== 0)))
  );
};

const asleep = (spike: SpikeWorld): boolean =>
  inSolver(spike, (world, { body }) => world.getRigidBody(body).isSleeping());

/**
 * Whether `differs` holds for a stale piece in place, as it was `built` and as the ground would have it `now`. Being
 * stale is not enough: a piece is that as soon as an edit comes near it, even one that leaves its shape as it was.
 */
const someStale = (
  spike: SpikeWorld,
  ground: EditableGround,
  differs: (built: RampPatch, now: RampPatch) => boolean,
): boolean => {
  const { pieces, stale } = spike.state()!.terrain;
  const patches = spike.terrainPatches();
  return pieces.some(({ kind, box }, i) => {
    const built = patches[i]!;
    const now = patchOf(kind, ground.source, box);
    return stale.includes(pieceKey(kind, box)) && built.kind === 'ramps' && now.kind === 'ramps' && differs(built, now);
  });
};

const sameCells = (built: RampPatch, now: RampPatch): boolean => built.cells.join() === now.cells.join();

/** Whether a piece in place still has other cells than the ground. */
const cellsStale = (spike: SpikeWorld, ground: EditableGround): boolean =>
  someStale(spike, ground, (built, now) => !sameCells(built, now));

/** Whether a piece in place holds ground above the flat fixture's own, as only a piece built since a raise does. */
const showsRaise = (spike: SpikeWorld): boolean =>
  spike
    .terrainPatches()
    .some((patch) => patch.kind !== 'heightfield' && patch.cells.some((at, i) => i % 3 === 1 && at > GROUND_BLOCK));

/** Whether a stale piece's own cells are still the ground's, so that only its ramps are out of date. */
const rampsAloneStale = (spike: SpikeWorld, ground: EditableGround): boolean =>
  someStale(spike, ground, (built, now) => sameCells(built, now) && built.ramps.join() !== now.ramps.join());

/** Whether the next step's window drops an installed piece that holds voxel cells. */
const aboutToDropCells = (spike: SpikeWorld, ground: EditableGround): boolean => {
  const patches = spike.terrainPatches();
  const range = windowRange(ground.source, spike.carPose()!.position, DEFAULT_REACH);
  const wanted = new Set(windowTiles(spike.surface, ground.source, range).map((box) => JSON.stringify(box)));
  return spike.state()!.terrain.pieces.some(({ box }, i) => {
    const patch = patches[i]!;
    return !wanted.has(JSON.stringify(box)) && patch.kind !== 'heightfield' && patch.cells.length > 0;
  });
};

const blockOf = (metres: number): number => Math.floor(metres / scale.blockSize);

/** Ground that falls two blocks past `z`, a ledge the arcade model will still drive over. */
const ledgeAt =
  (edge: number): Ground =>
  (_x, z) =>
    GROUND_BLOCK - (z >= edge ? 2 : 0);

/** A one-in-six climb ahead of the start and fall behind it. */
const SLOPE: Ground = (_x, z) => GROUND_BLOCK + Math.floor(z / 6);

/** Speeds up and then steers gently, so a step the contact model skips still has a steer to show. */
const cornering = (tick: number): Partial<DriveInput> => ({ throttle: 0.7, steer: tick > seconds(1) ? 0.15 : 0 });

/** The row of columns a car from the start reaches, at the first row of a tile, so what eases up to it is the tile before. */
const RAISED_ROW = 32;
const EDIT_TICK = seconds(2);
const SWITCH_TICK = seconds(1.5);

export const DRIVES = {
  'a slide': {
    ground: FLAT,
    input: (tick) => (tick < seconds(3) ? FULL_THROTTLE : { steer: 1, handbrake: true }),
    saveAt: ({ spike }) => sidewaysSpeed(spike) > 2,
    compareSteps: seconds(1.5),
  },
  'a jump': {
    ground: ledgeAt(30),
    input: () => FULL_THROTTLE,
    saveAt: ({ tick, spike }) => tick > seconds(1) && airborne(spike),
    compareSteps: seconds(1.5),
  },
  'a hold on a slope': {
    ground: SLOPE,
    input: () => ({ handbrake: true }),
    saveAt: ({ tick, spike }) => tick >= seconds(2) && held(spike),
    compareSteps: seconds(1),
  },
  'a car asleep': {
    ground: FLAT,
    input: (tick) => (tick > seconds(6) ? FULL_THROTTLE : {}),
    saveAt: ({ tick, spike }) => tick > seconds(1) && speedOf(spike) === 0 && asleep(spike),
    compareSteps: seconds(4),
  },
  'an edit not yet rebuilt': {
    ground: FLAT,
    input: cornering,
    // A trench across the car's path, and pieces all over the window, more than one step's work rebuilds.
    act: ({ tick, ground }) => {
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
    saveAt: ({ tick, spike, ground }) => tick === EDIT_TICK && cellsStale(spike, ground) && !showsRaise(spike),
    compareSteps: seconds(1.5),
  },
  'an edit half rebuilt': {
    ground: FLAT,
    input: cornering,
    act: ({ tick, ground }) => {
      if (tick === EDIT_TICK) {
        ground.edit(
          columns(-20, -16, 40, 56).filter(([x, z]) => x % 8 === 0 && z % 8 === 0),
          1,
        );
      }
    },
    saveAt: ({ tick, spike, ground }) => tick > EDIT_TICK && cellsStale(spike, ground) && showsRaise(spike),
    compareSteps: seconds(1),
  },
  'an edit of ramps alone': {
    ground: FLAT,
    input: () => ({ throttle: 0.6 }),
    // The raised row's ramps lie in the tile before it, whose own cells stay as they were. The row raised after the
    // save is one a restored world learns of only by watching its ground.
    act: ({ tick, ground }) => {
      if (tick === EDIT_TICK) {
        ground.edit(columns(-8, RAISED_ROW, 16, 1), 1);
      }
      if (tick === EDIT_TICK + seconds(0.5)) {
        ground.edit(columns(-8, RAISED_ROW + 8, 16, 1), 1);
      }
    },
    saveAt: ({ tick, spike, ground }) => tick === EDIT_TICK && rampsAloneStale(spike, ground),
    compareSteps: seconds(2),
  },
  'a piece about to leave': {
    ground: FLAT,
    input: () => FULL_THROTTLE,
    saveAt: ({ tick, spike, ground }) => tick > seconds(2) && aboutToDropCells(spike, ground),
    compareSteps: seconds(1),
  },
  'a change of surface': {
    ground: FLAT,
    input: cornering,
    act: ({ tick, spike }) => {
      if (tick === SWITCH_TICK) {
        spike.setSurface('voxels');
      }
    },
    // Saved with every piece in place built as the new surface, which the restoring world was not made with.
    saveAt: ({ tick, spike }) =>
      tick > SWITCH_TICK && spike.state()!.terrain.pieces.every(({ kind }) => kind === 'voxels'),
    compareSteps: seconds(1),
  },
} satisfies Record<string, Drive>;

export type DriveName = keyof typeof DRIVES;
