import { canonicalJsonBytes, isPlainRecord, SHA256_HEX } from '../core/canonicalJson.ts';
import { SKIP_COMPRESSION } from '../core/compression.ts';
import { debugSpawnActorType, INPUT_ACTIONS, type InputContext, POINTER_ACTIONS } from '../core/inputActions.ts';
import {
  decodeSave,
  encodeSave,
  type SaveContentLookup,
  type SaveWorldIdentity,
  type SaveWorldOptions,
} from '../core/saveFormat.ts';
import type { SaveSnapshot } from '../core/saveState.ts';
import { PHYSICS_RATE } from '../core/time.ts';
import type { DriveKeys } from './driverControls.ts';
import type { MoveIntent } from './player.ts';
import { QUICKBAR_SLOTS } from './quickbar.ts';
import { isReplayActionPayload, REPLAY_PAYLOAD_KINDS, type ReplayActionPayload } from './replayCommands.ts';

// Recordings from older schemas don't resolve identically.
export const INPUT_REPLAY_SCHEMA_VERSION = 32;

export const withReplayExportGuard = <T>(hasOverrides: boolean, exportReplay: () => T): T => {
  if (hasOverrides) {
    throw new Error('Replay export is unavailable while debug firearm-handling overrides differ from content');
  }
  return exportReplay();
};
const INPUT_REPLAY_TICKS_PER_WINDOW = 60 * 60 * 2;
// Keep each render frame's bounded compressed ticks available so rollover cannot cut it in half.
const INPUT_REPLAY_TICKS_PER_FRAME = Math.ceil(SKIP_COMPRESSION.maxSimPerFrame * PHYSICS_RATE);
const INPUT_REPLAY_MAX_TICKS = INPUT_REPLAY_TICKS_PER_WINDOW * 2 + INPUT_REPLAY_TICKS_PER_FRAME;
const INPUT_REPLAY_ACTIONS_PER_WINDOW = 8192;
const INPUT_REPLAY_MAX_ACTIONS = INPUT_REPLAY_ACTIONS_PER_WINDOW * 2;
const INPUT_REPLAY_MAX_COLUMN_CHANGE_EVENTS_PER_WINDOW = 32_768;
const INPUT_REPLAY_MAX_GENERATED_COLUMNS = 4096;
const INPUT_REPLAY_MAX_COLUMN_CHANGE_EVENTS =
  INPUT_REPLAY_MAX_COLUMN_CHANGE_EVENTS_PER_WINDOW * 2 + INPUT_REPLAY_MAX_GENERATED_COLUMNS * 2;
const INPUT_REPLAY_MAX_ADVANCE_STEPS_PER_WINDOW = 16_384;
const INPUT_REPLAY_MAX_ADVANCE_STEPS = INPUT_REPLAY_MAX_ADVANCE_STEPS_PER_WINDOW * 2 + 4;
const ADVANCE_STEP_EPSILON = 1e-12;
export const INPUT_REPLAY_MAX_BYTES = 5 * 1024 * 1024;
const INPUT_REPLAY_MAX_ACTION_PAYLOAD_BYTES = 256 * 1024;

const MAGIC = 'SKELLY_REPLAY';
const PENDING_REPLAY_KEY = 'skelly.pending-replay';
// A screen records each command with its payload; a bound press of the same id records nothing (`commandRouter.ts`,
// `isPayloadBackedScreenAction`), so every payload kind requires its payload.
const REPLAY_PAYLOAD_ACTIONS = new Set<string>(REPLAY_PAYLOAD_KINDS);
const REPLAY_SEMANTIC_ACTIONS = [
  ...REPLAY_PAYLOAD_KINDS,
  'firearm.press-check',
  'firearm.shut-cover',
  'throw.stance.toggle',
  'item.drop',
  'hand.use-forward',
  ...Array.from({ length: QUICKBAR_SLOTS }, (_, index) => [
    `quickbar.tap.${index + 1}`,
    `quickbar.hold.${index + 1}`,
  ]).flat(),
] as const;
const ACTION_IDS = [
  ...new Set([
    ...INPUT_ACTIONS.flatMap((action) => action.commands.map((command) => command.id)),
    ...POINTER_ACTIONS.map((action) => action.id),
    ...REPLAY_SEMANTIC_ACTIONS,
  ]),
];
const ACTION_INDEX = new Map(ACTION_IDS.map((id, index) => [id, index]));
const isReplayAction = (action: string): boolean =>
  ACTION_INDEX.has(action) || debugSpawnActorType(action) !== undefined;
/** Whether loaded content holds an id; a recorder and the decoder of its recordings ask the same question. */
type ReplayContentLookup = SaveContentLookup;
// Derive contexts from the actions so adding a binding context cannot make recording throw.
const CONTEXTS: readonly InputContext[] = [...new Set(INPUT_ACTIONS.flatMap(({ contexts }) => contexts))];
const CONTEXT_INDEX = new Map(CONTEXTS.map((context, index) => [context, index]));
const FRAME_FLAGS = {
  active: 1 << 0,
  inputLocked: 1 << 1,
  jump: 1 << 2,
  sprint: 1 << 3,
  walk: 1 << 4,
  useDominant: 1 << 5,
  useDominantHeld: 1 << 6,
  useOff: 1 << 7,
  descending: 1 << 8,
  worldReady: 1 << 9,
  leanLeft: 1 << 10,
  leanRight: 1 << 11,
  freeLooking: 1 << 12,
  driveThrottle: 1 << 13,
  driveBrake: 1 << 14,
  driveLeft: 1 << 15,
  driveRight: 1 << 16,
  driveStarter: 1 << 17,
  useOffHeld: 1 << 18,
  jumpPressed: 1 << 19,
  jumpReleased: 1 << 20,
  jumpCancelled: 1 << 21,
  driveLocks: 1 << 22,
} as const;

const DRIVE_FLAGS = [
  ['throttle', FRAME_FLAGS.driveThrottle],
  ['brake', FRAME_FLAGS.driveBrake],
  ['left', FRAME_FLAGS.driveLeft],
  ['right', FRAME_FLAGS.driveRight],
  ['starter', FRAME_FLAGS.driveStarter],
  ['locks', FRAME_FLAGS.driveLocks],
] as const satisfies readonly (readonly [keyof DriveKeys, number])[];

export interface ReplayControlSample {
  readonly active: boolean;
  readonly inputLocked: boolean;
  readonly intent: MoveIntent;
  readonly yaw: number;
  readonly pitch: number;
  readonly walking: boolean;
  readonly descending: boolean;
  readonly worldReady: boolean;
  readonly compression: number;
  readonly headYaw?: number;
  readonly headPitch?: number;
  readonly freeLooking?: boolean;
  readonly drive?: DriveKeys;
  /** Set on a press played after the recording's last tick. */
  readonly afterLastTick?: true;
}

export interface ReplayAction {
  readonly tick: number;
  readonly action: string;
  readonly phase: 'down' | 'up';
  readonly context: InputContext;
  readonly payload?: ReplayActionPayload;
}

export type ReplayFrame = readonly [
  yaw: number,
  pitch: number,
  forward: number,
  right: number,
  flags: number,
  compression: number,
  headYaw: number,
  headPitch: number,
];

export type ReplayGeneratedColumn = readonly [cx: number, cz: number];
export type ReplayColumnUpdate = readonly [
  cx: number,
  cz: number,
  generated: boolean,
  simTimestamp: number,
  simCompression: number,
];
export type ReplayColumnChange = readonly [
  tick: number,
  cx: number,
  cz: number,
  generated: boolean,
  simTimestamp: number | null,
  simCompression: number | null,
];
export type ReplayAdvanceUpdate = readonly [simTimestamp: number, simCompression: number, afterColumnChanges: number];
export type ReplayAdvanceStep = readonly [
  tick: number,
  simTimestamp: number,
  simCompression: number,
  afterColumnChanges: number,
];

export interface ReplayInputData {
  readonly frames: readonly ReplayFrame[];
  readonly actions: readonly ReplayAction[];
  readonly generatedColumns: readonly ReplayGeneratedColumn[];
  readonly columnChanges: readonly ReplayColumnChange[];
  readonly advanceSteps?: readonly ReplayAdvanceStep[] | undefined;
  readonly startState?: ReplayStartState | undefined;
  readonly endCompression?: number | undefined;
}

