import { fieldTrace } from '../../feasibility/trace.ts';
import type { ParkedPlacement } from './carModel.ts';
import { CONTACT_MODEL_NAMES, type ContactModelName } from './contactModels.ts';
import type { DriveInput } from './driveInput.ts';
import type { CarPose } from './spikeWorld.ts';
import { RAMP_RUN_CELLS_RANGE, SURFACE_KINDS, type SurfaceKind } from './terrainSurfaces.ts';

/**
 * One recorded drive: the build that drove it, where it was set down, and the driver's input on every physics step
 * from then on. Input is kept per step, not per drawn frame, so a replay steps the same world through the same
 * input and lands on the same pose to the bit.
 */
export interface Lap {
  /** The build's placement key, so a replay drives the same build. */
  readonly car: string;
  readonly start: ParkedPlacement;
  readonly steps: readonly DriveInput[];
  /** What the recording ran on, and its final pose's trace hash, for telling whether a replay reproduced it. */
  readonly recorded: {
    readonly model: ContactModelName;
    readonly surface: SurfaceKind;
    /** The ramp run length in force, which shapes the ramps surface and so the drive. */
    readonly rampRunCells: number;
    readonly finish: string;
  };
}

/** A lap sets its car down this far above its start, so the car settles onto the ground instead of starting in it. */
export const LAP_LIFT_METRES = 0.2;

/** The final pose's trace hash: equal hashes mean equal bits in every position and rotation component. */
export const finishOf = (pose: CarPose): string =>
  fieldTrace(0, [
    ['position', { ...pose.position }],
    ['rotation', { ...pose.rotation }],
  ]).hash;

type StepRow = readonly [throttle: number, brake: number, steer: number, handbrake: 0 | 1, reverse: 0 | 1];

const rowOf = ({ throttle, brake, steer, handbrake, reverse }: DriveInput): StepRow => [
  throttle,
  brake,
  steer,
  handbrake ? 1 : 0,
  reverse ? 1 : 0,
];

/** A lap as JSON. Numbers round-trip exactly through JSON, so a loaded lap replays like the one recorded. */
export const lapJson = (lap: Lap): string => JSON.stringify({ ...lap, steps: lap.steps.map(rowOf) });

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isFlag = (value: unknown): value is 0 | 1 => value === 0 || value === 1;
const isModel = (value: unknown): value is ContactModelName =>
  (CONTACT_MODEL_NAMES as readonly unknown[]).includes(value);
const isRunLength = (value: unknown): value is number =>
  Number.isInteger(value) &&
  (value as number) >= RAMP_RUN_CELLS_RANGE.min &&
  (value as number) <= RAMP_RUN_CELLS_RANGE.max;
const isSurface = (value: unknown): value is SurfaceKind => (SURFACE_KINDS as readonly unknown[]).includes(value);

const stepOf = (row: unknown): DriveInput => {
  if (!(Array.isArray(row) && row.length === 5)) {
    throw new Error('A lap step is not five values');
  }
  const [throttle, brake, steer, handbrake, reverse] = row as unknown[];
  if (!(isNumber(throttle) && isNumber(brake) && isNumber(steer) && isFlag(handbrake) && isFlag(reverse))) {
    throw new Error('A lap step holds a value out of its kind');
  }
  return { throttle, brake, steer, handbrake: handbrake === 1, reverse: reverse === 1 };
};

/** Reads a lap written by `lapJson`, refusing anything that would not replay. */
export const parseLap = (text: string): Lap => {
  const data = JSON.parse(text) as Partial<Record<keyof Lap, unknown>>;
  const start = data.start as Partial<ParkedPlacement> | undefined;
  const recorded = data.recorded as Partial<Lap['recorded']> | undefined;
  const position = start?.position;
  if (
    !(
      typeof data.car === 'string' &&
      Array.isArray(position) &&
      position.length === 3 &&
      position.every(isNumber) &&
      isNumber(start?.yaw) &&
      Array.isArray(data.steps) &&
      isModel(recorded?.model) &&
      isSurface(recorded.surface) &&
      isRunLength(recorded.rampRunCells) &&
      typeof recorded.finish === 'string'
    )
  ) {
    throw new Error('Not a drive spike lap');
  }
  return {
    car: data.car,
    start: { position: [position[0]!, position[1]!, position[2]!], yaw: start.yaw },
    steps: data.steps.map(stepOf),
    recorded: {
      model: recorded.model,
      surface: recorded.surface,
      rampRunCells: recorded.rampRunCells,
      finish: recorded.finish,
    },
  };
};

const STORAGE_KEY = 'skelly.drive-spike-lap';

export type LapStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Keeps the lap in the browser's storage; false when storage is unavailable or full. */
export const storeLap = (lap: Lap, storage?: LapStorage): boolean => {
  try {
    (storage ?? globalThis.localStorage).setItem(STORAGE_KEY, lapJson(lap));
    return true;
  } catch {
    return false;
  }
};

/** The lap kept by `storeLap`, or undefined when there is none or it no longer reads. */
export const storedLap = (storage?: LapStorage): Lap | undefined => {
  try {
    const text = (storage ?? globalThis.localStorage).getItem(STORAGE_KEY);
    return text === null ? undefined : parseLap(text);
  } catch {
    return undefined;
  }
};