export interface ReplayStartState {
  readonly leanAmount: number;
  readonly throwingStance: boolean;
  readonly readyHeld: boolean;
  readonly aimingDownSights: boolean;
  readonly inventoryOpen: boolean;
}

export const DEFAULT_REPLAY_START_STATE: ReplayStartState = {
  leanAmount: 0,
  throwingStance: false,
  readyHeld: false,
  aimingDownSights: false,
  inventoryOpen: false,
};

export const restoreReplayStartState = (state?: ReplayStartState): ReplayStartState =>
  structuredClone(state ?? DEFAULT_REPLAY_START_STATE);

export interface DecodedInputReplay {
  readonly snapshot: Readonly<SaveSnapshot>;
  readonly worldOptions: SaveWorldIdentity;
  readonly inputs: ReplayInputData;
  readonly startState: ReplayStartState;
  readonly endStateFingerprint: string;
  readonly endSimTimestamp: number;
  readonly endCompression: number;
}

/** Strict wire shape: old payloads with `endSimTime` are rejected by field validation, with no compatibility alias. */
export interface ReplayWire {
  magic: typeof MAGIC;
  schemaVersion: number;
  startSave: string;
  startState: ReplayStartState;
  frames: ReplayFrame[];
  actions: ReplayAction[];
  generatedColumns: ReplayGeneratedColumn[];
  columnChanges: ReplayColumnChange[];
  advanceSteps: ReplayAdvanceStep[];
  endStateFingerprint: string;
  endSimTimestamp: number;
  endCompression: number;
}

const encodeBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  const stride = 0x80_00;
  for (let offset = 0; offset < bytes.length; offset += stride) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + stride)));
  }
  return btoa(binary);
};

const decodeBase64 = (value: string): Uint8Array => {
  if (value.length > Math.ceil(INPUT_REPLAY_MAX_BYTES / 3) * 4) {
    throw new Error('Replay starting save exceeds the supported size');
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch (error) {
    throw new Error('Replay starting save is not valid base64', { cause: error });
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

const isValidQueuedAction = (
  action: string,
  context: InputContext,
  payload: ReplayActionPayload | undefined,
): boolean => {
  if (!(isReplayAction(action) && CONTEXT_INDEX.has(context))) {
    return false;
  }
  const validPayload = REPLAY_PAYLOAD_ACTIONS.has(action) ? payload !== undefined : true;
  return validPayload && (payload === undefined || (isReplayActionPayload(payload) && payload.kind === action));
};

const hasOnlyKeys = (candidate: Record<string, unknown>, keys: ReadonlySet<string>): boolean =>
  Object.keys(candidate).every((key) => keys.has(key));

const WIRE_KEYS: ReadonlySet<string> = new Set<keyof ReplayWire>([
  'magic',
  'schemaVersion',
  'startSave',
  'startState',
  'frames',
  'actions',
  'generatedColumns',
  'columnChanges',
  'advanceSteps',
  'endStateFingerprint',
  'endSimTimestamp',
  'endCompression',
]);
const START_STATE_KEYS: ReadonlySet<string> = new Set(Object.keys(DEFAULT_REPLAY_START_STATE));
const ACTION_KEYS: ReadonlySet<string> = new Set<keyof ReplayAction>(['tick', 'action', 'phase', 'context', 'payload']);

type ReplayActionRecord = Record<string, unknown> & {
  tick: number;
  action: string;
  phase: 'down' | 'up';
  context: InputContext;
  payload?: ReplayActionPayload;
};

const hasValidActionPayload = (action: string, candidate: Record<string, unknown>): boolean => {
  const hasPayload = Object.hasOwn(candidate, 'payload');
  if (REPLAY_PAYLOAD_ACTIONS.has(action) && !hasPayload) {
    return false;
  }
  return !hasPayload || (isReplayActionPayload(candidate.payload) && candidate.payload.kind === action);
};

const isReplayGeneratedColumn = (candidate: unknown): candidate is ReplayGeneratedColumn =>
  Array.isArray(candidate) &&
  candidate.length === 2 &&
  Number.isSafeInteger(candidate[0]) &&
  Number.isSafeInteger(candidate[1]);

const isValidReplayCompression = (candidate: unknown): candidate is number =>
  typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 1 && candidate <= 1_000_000;

const isValidColumnTiming = (
  simTimestamp: unknown,
  simCompression: unknown,
  lastSimTimestamp: number,
  endSimTimestamp: number,
): boolean =>
  (simTimestamp === null && simCompression === null) ||
  (typeof simTimestamp === 'number' &&
    Number.isFinite(simTimestamp) &&
    simTimestamp >= 0 &&
    simTimestamp >= lastSimTimestamp &&
    simTimestamp <= endSimTimestamp &&
    isValidReplayCompression(simCompression));

interface ReplayColumnChangeBounds {
  readonly lastTick: number;
  readonly lastSimTimestamp: number;
  readonly frameCount: number;
  readonly endSimTimestamp: number;
}

const isReplayColumnChange = (candidate: unknown, bounds: ReplayColumnChangeBounds): candidate is ReplayColumnChange =>
  Array.isArray(candidate) &&
  candidate.length === 6 &&
  Number.isSafeInteger(candidate[0]) &&
  candidate[0] >= 0 &&
  candidate[0] >= bounds.lastTick &&
  candidate[0] <= bounds.frameCount &&
  Number.isSafeInteger(candidate[1]) &&
  Number.isSafeInteger(candidate[2]) &&
  typeof candidate[3] === 'boolean' &&
  isValidColumnTiming(candidate[4], candidate[5], bounds.lastSimTimestamp, bounds.endSimTimestamp);

const isReplayActionRecord = (
  candidate: unknown,
  lastTick: number,
  frameCount: number,
): candidate is ReplayActionRecord => {
  if (!(isPlainRecord(candidate) && Number.isSafeInteger(candidate.tick) && typeof candidate.action === 'string')) {
    return false;
  }
  const tick = candidate.tick as number;
  const { action } = candidate;
  return (
    tick >= 0 &&
    tick <= frameCount &&
    tick >= lastTick &&
    isReplayAction(action) &&
    (candidate.phase === 'down' || candidate.phase === 'up') &&
    typeof candidate.context === 'string' &&
    CONTEXT_INDEX.has(candidate.context as InputContext) &&
    hasOnlyKeys(candidate, ACTION_KEYS) &&
    hasValidActionPayload(action, candidate)
  );
};

const flagOf = (sample: Omit<ReplayControlSample, 'compression'>): number => {
  const { intent } = sample;
  const set: Record<keyof typeof FRAME_FLAGS, boolean | undefined> = {
    active: sample.active,
    inputLocked: sample.inputLocked,
    jump: intent.jump,
    sprint: intent.sprint,
    walk: intent.walk,
    useDominant: intent.useDominant,
    useDominantHeld: intent.useDominantHeld,
    useOff: intent.useOff,
    descending: sample.descending,
    worldReady: sample.worldReady,
    leanLeft: (intent.lean ?? 0) < 0,
    leanRight: (intent.lean ?? 0) > 0,
    freeLooking: sample.freeLooking,
    useOffHeld: intent.useOffHeld,
    jumpPressed: intent.jumpPressed,
    jumpReleased: intent.jumpReleased,
    jumpCancelled: intent.jumpCancelled,
    driveThrottle: sample.drive?.throttle,
    driveBrake: sample.drive?.brake,
    driveLeft: sample.drive?.left,
    driveRight: sample.drive?.right,
    driveStarter: sample.drive?.starter,
    driveLocks: sample.drive?.locks,
  };
  return (Object.keys(set) as (keyof typeof FRAME_FLAGS)[]).reduce(
    (flags, name) => (set[name] ? flags | FRAME_FLAGS[name] : flags),
    0,
  );
};

export const sampleFromReplayFrame = (frame: ReplayFrame): ReplayControlSample => {
  const [yaw, pitch, forward, right, flags] = frame;
  return {
    active: Boolean(flags & FRAME_FLAGS.active),
    inputLocked: Boolean(flags & FRAME_FLAGS.inputLocked),
    intent: {
      forward,
      right,
      ...(flags & (FRAME_FLAGS.leanLeft | FRAME_FLAGS.leanRight)
        ? { lean: (flags & FRAME_FLAGS.leanRight ? 1 : 0) - (flags & FRAME_FLAGS.leanLeft ? 1 : 0) }
        : {}),
      jump: Boolean(flags & FRAME_FLAGS.jump),
      sprint: Boolean(flags & FRAME_FLAGS.sprint),
      walk: Boolean(flags & FRAME_FLAGS.walk),
      useDominant: Boolean(flags & FRAME_FLAGS.useDominant),
      useDominantHeld: Boolean(flags & FRAME_FLAGS.useDominantHeld),
      useOff: Boolean(flags & FRAME_FLAGS.useOff),
      useOffHeld: Boolean(flags & FRAME_FLAGS.useOffHeld),
      jumpPressed: Boolean(flags & FRAME_FLAGS.jumpPressed),
      jumpReleased: Boolean(flags & FRAME_FLAGS.jumpReleased),
      jumpCancelled: Boolean(flags & FRAME_FLAGS.jumpCancelled),
    },
    yaw,
    pitch,
    walking: Boolean(flags & FRAME_FLAGS.walk),
    descending: Boolean(flags & FRAME_FLAGS.descending),
    worldReady: Boolean(flags & FRAME_FLAGS.worldReady),
    compression: frame[5],
    headYaw: frame[6],
    headPitch: frame[7],
    freeLooking: Boolean(flags & FRAME_FLAGS.freeLooking),
    ...(DRIVE_FLAGS.some(([, flag]) => flags & flag)
      ? {
          drive: Object.fromEntries(
            DRIVE_FLAGS.map(([key, flag]) => [key, Boolean(flags & flag)]),
          ) as unknown as DriveKeys,
        }
      : {}),
  };
};

const appendColumnChanges = (
  changes: ReplayColumnChange[],
  tick: number,
  updates: readonly ReplayColumnUpdate[],
  eventLimit: number,
): boolean => {
  if (changes.length + updates.length > eventLimit) {
    return false;
  }
  for (const [cx, cz, generated, simTimestamp, simCompression] of updates) {
    if (
      !(Number.isSafeInteger(cx) && Number.isSafeInteger(cz)) ||
      typeof generated !== 'boolean' ||
      typeof simTimestamp !== 'number' ||
      !Number.isFinite(simTimestamp) ||
      simTimestamp < 0 ||
      !isValidReplayCompression(simCompression)
    ) {
      throw new Error('Invalid input replay column change');
    }
    changes.push([tick, cx, cz, generated, simTimestamp, simCompression]);
  }
  return true;
};

const appendAdvanceSteps = (
  steps: ReplayAdvanceStep[],
  tick: number,
  updates: readonly ReplayAdvanceUpdate[],
  limit: number,
): boolean => {
  if (steps.length + updates.length > limit) {
    return false;
  }
  for (const [simTimestamp, simCompression, afterColumnChanges] of updates) {
    if (
      typeof simTimestamp !== 'number' ||
      !Number.isFinite(simTimestamp) ||
      simTimestamp < 0 ||
      !isValidReplayCompression(simCompression) ||
      !Number.isSafeInteger(afterColumnChanges) ||
      afterColumnChanges < 0 ||
      afterColumnChanges > INPUT_REPLAY_MAX_COLUMN_CHANGE_EVENTS
    ) {
      throw new Error('Invalid input replay advance step');
    }
    steps.push([tick, simTimestamp, simCompression, afterColumnChanges]);
  }
  return true;
};

export class InputReplayRecorder {
  private readonly yawPitch: Float64Array;
  private readonly compression: Float64Array;
  private readonly movement: Int8Array;
  private readonly flags: Uint32Array;
  private readonly bufferTicks: number;
  readonly ticksPerWindow: number;
  readonly columnChangeEventLimit: number;
  readonly advanceStepLimit: number;
  private readonly advanceStepBufferLimit: number;
  private readonly actionTicks = new Uint16Array(INPUT_REPLAY_ACTIONS_PER_WINDOW);
  private readonly actionIds = new Uint16Array(INPUT_REPLAY_ACTIONS_PER_WINDOW);
  private readonly actionPhases = new Uint8Array(INPUT_REPLAY_ACTIONS_PER_WINDOW);
  private readonly actionContexts = new Uint8Array(INPUT_REPLAY_ACTIONS_PER_WINDOW);
  private readonly actionPayloads: (string | undefined)[] = new Array(INPUT_REPLAY_ACTIONS_PER_WINDOW);
  // Debug spawn ids come from content, so each recorder numbers its own after the fixed ids. A window holds at most
  // INPUT_REPLAY_ACTIONS_PER_WINDOW actions, which keeps every index inside `actionIds`' range.
  private readonly spawnActionIds: string[] = [];
  private readonly spawnActionIndex = new Map<string, number>();
  private pending: {
    action: string;
    phase: 'down' | 'up';
    context: InputContext;
    inSnapshot: boolean;
    payload?: string;
  }[] = [];
  private actionPayloadBytes = 0;
  private frameCount = 0;
  private actionCount = 0;
  readonly nowRealMilliseconds: (() => number) | undefined;
  readonly contentLookup: ReplayContentLookup | undefined;
  private batchStartedAtRealMilliseconds = 0;
  private readonly batchCosts: Float32Array = new Float32Array(120);
  private completedBatches = 0;
  private readonly columnChanges: ReplayColumnChange[] = [];
  private readonly pendingColumnChanges: ReplayColumnUpdate[] = [];
  private readonly advanceSteps: ReplayAdvanceStep[] = [];
  private readonly pendingAdvanceSteps: ReplayAdvanceUpdate[] = [];
  private pendingAdvance:
    | { readonly simTimestamp: number; readonly simCompression: number; readonly afterColumnChanges: number }
    | undefined;
  private frameTickRecorded = false;
  private frameStartSimTimestamp: number;
  private _advanceStepsOverflowed = false;
  private lastTickOrAdvanceSimTimestamp: number;
  readonly startSnapshot: Readonly<SaveSnapshot>;
  readonly startState: ReplayStartState;
  readonly generatedColumns: readonly ReplayGeneratedColumn[];

  constructor(
    startSnapshot: Readonly<SaveSnapshot>,
    ticksPerWindow = INPUT_REPLAY_TICKS_PER_WINDOW,
    generatedColumns: readonly ReplayGeneratedColumn[] = [],
    options: {
      readonly columnChangeEventLimit?: number;
      readonly advanceStepLimit?: number;
      readonly startState?: ReplayStartState;
      /** The real clock for recording-cost samples; without one, no cost is sampled. */
      readonly nowRealMilliseconds?: () => number;
      /** The loaded content a queued debug spawn must name; without it, every debug spawn is refused. */
      readonly contentLookup?: ReplayContentLookup;
    } = {},
  ) {
    this.ticksPerWindow = ticksPerWindow;
    this.nowRealMilliseconds = options.nowRealMilliseconds;
    this.contentLookup = options.contentLookup;
    const columnChangeEventLimit = options.columnChangeEventLimit ?? INPUT_REPLAY_MAX_COLUMN_CHANGE_EVENTS_PER_WINDOW;
    const advanceStepLimit = options.advanceStepLimit ?? INPUT_REPLAY_MAX_ADVANCE_STEPS_PER_WINDOW;
    const startState = options.startState ?? DEFAULT_REPLAY_START_STATE;
    if (
      !Number.isSafeInteger(columnChangeEventLimit) ||
      columnChangeEventLimit < 1 ||
      columnChangeEventLimit > INPUT_REPLAY_MAX_COLUMN_CHANGE_EVENTS_PER_WINDOW
    ) {
      throw new Error('Invalid input replay column-change window limit');
    }
    if (
      !Number.isSafeInteger(advanceStepLimit) ||
      advanceStepLimit < 1 ||
      advanceStepLimit > INPUT_REPLAY_MAX_ADVANCE_STEPS_PER_WINDOW
    ) {
      throw new Error('Invalid input replay advance-step window limit');
    }
    this.columnChangeEventLimit = columnChangeEventLimit;
    this.advanceStepLimit = advanceStepLimit;
    this.advanceStepBufferLimit = advanceStepLimit + 2;
    if (!Number.isSafeInteger(ticksPerWindow) || ticksPerWindow < 1 || ticksPerWindow > INPUT_REPLAY_TICKS_PER_WINDOW) {
      throw new Error('Invalid input replay window size');
    }
    this.bufferTicks = ticksPerWindow + INPUT_REPLAY_TICKS_PER_FRAME;
    this.yawPitch = new Float64Array(this.bufferTicks * 4);
    this.compression = new Float64Array(this.bufferTicks);
    this.movement = new Int8Array(this.bufferTicks * 2);
    this.flags = new Uint32Array(this.bufferTicks);
    if (generatedColumns.length > INPUT_REPLAY_MAX_GENERATED_COLUMNS) {
      throw new Error('Input replay has too many initially generated columns');
    }
    const seenGeneratedColumns = new Set<string>();
    this.generatedColumns = generatedColumns
      .map(([cx, cz]) => {
        if (!(Number.isSafeInteger(cx) && Number.isSafeInteger(cz))) {
          throw new Error('Input replay generated-column coordinates must be safe integers');
        }
        const key = `${cx},${cz}`;
        if (seenGeneratedColumns.has(key)) {
          throw new Error(`Input replay repeats an initially generated column ${key}`);
        }
        seenGeneratedColumns.add(key);
        return [cx, cz] as const;
      })
      .sort(([ax, az], [bx, bz]) => ax - bx || az - bz);
    this.startSnapshot = structuredClone(startSnapshot);
    this.startState = structuredClone(startState);
    this.lastTickOrAdvanceSimTimestamp = startSnapshot.character?.simulation?.time ?? 0;
    this.frameStartSimTimestamp = this.lastTickOrAdvanceSimTimestamp;
  }

  get tickCount(): number {
    return this.frameCount;
  }

  get advanceStepsOverflowed(): boolean {
    return this._advanceStepsOverflowed;
  }

  get full(): boolean {
    return (
      this.frameCount >= this.ticksPerWindow ||
      this.actionCount + this.pending.length >= INPUT_REPLAY_ACTIONS_PER_WINDOW ||
      this.columnChanges.length >= this.columnChangeEventLimit ||
      this.advanceSteps.length + this.pendingAdvanceSteps.length >= this.advanceStepLimit
    );
  }

  get columnChangesWouldOverflow(): boolean {
    return this.columnChanges.length + this.pendingColumnChanges.length > this.columnChangeEventLimit;
  }

  get pendingColumnChangesExceedWindow(): boolean {
    return this.pendingColumnChanges.length > this.columnChangeEventLimit;
  }

  get retainedBufferBytes(): number {
    return (
      this.yawPitch.byteLength +
      this.compression.byteLength +
      this.movement.byteLength +
      this.flags.byteLength +
      this.actionTicks.byteLength +
      this.actionIds.byteLength +
      this.actionPhases.byteLength +
      this.actionContexts.byteLength +
      this.actionPayloadBytes * 2 +
      this.generatedColumns.length * 16 +
      this.columnChanges.length * 40 +
      this.advanceSteps.length * 32 +
      this.batchCosts.byteLength
    );
  }

  private actionIndex(action: string): number {
    const known = ACTION_INDEX.get(action) ?? this.spawnActionIndex.get(action);
    if (known !== undefined) {
      return known;
    }
    const index = ACTION_IDS.length + this.spawnActionIds.push(action) - 1;
    this.spawnActionIndex.set(action, index);
    return index;
  }

  private actionAt(index: number): string {
    return ACTION_IDS[index] ?? this.spawnActionIds[index - ACTION_IDS.length]!;
  }

  queueAction(
    action: string,
    phase: 'down' | 'up',
    context: InputContext,
    options: { payload?: ReplayActionPayload; inSnapshot?: boolean } = {},
  ): void {
    if (
      this.frameCount >= this.bufferTicks ||
      this.actionCount + this.pending.length >= INPUT_REPLAY_ACTIONS_PER_WINDOW
    ) {
      return;
    }
    const spawned = debugSpawnActorType(action);
    const cast = options.payload?.kind === 'cast.commit' ? options.payload.abilityId : undefined;
    if (
      !isValidQueuedAction(action, context, options.payload) ||
      (spawned !== undefined && this.contentLookup?.('actor', spawned) !== true) ||
      (cast !== undefined && this.contentLookup?.('ability', cast) !== true)
    ) {
      throw new Error(`Input replay cannot encode ${action} in ${context}`);
    }
    const payloadText =
      options.payload === undefined ? undefined : new TextDecoder().decode(canonicalJsonBytes(options.payload));
    const payloadBytes = payloadText === undefined ? 0 : new TextEncoder().encode(payloadText).byteLength;
    if (payloadBytes + this.actionPayloadBytes > INPUT_REPLAY_MAX_ACTION_PAYLOAD_BYTES) {
      throw new Error('Input replay action payloads exceed the supported size');
    }
    this.actionPayloadBytes += payloadBytes;
    this.pending.push({
      action,
      phase,
      context,
      inSnapshot: options.inSnapshot ?? false,
      ...(payloadText === undefined ? {} : { payload: payloadText }),
    });
  }

  transferPendingColumnChangesTo(next: InputReplayRecorder): void {
    if (
      next.columnChanges.length + next.pendingColumnChanges.length + this.pendingColumnChanges.length >
      next.columnChangeEventLimit
    ) {
      throw new Error('Input replay column changes exceed the recording window');
    }
    next.pendingColumnChanges.push(...this.pendingColumnChanges);
    this.pendingColumnChanges.length = 0;
  }

  resolvePendingActionsAtRollover(next: InputReplayRecorder): void {
    let transferredPayloadBytes = 0;
    for (const pending of this.pending) {
      if (pending.inSnapshot) {
        const index = this.actionCount;
        this.actionCount += 1;
        this.actionTicks[index] = this.frameCount;
        this.actionIds[index] = this.actionIndex(pending.action);
        this.actionPhases[index] = pending.phase === 'down' ? 0 : 1;
        this.actionContexts[index] = CONTEXT_INDEX.get(pending.context)!;
        if (pending.payload !== undefined) {
          this.actionPayloads[index] = pending.payload;
        }
        continue;
      }
      const payload = pending.payload === undefined ? undefined : (JSON.parse(pending.payload) as ReplayActionPayload);
      next.queueAction(pending.action, pending.phase, pending.context, {
        ...(payload === undefined ? {} : { payload }),
        inSnapshot: pending.inSnapshot,
      });
      if (pending.payload !== undefined) {
        transferredPayloadBytes += new TextEncoder().encode(pending.payload).byteLength;
      }
    }
    this.actionPayloadBytes -= transferredPayloadBytes;
    this.pending = [];
  }

  private pushPendingAdvanceStep(simTimestamp: number, simCompression: number, afterColumnChanges: number): boolean {
    if (this.advanceSteps.length + this.pendingAdvanceSteps.length >= this.advanceStepBufferLimit) {
      this._advanceStepsOverflowed = true;
      return false;
    }
    this.pendingAdvanceSteps.push([simTimestamp, simCompression, afterColumnChanges]);
    return true;
  }

  private commitPendingAdvance(): void {
    if (
      !this.pendingAdvance ||
      this.pendingAdvance.simTimestamp <= this.lastTickOrAdvanceSimTimestamp + ADVANCE_STEP_EPSILON
    ) {
      return;
    }
    if (
      this.pushPendingAdvanceStep(
        this.pendingAdvance.simTimestamp,
        this.pendingAdvance.simCompression,
        this.pendingAdvance.afterColumnChanges,
      )
    ) {
      this.lastTickOrAdvanceSimTimestamp = this.pendingAdvance.simTimestamp;
    }
  }

  private commitPendingAdvanceIfChanged(nextCompression: number): void {
    if (this.pendingAdvance && this.pendingAdvance.simCompression !== nextCompression) {
      this.commitPendingAdvance();
    }
  }

  /** Commits the previous frame's end boundary when the next frame starts under a different compression. */
  noteFrameAdvanceStart(simTimestamp: number, simCompression: number): void {
    this.frameTickRecorded = false;
    if (!(Number.isFinite(simTimestamp) && simTimestamp >= 0 && isValidReplayCompression(simCompression))) {
      return;
    }
    this.frameStartSimTimestamp = simTimestamp;
    this.commitPendingAdvanceIfChanged(simCompression);
    if (
      this.pendingAdvance &&
      (this.pendingAdvance.simCompression !== simCompression || simTimestamp < this.pendingAdvance.simTimestamp)
    ) {
      this.pendingAdvance = undefined;
    }
  }

  /** Tracks the latest frame end or zero-duration scheduler work so compression changes replay identically. */
  noteFrameAdvanceEnd(simTimestamp: number, simCompression: number, ranTicks = false): void {
    if (!(Number.isFinite(simTimestamp) && simTimestamp >= 0 && isValidReplayCompression(simCompression))) {
      return;
    }
    if (simTimestamp > this.frameStartSimTimestamp + ADVANCE_STEP_EPSILON) {
      if (simTimestamp > this.lastTickOrAdvanceSimTimestamp + ADVANCE_STEP_EPSILON) {
        this.pendingAdvance = {
          simTimestamp,
          simCompression,
          afterColumnChanges: this.pendingColumnChanges.length,
        };
      }
      return;
    }
    if (ranTicks && !this.frameTickRecorded) {
      this.commitPendingAdvance();
      this.pendingAdvance = undefined;
      if (this.pushPendingAdvanceStep(simTimestamp, simCompression, this.pendingColumnChanges.length)) {
        this.lastTickOrAdvanceSimTimestamp = Math.max(this.lastTickOrAdvanceSimTimestamp, simTimestamp);
      }
    }
  }

  flushAdvanceStepsAtRollover(): void {
    if (
      !appendAdvanceSteps(this.advanceSteps, this.frameCount, this.pendingAdvanceSteps, this.advanceStepBufferLimit)
    ) {
      this._advanceStepsOverflowed = true;
    }
    this.pendingAdvanceSteps.length = 0;
    if (
      this.pendingAdvance &&
      this.pendingAdvance.simTimestamp > this.lastTickOrAdvanceSimTimestamp + ADVANCE_STEP_EPSILON
    ) {
      if (this.advanceSteps.length < this.advanceStepBufferLimit) {
        this.advanceSteps.push([
          this.frameCount,
          this.pendingAdvance.simTimestamp,
          this.pendingAdvance.simCompression,
          this.pendingAdvance.afterColumnChanges,
        ]);
        this.lastTickOrAdvanceSimTimestamp = this.pendingAdvance.simTimestamp;
      } else {
        this._advanceStepsOverflowed = true;
      }
    }
    this.pendingAdvance = undefined;
  }

  queueColumnChange({
    cx,
    cz,
    generated,
    simTimestamp,
    simCompression = 1,
  }: {
    readonly cx: number;
    readonly cz: number;
    readonly generated: boolean;
    readonly simTimestamp: number;
    readonly simCompression?: number;
  }): void {
    if (
      !(Number.isSafeInteger(cx) && Number.isSafeInteger(cz)) ||
      typeof generated !== 'boolean' ||
      typeof simTimestamp !== 'number' ||
      !Number.isFinite(simTimestamp) ||
      simTimestamp < 0 ||
      !isValidReplayCompression(simCompression)
    ) {
      throw new Error('Invalid input replay column change');
    }
    this.commitPendingAdvanceIfChanged(simCompression);
    this.pendingAdvance = undefined;
    this.lastTickOrAdvanceSimTimestamp = Math.max(this.lastTickOrAdvanceSimTimestamp, simTimestamp);
    this.pendingColumnChanges.push([cx, cz, generated, simTimestamp, simCompression]);
  }

  private flushAdvanceStepsAtTick(simTimestamp: number | undefined): void {
    if (
      this.pendingAdvance &&
      simTimestamp !== undefined &&
      Number.isFinite(simTimestamp) &&
      simTimestamp <= this.pendingAdvance.simTimestamp + ADVANCE_STEP_EPSILON
    ) {
      this.commitPendingAdvance();
    }
    if (
      !appendAdvanceSteps(this.advanceSteps, this.frameCount, this.pendingAdvanceSteps, this.advanceStepBufferLimit)
    ) {
      this._advanceStepsOverflowed = true;
    }
    this.pendingAdvanceSteps.length = 0;
    this.pendingAdvance = undefined;
    this.frameTickRecorded = true;
    if (simTimestamp !== undefined && Number.isFinite(simTimestamp)) {
      this.lastTickOrAdvanceSimTimestamp = Math.max(this.lastTickOrAdvanceSimTimestamp, simTimestamp);
    }
  }

  recordTick(sample: Omit<ReplayControlSample, 'compression'>, compression = 1, simTimestamp?: number): boolean {
    if (this.frameCount >= this.bufferTicks) {
      throw new Error('Input replay tick buffer is full');
    }
    if (
      !appendColumnChanges(this.columnChanges, this.frameCount, this.pendingColumnChanges, this.columnChangeEventLimit)
    ) {
      return false;
    }
    this.pendingColumnChanges.length = 0;
    this.flushAdvanceStepsAtTick(simTimestamp);
    if (this.frameCount % 60 === 0 && this.nowRealMilliseconds) {
      this.batchStartedAtRealMilliseconds = this.nowRealMilliseconds();
    }
    for (const pending of this.pending) {
      const index = this.actionCount;
      this.actionCount += 1;
      this.actionTicks[index] = this.frameCount;
      this.actionIds[index] = this.actionIndex(pending.action);
      this.actionPhases[index] = pending.phase === 'down' ? 0 : 1;
      this.actionContexts[index] = CONTEXT_INDEX.get(pending.context)!;
      if (pending.payload !== undefined) {
        this.actionPayloads[index] = pending.payload;
      }
    }
    this.pending = [];
    const frame = this.frameCount;
    this.frameCount += 1;
    this.yawPitch[frame * 4] = sample.yaw;
    this.yawPitch[frame * 4 + 1] = sample.pitch;
    this.yawPitch[frame * 4 + 2] = sample.headYaw ?? 0;
    this.yawPitch[frame * 4 + 3] = sample.headPitch ?? 0;
    this.compression[frame] = compression;
    this.movement[frame * 2] = sample.intent.forward;
    this.movement[frame * 2 + 1] = sample.intent.right;
    this.flags[frame] = flagOf(sample);
    if (this.frameCount % 60 === 0 && this.nowRealMilliseconds && this.completedBatches < this.batchCosts.length) {
      this.batchCosts[this.completedBatches] = (this.nowRealMilliseconds() - this.batchStartedAtRealMilliseconds) / 60;
      this.completedBatches += 1;
    }
    return true;
  }

  copyInputs(): ReplayInputData {
    const frames: ReplayFrame[] = Array.from({ length: this.frameCount }, (_, tick) => [
      this.yawPitch[tick * 4]!,
      this.yawPitch[tick * 4 + 1]!,
      this.movement[tick * 2]!,
      this.movement[tick * 2 + 1]!,
      this.flags[tick]!,
      this.compression[tick]!,
      this.yawPitch[tick * 4 + 2]!,
      this.yawPitch[tick * 4 + 3]!,
    ]);
    const actions: ReplayAction[] = Array.from({ length: this.actionCount }, (_, index) => ({
      tick: this.actionTicks[index]!,
      action: this.actionAt(this.actionIds[index]!),
      phase: this.actionPhases[index] === 0 ? 'down' : 'up',
      context: CONTEXTS[this.actionContexts[index]!]!,
      ...(this.actionPayloads[index] === undefined
        ? {}
        : { payload: JSON.parse(this.actionPayloads[index]!) as ReplayActionPayload }),
    }));
    // A snapshot taken now holds these, so the window that ends here does too.
    for (const { action, phase, context, inSnapshot, payload } of this.pending) {
      if (inSnapshot) {
        actions.push({
          tick: this.frameCount,
          action,
          phase,
          context,
          ...(payload === undefined ? {} : { payload: JSON.parse(payload) as ReplayActionPayload }),
        });
      }
    }
    const columnChanges: ReplayColumnChange[] = this.columnChanges.map(
      ([tick, cx, cz, generated, simTimestamp, simCompression]) => [
        tick,
        cx,
        cz,
        generated,
        simTimestamp,
        simCompression,
      ],
    );
    if (
      this.pendingColumnChanges.length > 0 &&
      !appendColumnChanges(columnChanges, this.frameCount, this.pendingColumnChanges, this.columnChangeEventLimit)
    ) {
      throw new Error('Input replay column changes exceed the recording window');
    }
    const advanceSteps: ReplayAdvanceStep[] = this.advanceSteps.map(
      ([tick, simTimestamp, simCompression, afterColumnChanges]) => [
        tick,
        simTimestamp,
        simCompression,
        afterColumnChanges,
      ],
    );
    if (
      this.pendingAdvanceSteps.length > 0 &&
      !appendAdvanceSteps(advanceSteps, this.frameCount, this.pendingAdvanceSteps, this.advanceStepBufferLimit)
    ) {
      throw new Error('Input replay advance steps exceed the recording window');
    }
    return {
      frames,
      actions,
      generatedColumns: this.generatedColumns.map(([cx, cz]) => [cx, cz]),
      columnChanges,
      advanceSteps,
      startState: this.startState,
    };
  }

  timing(): { readonly samples: number; readonly meanMs: number; readonly p95Ms: number; readonly maxMs: number } {
    const costs = [...this.batchCosts.subarray(0, this.completedBatches)].sort((a, b) => a - b);
    if (costs.length === 0) {
      return { samples: 0, meanMs: 0, p95Ms: 0, maxMs: 0 };
    }
    const total = costs.reduce((sum, cost) => sum + cost, 0);
    return {
      samples: this.frameCount,
      meanMs: total / costs.length,
      p95Ms: costs[Math.min(costs.length - 1, Math.ceil(costs.length * 0.95) - 1)]!,
      maxMs: costs.at(-1)!,
    };
  }
}

export const rolloverInputReplayRecorder = (
  current: InputReplayRecorder,
  startSnapshot: Readonly<SaveSnapshot>,
  generatedColumns: readonly ReplayGeneratedColumn[] = current.generatedColumns,
  startState: ReplayStartState = DEFAULT_REPLAY_START_STATE,
): InputReplayRecorder => {
  const next = new InputReplayRecorder(startSnapshot, current.ticksPerWindow, generatedColumns, {
    columnChangeEventLimit: current.columnChangeEventLimit,
    advanceStepLimit: current.advanceStepLimit,
    startState,
    ...(current.nowRealMilliseconds ? { nowRealMilliseconds: current.nowRealMilliseconds } : {}),
    ...(current.contentLookup ? { contentLookup: current.contentLookup } : {}),
  });
  current.resolvePendingActionsAtRollover(next);
  current.transferPendingColumnChangesTo(next);
  current.flushAdvanceStepsAtRollover();
  return next;
};

const applyColumnChanges = (generated: Set<string>, changes: readonly ReplayColumnChange[]): void => {
  for (const [, cx, cz, isGenerated] of changes) {
    const key = `${cx},${cz}`;
    if (isGenerated) {
      generated.add(key);
    } else {
      generated.delete(key);
    }
  }
};

const columnSeamChanges = (
  previous: ReplayInputData,
  current: ReplayInputData,
  offset: number,
): ReplayColumnChange[] => {
  const generated = new Set(previous.generatedColumns.map(([cx, cz]) => `${cx},${cz}`));
  applyColumnChanges(generated, previous.columnChanges);
  const nextGenerated = new Set(current.generatedColumns.map(([cx, cz]) => `${cx},${cz}`));
  const explicitSeamChanges = new Set(
    current.columnChanges.filter(([tick]) => tick === 0).map(([, cx, cz]) => `${cx},${cz}`),
  );
  const seamChanges: ReplayColumnChange[] = [];
  for (const key of [...generated].sort()) {
    if (!(nextGenerated.has(key) || explicitSeamChanges.has(key))) {
      const [cx, cz] = key.split(',').map(Number) as [number, number];
      seamChanges.push([offset, cx, cz, false, null, null]);
    }
  }
  for (const key of [...nextGenerated].sort()) {
    if (!(generated.has(key) || explicitSeamChanges.has(key))) {
      const [cx, cz] = key.split(',').map(Number) as [number, number];
      seamChanges.push([offset, cx, cz, true, null, null]);
    }
  }
  return seamChanges;
};

export function joinInputReplayWindows(
  previous: ReplayInputData | undefined,
  current: ReplayInputData,
): ReplayInputData {
  if (!previous) {
    return current;
  }
  const offset = previous.frames.length;
  const frames = [...previous.frames, ...current.frames];
  const actions = [
    ...previous.actions,
    ...current.actions.map((action) => ({ ...action, tick: action.tick + offset })),
  ];
  const seamChanges = columnSeamChanges(previous, current, offset);
  const columnChanges = [
    ...previous.columnChanges,
    ...seamChanges,
    ...current.columnChanges.map(
      ([tick, cx, cz, isGenerated, simTimestamp, simCompression]) =>
        [tick + offset, cx, cz, isGenerated, simTimestamp, simCompression] as const,
    ),
  ];
  const prevTimedColumnChangesAtOffset = previous.columnChanges.filter(
    ([tick, , , , simTimestamp]) => tick === offset && simTimestamp !== null,
  ).length;
  const advanceSteps: ReplayAdvanceStep[] = [
    ...(previous.advanceSteps ?? []),
    ...(current.advanceSteps ?? []).map(
      ([tick, simTimestamp, simCompression, afterColumnChanges]) =>
        [
          tick + offset,
          simTimestamp,
          simCompression,
          tick === 0 ? afterColumnChanges + prevTimedColumnChangesAtOffset : afterColumnChanges,
        ] as const,
    ),
  ];
  if (
    frames.length > INPUT_REPLAY_MAX_TICKS ||
    actions.length > INPUT_REPLAY_MAX_ACTIONS ||
    columnChanges.length > INPUT_REPLAY_MAX_COLUMN_CHANGE_EVENTS ||
    advanceSteps.length > INPUT_REPLAY_MAX_ADVANCE_STEPS
  ) {
    throw new Error('Combined replay windows exceed the supported recording bounds');
  }
  return {
    frames,
    actions,
    generatedColumns: previous.generatedColumns,
    columnChanges,
    advanceSteps,
    startState: previous.startState ?? current.startState,
    ...(current.endCompression === undefined ? {} : { endCompression: current.endCompression }),
  };
}

interface ReplayStashStore {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}
/** Resolved inside each stash call, because a browser can refuse access to the store itself. */
export type ReplayStash = () => ReplayStashStore;

export function stashInputReplay(stash: ReplayStash, bytes: Uint8Array): void {
  if (bytes.byteLength > INPUT_REPLAY_MAX_BYTES) {
    throw new Error('Replay file exceeds the supported size');
  }
  try {
    stash().setItem(PENDING_REPLAY_KEY, encodeBase64(bytes));
  } catch (error) {
    throw new Error('Replay could not be staged for playback in this browser session', { cause: error });
  }
}

export function pendingInputReplay(stash: ReplayStash): Uint8Array | undefined {
  let encoded: string | null;
  try {
    encoded = stash().getItem(PENDING_REPLAY_KEY);
  } catch {
    // Blocked session storage means nothing was staged, the same as an empty key.
    return;
  }
  return encoded === null ? undefined : decodeBase64(encoded);
}

export function clearPendingInputReplay(stash: ReplayStash): void {
  try {
    stash().removeItem(PENDING_REPLAY_KEY);
  } catch {
    /* A failed cleanup must not alter the imported artifact. */
  }
}

export async function replayStateFingerprint(snapshot: Readonly<SaveSnapshot>): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Replay state verification requires Web Crypto');
  }
  const normalize = (value: unknown): unknown => {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Number(value.toFixed(9));
    }
    if (Array.isArray(value)) {
      return value.map((entry) => normalize(entry));
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([entryKey, entry]) => [entryKey, normalize(entry)]));
    }
    return value;
  };
  const canonical = canonicalJsonBytes(normalize(snapshot));
  const buffer = new ArrayBuffer(canonical.byteLength);
  new Uint8Array(buffer).set(canonical);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function encodeInputReplay(
  snapshot: Readonly<SaveSnapshot>,
  inputs: ReplayInputData,
  worldOptions: SaveWorldOptions,
  endSnapshot: Readonly<SaveSnapshot>,
): Promise<Uint8Array> {
  if (inputs.frames.length === 0 || inputs.frames.length > INPUT_REPLAY_MAX_TICKS) {
    throw new Error('Replay has no input ticks or exceeds its rolling window');
  }
  const endCompression = inputs.endCompression ?? endSnapshot.character.simulation.compression.c;
  if (!isValidReplayCompression(endCompression)) {
    throw new Error('Invalid replay end compression');
  }
  const startSave = await encodeSave(snapshot, { generation: 1, worldOptions });
  const wire: ReplayWire = {
    magic: MAGIC,
    schemaVersion: INPUT_REPLAY_SCHEMA_VERSION,
    startSave: encodeBase64(startSave),
    startState: inputs.startState ?? DEFAULT_REPLAY_START_STATE,
    frames: inputs.frames.map((frame) => [...frame] as ReplayFrame),
    actions: inputs.actions.map((action) => ({ ...action })),
    generatedColumns: inputs.generatedColumns.map(([cx, cz]) => [cx, cz]),
    columnChanges: inputs.columnChanges.map(([tick, cx, cz, generated, simTimestamp, simCompression]) => [
      tick,
      cx,
      cz,
      generated,
      simTimestamp,
      simCompression,
    ]),
    advanceSteps: (inputs.advanceSteps ?? []).map(([tick, simTimestamp, simCompression, afterColumnChanges]) => [
      tick,
      simTimestamp,
      simCompression,
      afterColumnChanges,
    ]),
    endStateFingerprint: await replayStateFingerprint(endSnapshot),
    endSimTimestamp: endSnapshot.character.simulation.time,
    endCompression,
  };
  const bytes = canonicalJsonBytes(wire);
  if (bytes.byteLength > INPUT_REPLAY_MAX_BYTES) {
    throw new Error(`Replay file exceeds issue-attachment size (${bytes.byteLength} bytes)`);
  }
  return bytes;
}

const FRAME_FLAG_MASK = Object.values(FRAME_FLAGS).reduce((mask, flag) => mask | flag, 0);

const isReplayStartState = (candidate: unknown): candidate is ReplayStartState =>
  isPlainRecord(candidate) &&
  hasOnlyKeys(candidate, START_STATE_KEYS) &&
  typeof candidate.throwingStance === 'boolean' &&
  typeof candidate.readyHeld === 'boolean' &&
  typeof candidate.aimingDownSights === 'boolean' &&
  typeof candidate.inventoryOpen === 'boolean' &&
  typeof candidate.leanAmount === 'number' &&
  Number.isFinite(candidate.leanAmount) &&
  Math.abs(candidate.leanAmount) <= 1;

const isReplayFrame = (candidate: unknown): candidate is ReplayFrame =>
  Array.isArray(candidate) &&
  candidate.length === 8 &&
  candidate.every((entry) => typeof entry === 'number' && Number.isFinite(entry)) &&
  Number.isInteger(candidate[2]) &&
  Number.isInteger(candidate[3]) &&
  Math.abs(candidate[2]) <= 1 &&
  Math.abs(candidate[3]) <= 1 &&
  Number.isSafeInteger(candidate[4]) &&
  candidate[4] >= 0 &&
  candidate[4] <= FRAME_FLAG_MASK &&
  isValidReplayCompression(candidate[5]);

const parseReplayFrames = (candidates: readonly unknown[]): ReplayFrame[] =>
  candidates.map((candidate, tick) => {
    if (!isReplayFrame(candidate)) {
      throw new Error(`Invalid replay input frame ${tick}`);
    }
    return [...candidate];
  });

const parseReplayGeneratedColumns = (candidates: readonly unknown[]): ReplayGeneratedColumn[] => {
  const columns = candidates.map((candidate, index): ReplayGeneratedColumn => {
    if (!isReplayGeneratedColumn(candidate)) {
      throw new Error(`Invalid replay generated column ${index}`);
    }
    return [candidate[0], candidate[1]];
  });
  if (new Set(columns.map(([cx, cz]) => `${cx},${cz}`)).size !== columns.length) {
    throw new Error('Replay repeats an initially generated column');
  }
  return columns;
};

const parseReplayColumnChanges = (
  candidates: readonly unknown[],
  frameCount: number,
  endSimTimestamp: number,
): ReplayColumnChange[] => {
  let lastTick = -1;
  let lastSimTimestamp = 0;
  return candidates.map((candidate, index) => {
    if (!isReplayColumnChange(candidate, { lastTick, lastSimTimestamp, frameCount, endSimTimestamp })) {
      throw new Error(`Invalid or out-of-order replay column change ${index}`);
    }
    const [tick, cx, cz, generated, simTimestamp, simCompression] = candidate;
    lastTick = tick;
    if (simTimestamp !== null) {
      lastSimTimestamp = simTimestamp;
    }
    return [tick, cx, cz, generated, simTimestamp, simCompression];
  });
};

interface ReplayAdvanceStepBounds extends ReplayColumnChangeBounds {
  readonly lastAfterColumnChanges: number;
}

const isReplayAdvanceStep = (candidate: unknown, bounds: ReplayAdvanceStepBounds): candidate is ReplayAdvanceStep =>
  Array.isArray(candidate) &&
  candidate.length === 4 &&
  Number.isSafeInteger(candidate[0]) &&
  candidate[0] >= 0 &&
  candidate[0] >= bounds.lastTick &&
  candidate[0] <= bounds.frameCount &&
  typeof candidate[1] === 'number' &&
  Number.isFinite(candidate[1]) &&
  candidate[1] >= 0 &&
  candidate[1] >= bounds.lastSimTimestamp &&
  candidate[1] <= bounds.endSimTimestamp &&
  isValidReplayCompression(candidate[2]) &&
  Number.isSafeInteger(candidate[3]) &&
  candidate[3] >= 0 &&
  candidate[3] <= INPUT_REPLAY_MAX_COLUMN_CHANGE_EVENTS &&
  (candidate[0] > bounds.lastTick || candidate[3] >= bounds.lastAfterColumnChanges);

interface TimedColumnTick {
  readonly tick: number;
  readonly atSimSeconds: number[];
}

const timedColumnTicks = (columnChanges: readonly ReplayColumnChange[]): TimedColumnTick[] => {
  const ticks: TimedColumnTick[] = [];
  for (const [tick, , , , simTimestamp] of columnChanges) {
    if (simTimestamp === null) {
      continue;
    }
    const tail = ticks.at(-1);
    if (tail && tail.tick === tick) {
      tail.atSimSeconds.push(simTimestamp);
    } else {
      ticks.push({ tick, atSimSeconds: [simTimestamp] });
    }
  }
  return ticks;
};

interface StreamOrderState {
  readonly colTicks: readonly TimedColumnTick[];
  colTickIdx: number;
  emittedInTick: number;
  lastEventTs: number;
}

const flushTimedChangesUpTo = (state: StreamOrderState, limit: number): boolean => {
  const current = state.colTicks[state.colTickIdx]!;
  while (state.emittedInTick < limit) {
    const ts = current.atSimSeconds[state.emittedInTick]!;
    if (ts < state.lastEventTs) {
      return false;
    }
    state.lastEventTs = ts;
    state.emittedInTick += 1;
  }
  return true;
};

const advanceStepMatchesTimedStream = (state: StreamOrderState, step: ReplayAdvanceStep): boolean => {
  const [stepTick, stepTs, , afterColumnChanges] = step;
  while (state.colTickIdx < state.colTicks.length && state.colTicks[state.colTickIdx]!.tick < stepTick) {
    if (!flushTimedChangesUpTo(state, state.colTicks[state.colTickIdx]!.atSimSeconds.length)) {
      return false;
    }
    state.colTickIdx += 1;
    state.emittedInTick = 0;
  }
  const sameTick = state.colTicks[state.colTickIdx];
  if (sameTick?.tick === stepTick) {
    if (afterColumnChanges > sameTick.atSimSeconds.length || !flushTimedChangesUpTo(state, afterColumnChanges)) {
      return false;
    }
  } else if (afterColumnChanges > 0) {
    return false;
  }
  if (stepTs < state.lastEventTs) {
    return false;
  }
  state.lastEventTs = stepTs;
  return true;
};

const flushRemainingTimedStream = (state: StreamOrderState): boolean => {
  while (state.colTickIdx < state.colTicks.length) {
    if (!flushTimedChangesUpTo(state, state.colTicks[state.colTickIdx]!.atSimSeconds.length)) {
      return false;
    }
    state.colTickIdx += 1;
    state.emittedInTick = 0;
  }
  return true;
};

const parseReplayAdvanceSteps = (
  candidates: readonly unknown[],
  frameCount: number,
  endSimTimestamp: number,
  columnChanges: readonly ReplayColumnChange[],
): ReplayAdvanceStep[] => {
  const streamState: StreamOrderState = {
    colTicks: timedColumnTicks(columnChanges),
    colTickIdx: 0,
    emittedInTick: 0,
    lastEventTs: 0,
  };
  let lastTick = -1;
  let lastSimTimestamp = 0;
  let lastAfterColumnChanges = 0;
  const steps = candidates.map((candidate, index): ReplayAdvanceStep => {
    if (
      !(
        isReplayAdvanceStep(candidate, {
          lastTick,
          lastSimTimestamp,
          lastAfterColumnChanges,
          frameCount,
          endSimTimestamp,
        }) && advanceStepMatchesTimedStream(streamState, candidate)
      )
    ) {
      throw new Error(`Invalid or out-of-order replay advance step ${index}`);
    }
    const [tick, simTimestamp, simCompression, afterColumnChanges] = candidate;
    lastTick = tick;
    lastSimTimestamp = simTimestamp;
    lastAfterColumnChanges = afterColumnChanges;
    return [tick, simTimestamp, simCompression, afterColumnChanges];
  });
  if (!flushRemainingTimedStream(streamState)) {
    throw new Error('Invalid or out-of-order replay advance step');
  }
  return steps;
};

const parseReplayActions = (candidates: readonly unknown[], frameCount: number): ReplayAction[] => {
  let lastTick = -1;
  let payloadBytes = 0;
  return candidates.map((candidate, index) => {
    if (!isReplayActionRecord(candidate, lastTick, frameCount)) {
      throw new Error(`Invalid or out-of-order replay action ${index}`);
    }
    const { payload } = candidate;
    if (payload !== undefined) {
      payloadBytes += canonicalJsonBytes(payload).byteLength;
      if (payloadBytes > INPUT_REPLAY_MAX_ACTION_PAYLOAD_BYTES) {
        throw new Error('Replay action payloads exceed the supported size');
      }
    }
    lastTick = candidate.tick;
    return {
      tick: candidate.tick,
      action: candidate.action,
      phase: candidate.phase,
      context: candidate.context,
      ...(payload === undefined ? {} : { payload }),
    };
  });
};

/**
 * Checks parsed replay JSON against the wire format and returns a detached copy. It decodes neither the starting
 * save nor content ids, so a reader without loaded content can still trust the shape.
 */
export function parseReplayWire(value: unknown): ReplayWire {
  if (!isPlainRecord(value) || value.magic !== MAGIC || value.schemaVersion !== INPUT_REPLAY_SCHEMA_VERSION) {
    throw new Error('Unsupported replay format');
  }
  if (
    !hasOnlyKeys(value, WIRE_KEYS) ||
    typeof value.startSave !== 'string' ||
    !isReplayStartState(value.startState) ||
    !Array.isArray(value.frames) ||
    !Array.isArray(value.actions) ||
    !Array.isArray(value.generatedColumns) ||
    !Array.isArray(value.columnChanges) ||
    !Array.isArray(value.advanceSteps) ||
    typeof value.endStateFingerprint !== 'string' ||
    !SHA256_HEX.test(value.endStateFingerprint) ||
    typeof value.endSimTimestamp !== 'number' ||
    !Number.isFinite(value.endSimTimestamp) ||
    value.endSimTimestamp < 0 ||
    !isValidReplayCompression(value.endCompression)
  ) {
    throw new Error('Replay is missing its starting save or input sequence');
  }
  if (value.frames.length === 0 || value.frames.length > INPUT_REPLAY_MAX_TICKS) {
    throw new Error('Replay input sequence is empty or exceeds the rolling window');
  }
  if (value.actions.length > INPUT_REPLAY_MAX_ACTIONS) {
    throw new Error('Replay input sequence has too many actions');
  }
  if (
    value.generatedColumns.length > INPUT_REPLAY_MAX_GENERATED_COLUMNS ||
    value.columnChanges.length > INPUT_REPLAY_MAX_COLUMN_CHANGE_EVENTS ||
    value.advanceSteps.length > INPUT_REPLAY_MAX_ADVANCE_STEPS
  ) {
    throw new Error('Replay input sequence has too many generated-column entries');
  }
  const frames = parseReplayFrames(value.frames);
  const columnChanges = parseReplayColumnChanges(value.columnChanges, frames.length, value.endSimTimestamp);
  return {
    magic: MAGIC,
    schemaVersion: INPUT_REPLAY_SCHEMA_VERSION,
    startSave: value.startSave,
    startState: { ...value.startState },
    frames,
    actions: parseReplayActions(value.actions, frames.length),
    generatedColumns: parseReplayGeneratedColumns(value.generatedColumns),
    columnChanges,
    advanceSteps: parseReplayAdvanceSteps(value.advanceSteps, frames.length, value.endSimTimestamp, columnChanges),
    endStateFingerprint: value.endStateFingerprint,
    endSimTimestamp: value.endSimTimestamp,
    endCompression: value.endCompression,
  };
}

export async function decodeInputReplay(
  input: Uint8Array | ArrayBuffer,
  options: { readonly contentLookup: ReplayContentLookup },
): Promise<DecodedInputReplay> {
  const bytes = input instanceof Uint8Array ? input.slice() : new Uint8Array(input.slice(0));
  if (bytes.byteLength > INPUT_REPLAY_MAX_BYTES) {
    throw new Error('Replay file exceeds the supported size');
  }
  let text: string;
  let value: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    value = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error('Replay is not valid UTF-8 JSON', { cause: error });
  }
  const wire = parseReplayWire(value);
  if (new TextDecoder().decode(canonicalJsonBytes(value)) !== text) {
    throw new Error('Replay encoding is not canonical');
  }
  for (const [index, { action, payload }] of wire.actions.entries()) {
    const spawned = debugSpawnActorType(action);
    if (spawned !== undefined && !options.contentLookup('actor', spawned)) {
      throw new Error(`Replay action ${index} spawns an actor type absent from the content: ${spawned}`);
    }
    if (payload?.kind === 'cast.commit' && !options.contentLookup('ability', payload.abilityId)) {
      throw new Error(`Replay action ${index} casts an ability absent from the content: ${payload.abilityId}`);
    }
  }
  const decoded = await decodeSave(decodeBase64(wire.startSave), { contentLookup: options.contentLookup });
  return {
    snapshot: decoded.snapshot,
    worldOptions: decoded.worldOptions,
    inputs: {
      frames: wire.frames,
      actions: wire.actions,
      generatedColumns: wire.generatedColumns,
      columnChanges: wire.columnChanges,
      advanceSteps: wire.advanceSteps,
    },
    startState: wire.startState,
    endStateFingerprint: wire.endStateFingerprint,
    endSimTimestamp: wire.endSimTimestamp,
    endCompression: wire.endCompression,
  };
}
