// Native resumable actions. Scheduler owns time; Inventory owns craft work trees.

import type { BlockEntity } from './blockEntities.ts';
import { BODY_REGIONS, type BodyRegion } from './body.ts';
import type { StrikeProgress } from './cellCutting.ts';
import { calendarAt } from './clock.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type ActionRefusal, coreMessage, RefusalError, refusalText } from './coreText.ts';
import type { WorkPlan } from './crafting.ts';
import type { WorkTarget } from './items.ts';
import type { PreviewVerdicts } from './partService.ts';
import { SCHEDULER_TIME_EPSILON } from './scheduler.ts';
import type { CompressionCaps } from './schema.ts';
import type { Simulation } from './sim.ts';
import { freezeSnapshot } from './snapshotData.ts';
import { type ClockConversion, elapsedGameSeconds, gameSecondsOver, PHYSICS_RATE, simTimeAtElapsed } from './time.ts';

/** Step lengths sum with rounding error, so work this close to its end, in the units it counts, is done. */
const WORK_END_SLACK = 1e-6;
/** The progress after working on towards `duration`. */
export const workedTo = (worked: number, duration: number): number =>
  worked >= duration - WORK_END_SLACK ? duration : worked;
/** A forecast that work did not bear out, as when it is starved, must not wind the steps down to nothing. */
const MIN_STEP_AFTER_MISS = 1 / PHYSICS_RATE;
/** The longest step long work takes, which bounds how far ahead its end is worth looking for. */
export const LONG_ACTION_MAX_STEP = 30;

export type RestKind = 'rest' | 'sleep';
/**
 * Doable jobs run at 1× while bleeding refuses time compression, never while action itself is refused. A cut takes
 * the rules of taking a piece apart, a craft.
 */
const RUN_AT_1X_WHILE_COMPRESSION_REFUSED: ReadonlySet<string> = new Set(['treatment', 'craft', 'reading', 'cutCell']);
export interface RestAction {
  kind: RestKind;
  furnitureUid: number;
  rate: number;
  startFatigue: number;
  /** The calendar moment a sleep set with an alarm ends at; without one, sleep ends once rested. */
  wakeAtGameTimestamp?: number;
  /** Saved Game-second progress before sleep begins; absent once the player is asleep. */
  sleepOnset?: { durationGameSeconds: number; elapsedGameSeconds: number } | undefined;
}
const WAIT_CANCELLING_MOVEMENTS = new Set([
  'movement.forward',
  'movement.back',
  'movement.left',
  'movement.right',
  'movement.jump',
]);
export type LongJob = {
  /** The last tick was due to end the work and did not. */
  forecastMissed?: boolean;
} & (
  | { jobType: 'wait'; stopped: boolean; last: number }
  | { jobType: RestKind; stopped: boolean; last: number; elapsed: number; rest: RestAction }
  | { jobType: 'craft'; stopped: boolean; last: number; workUid: number }
  | { jobType: 'reading'; stopped: boolean; last: number; bookUid: number; elapsed: number; duration: number }
  | {
      jobType: 'forceDoor';
      method: string;
      stopped: boolean;
      last: number;
      entityUid: number;
      toolUid: number;
      elapsed: number;
      duration: number;
      strikeInterval: number;
      nextStrike: number;
    }
  | {
      jobType: 'cutCell';
      stopped: boolean;
      last: number;
      cell: [number, number, number];
      toolUid: number;
      strikeIntervalSimSeconds: number;
      /** Sim seconds since the last strike; the cut's progress is the cell's retained damage, not kept here. */
      sinceStrike: number;
      /** Game seconds those Sim seconds were worked over, at the pace they ran at. */
      strikeGameSeconds: number;
    }
  | {
      jobType: 'treatment';
      stopped: boolean;
      last: number;
      region: BodyRegion;
      itemUid: number;
      /** The treatment item's type; its content treatment says what it does. */
      itemType: string;
      elapsed: number;
      duration: number;
    }
);
export interface RestStartOptions {
  wakeAtGameTimestamp?: number;
  sleepOnsetGameSeconds?: number;
}
const RESTING_JOBS: ReadonlySet<LongJob['jobType']> = new Set(['rest', 'sleep']);
/** Strike jobs land blow by blow with a held tool, which they own and which keeps the body from other work. */
type StrikeJobType = 'forceDoor' | 'cutCell';
const STRIKE_JOBS: ReadonlySet<LongJob['jobType']> = new Set<StrikeJobType>(['forceDoor', 'cutCell']);
export const isStrikeJob = (jobType: LongJob['jobType']): jobType is StrikeJobType => STRIKE_JOBS.has(jobType);
/**
 * Forcing always runs at 1×: it trades time against noise, so each blow must sound and draw attention as it
 * lands. A cut compresses like taking furniture apart.
 */
type OneXJobType = 'forceDoor';
const ONE_X_JOBS: ReadonlySet<LongJob['jobType']> = new Set<OneXJobType>(['forceDoor']);
export const alwaysRunsAt1x = (jobType: LongJob['jobType']): jobType is OneXJobType => ONE_X_JOBS.has(jobType);
/** Jobs without a cap of their own share crafting's, as they are hands-on work of the same pace. */
const compressionCapOf = (jobType: Exclude<LongJob['jobType'], OneXJobType>): keyof CompressionCaps =>
  jobType === 'cutCell' ? 'craft' : jobType;
/** Why a running strike job keeps the body from other work. */
export const strikeJobRefusal = (registry: Pick<Registry, 'ui'>, job: LongJob | undefined): string | undefined => {
  if (!job || job.stopped) {
    return undefined;
  }
  switch (job.jobType) {
    case 'forceDoor':
      return coreMessage(registry, 'busyForcing');
    case 'cutCell':
      return coreMessage(registry, 'busyCutting');
    default:
      return undefined;
  }
};
const restActionRefusal = (registry: Pick<Registry, 'ui'>, job: LongJob | undefined): string | undefined => {
  if (!job || job.stopped) {
    return undefined;
  }
  switch (job.jobType) {
    case 'craft':
      return coreMessage(registry, 'busyCrafting');
    case 'reading':
      return coreMessage(registry, 'busyReading');
    default:
      return strikeJobRefusal(registry, job);
  }
};
/**
 * The one sum of a cut's work towards its next strike, as of working `from`–`to`: what it had, plus the part of that
 * span the strike takes, at the pace that part ran at. Admission and settlement both read it, so neither counts a span
 * twice or prices one at another pace.
 */
const strikeWork = (
  clock: ClockConversion,
  job: Extract<LongJob, { jobType: 'cutCell' }>,
  from: number,
  to: number,
): StrikeProgress & { workedSimSeconds: number } => {
  const workedSimSeconds = Math.min(to - from, job.strikeIntervalSimSeconds - job.sinceStrike);
  return {
    simSeconds: job.sinceStrike + workedSimSeconds,
    gameSeconds: job.strikeGameSeconds + gameSecondsOver(clock, workedSimSeconds, from + workedSimSeconds),
    workedSimSeconds,
  };
};
const restStartTimingRefusal = (
  kind: RestKind,
  calendar: number,
  { wakeAtGameTimestamp, sleepOnsetGameSeconds }: RestStartOptions,
): string | undefined => {
  if (wakeAtGameTimestamp !== undefined && (kind !== 'sleep' || !(wakeAtGameTimestamp > calendar))) {
    return 'Invalid wake time';
  }
  if (
    sleepOnsetGameSeconds !== undefined &&
    (kind !== 'sleep' || !Number.isFinite(sleepOnsetGameSeconds) || sleepOnsetGameSeconds <= 0)
  ) {
    return 'Invalid sleep onset time';
  }
  return undefined;
};
export interface ReadingActionHooks {
  owns: (bookUid: number) => boolean;
  validate: (bookUid: number) => string | undefined;
  duration: (bookUid: number) => number | undefined;
  finish: (bookUid: number) => void;
}
export interface DoorForcingHooks {
  validate: (entityUid: number, toolUid: number, method: string) => string | undefined;
  strike: (entityUid: number, toolUid: number, method: string, time: number) => void;
  finish: (entityUid: number, toolUid: number, method: string) => string | undefined;
}
/** What one cutting strike did: the cell broke, the cut goes on, or it stops for the reason given. */
export type CutStrikeResult = 'cut' | 'going' | { stop: string };
export interface CellCuttingHooks {
  /** Why the tool can't go on cutting the cell; Start, resume and every tick ask it. */
  validate: (cell: Readonly<Vec3>, toolUid: number) => string | undefined;
  strike: (cell: Readonly<Vec3>, toolUid: number, workedGameSeconds: number) => CutStrikeResult;
  /** The strikes left until the cell breaks, if this tool breaks it within `atMost`. */
  strikesLeft: (cell: Readonly<Vec3>, toolUid: number, atMost: number) => number | undefined;
}
export interface TreatmentActionHooks {
  validate: (region: BodyRegion, itemUid: number, itemType: string) => string | undefined;
  finish: (region: BodyRegion, itemUid: number, itemType: string) => string | true;
}
export interface LongActionState {
  job: LongJob | null;
  /** The hour of day (0–23) an alarm sleep wakes at; unset sleeps until rested. */
  wakeGameHour?: number;
}
/** Per-kind effects stay in the native craft owner, never in saved closures. */
export interface CraftRepair {
  target: WorkTarget;
  amount: number;
}
export interface CraftActionHooks {
  /** `judged` lets a preview share verdicts between plans; a command passes none. */
  admit: (plan: WorkPlan, repair?: CraftRepair, judged?: PreviewVerdicts) => ActionRefusal | undefined;
  begin: (plan: WorkPlan, repair?: CraftRepair) => number | undefined;
  owns: (uid: number) => boolean;
  /** `running` asks about the job as it goes; without it, about starting or continuing it. */
  validate: (uid: number, running?: boolean) => ActionRefusal | undefined;
  /** What a Continue asks beyond `validate`, being too dear for a view to ask of a job it lists. */
  continueRefusal: (uid: number) => ActionRefusal | undefined;
  /** Brings whatever moves work besides the worker to now. */
  settle: () => void;
  /** Chooses what a continued job runs on. */
  resume: (uid: number) => void;
  advance: (uid: number, gameSeconds: number) => boolean;
  /**
   * The Game seconds a job has left, counted from `since`, a Sim time, when something besides the worker moves it, and
   * from the job's last tick otherwise.
   */
  remaining: (uid: number) => { gameSeconds: number; since?: number } | undefined;
  finish: (uid: number) => ActionRefusal | undefined;
  cancel: (uid: number) => void;
  /**
   * The player takes up a job that has passed every check: a new one, or a paused one by its work item. Returns why
   * they can't go on after laying hands on its piece.
   */
  handle: (job: number | { plan: WorkPlan; repair?: CraftRepair | undefined }) => ActionRefusal | undefined;
}
const validateRest = (job: Extract<LongJob, { jobType: RestKind }>): void => {
  const { rest, elapsed } = job;
  if (
    'workUid' in job ||
    !Number.isFinite(elapsed) ||
    elapsed < 0 ||
    !rest ||
    rest.kind !== job.jobType ||
    !Number.isFinite(rest.rate) ||
    !Number.isFinite(rest.startFatigue) ||
    rest.startFatigue < 0 ||
    (rest.wakeAtGameTimestamp !== undefined && (rest.kind !== 'sleep' || !Number.isFinite(rest.wakeAtGameTimestamp))) ||
    (rest.sleepOnset !== undefined &&
      (rest.kind !== 'sleep' ||
        !Number.isFinite(rest.sleepOnset.durationGameSeconds) ||
        rest.sleepOnset.durationGameSeconds <= 0 ||
        !Number.isFinite(rest.sleepOnset.elapsedGameSeconds) ||
        rest.sleepOnset.elapsedGameSeconds < 0 ||
        rest.sleepOnset.elapsedGameSeconds > rest.sleepOnset.durationGameSeconds)) ||
    !Number.isSafeInteger(rest.furnitureUid) ||
    rest.furnitureUid < 1
  ) {
    throw new Error('Invalid rest descriptor');
  }
};

// A resumed pry keeps its progress and strike cursor under the new plan, which a skill gain can shorten, so
// progress may pass the duration and the next strike may lie beyond one interval until the next tick.
const validateForcing = (job: Extract<LongJob, { jobType: 'forceDoor' }>): void => {
  if (
    typeof job.method !== 'string' ||
    job.method.length === 0 ||
    !Number.isSafeInteger(job.entityUid) ||
    job.entityUid < 1 ||
    !Number.isSafeInteger(job.toolUid) ||
    job.toolUid < 1 ||
    !Number.isFinite(job.elapsed) ||
    job.elapsed < 0 ||
    !Number.isFinite(job.duration) ||
    job.duration <= 0 ||
    !Number.isFinite(job.strikeInterval) ||
    job.strikeInterval <= 0 ||
    !Number.isFinite(job.nextStrike) ||
    job.nextStrike <= job.elapsed
  ) {
    throw new Error('Invalid forcing descriptor');
  }
};

const validateCutting = (job: Extract<LongJob, { jobType: 'cutCell' }>): void => {
  if (
    !(
      Array.isArray(job.cell) &&
      job.cell.length === 3 &&
      job.cell.every(Number.isSafeInteger) &&
      Number.isSafeInteger(job.toolUid)
    ) ||
    job.toolUid < 1 ||
    !Number.isFinite(job.strikeIntervalSimSeconds) ||
    job.strikeIntervalSimSeconds <= 0 ||
    !Number.isFinite(job.sinceStrike) ||
    job.sinceStrike < 0 ||
    job.sinceStrike >= job.strikeIntervalSimSeconds ||
    !Number.isFinite(job.strikeGameSeconds) ||
    job.strikeGameSeconds < 0
  ) {
    throw new Error('Invalid cutting descriptor');
  }
};

const validateTreatment = (job: Extract<LongJob, { jobType: 'treatment' }>): void => {
  if (
    !(BODY_REGIONS.includes(job.region) && Number.isSafeInteger(job.itemUid)) ||
    job.itemUid < 1 ||
    typeof job.itemType !== 'string' ||
    job.itemType.length === 0 ||
    !Number.isFinite(job.elapsed) ||
    job.elapsed < 0 ||
    !Number.isFinite(job.duration) ||
    job.duration <= 0 ||
    job.elapsed > job.duration
  ) {
    throw new Error('Invalid treatment descriptor');
  }
};

const validateReading = (job: Extract<LongJob, { jobType: 'reading' }>): void => {
  if (
    !Number.isSafeInteger(job.bookUid) ||
    job.bookUid < 1 ||
    !Number.isFinite(job.elapsed) ||
    job.elapsed < 0 ||
    !Number.isFinite(job.duration) ||
    job.duration <= 0 ||
    job.elapsed > job.duration ||
    'rest' in job
  ) {
    throw new Error('Invalid reading descriptor');
  }
};

export const validateLongJob = (job: LongJob | null, time: number): void => {
  if (job === null) {
    return;
  }
  // A due scheduler tick may run within its float slack just beyond the frame target.
  if (
    !Number.isFinite(job.last) ||
    job.last < 0 ||
    job.last > time + SCHEDULER_TIME_EPSILON ||
    typeof job.stopped !== 'boolean'
  ) {
    throw new Error('Invalid long action cursor');
  }
  switch (job.jobType) {
    case 'craft':
      if (!Number.isSafeInteger(job.workUid) || job.workUid < 1 || 'rest' in job || 'elapsed' in job) {
        throw new Error('Invalid craft descriptor');
      }
      return;
    case 'wait':
      if ('rest' in job || 'elapsed' in job) {
        throw new Error('Invalid wait descriptor');
      }
      return;
    case 'reading':
      validateReading(job);
      return;
    case 'forceDoor':
      validateForcing(job);
      return;
    case 'cutCell':
      validateCutting(job);
      return;
    case 'treatment':
      validateTreatment(job);
      return;
    case 'rest':
    case 'sleep':
      validateRest(job);
      return;
    default:
      throw new Error('Unknown long action kind');
  }
};

const validateWakeGameHour = (wakeGameHour: number | undefined): void => {
  if (wakeGameHour !== undefined && !(Number.isSafeInteger(wakeGameHour) && wakeGameHour >= 0 && wakeGameHour < 24)) {
    throw new Error('Invalid wake hour');
  }
};

export class LongActions {
  private current: LongJob | undefined;
  craft: CraftActionHooks | undefined;
  reading: ReadingActionHooks | undefined;
  forcing: DoorForcingHooks | undefined;
  cutting: CellCuttingHooks | undefined;
  treatment: TreatmentActionHooks | undefined;
  notice: (refusal: ActionRefusal) => void = () => undefined;
  /**
   * The hour of day (0–23) the player set to wake at, or undefined to sleep until rested. It is
   * saved, so Continue and a replay starting after it was set keep it.
   */
  wakeGameHour: number | undefined;
  private readonly sim: Simulation;
  constructor(sim: Simulation) {
    this.sim = sim;
  }
  private bodyActionRefusal(): string | undefined {
    return this.sim.actionRefusal;
  }
  /**
   * Forcing runs at 1×, and so do treatment, crafting, reading and cutting while the body refuses compression: a
   * bleeding player must still be able to treat the wound or make something to treat it (`packages/deadvox/DESIGN.md`, "Bleeding").
   */
  runsUncompressed(jobType: LongJob['jobType']): boolean {
    return (
      alwaysRunsAt1x(jobType) ||
      (RUN_AT_1X_WHILE_COMPRESSION_REFUSED.has(jobType) && this.sim.body.compressionRefusal !== undefined)
    );
  }
  /** Drops to 1× for an uncompressed job, or asks for compression; returns why compression was refused. */
  private startTiming(jobType: LongJob['jobType']): string | undefined {
    if (alwaysRunsAt1x(jobType) || this.runsUncompressed(jobType)) {
      this.sim.compression.stop();
      this.sim.compression.snap();
      return undefined;
    }
    const result = this.sim.compressLongAction(compressionCapOf(jobType));
    return result.ok ? undefined : result.reason;
  }
  get job(): Readonly<LongJob> | undefined {
    return this.current;
  }
  /**
   * The Sim time the running work ends at as things stand, if it has a known end. Work that is slowed or refused ends
   * later or not at all; the step that ends here only finds that out.
   */
  endsAt(): number | undefined {
    const job = this.current;
    if (!job || job.stopped || !(this.sim.compression.active || this.runsUncompressed(job.jobType))) {
      return undefined;
    }
    // Worked out afresh each time: whatever moves the work between ticks, a restored run must forecast the same end.
    const end = this.workEnd(job);
    // Work with nothing left still needs a tick after its cursor to be done.
    const soonest = job.forecastMissed ? MIN_STEP_AFTER_MISS : WORK_END_SLACK;
    return end === undefined ? undefined : Math.max(end, job.last + soonest);
  }
  private workEnd(job: LongJob): number | undefined {
    const { clock } = this.sim;
    const afterGameSeconds = (from: number, seconds: number): number =>
      simTimeAtElapsed(clock, elapsedGameSeconds(clock, from) + seconds);
    switch (job.jobType) {
      case 'craft': {
        const left = this.craft?.remaining(job.workUid);
        return left && afterGameSeconds(left.since ?? job.last, left.gameSeconds);
      }
      case 'reading':
        return afterGameSeconds(job.last, job.duration - job.elapsed);
      case 'forceDoor':
      case 'treatment':
        return job.last + job.duration - job.elapsed;
      case 'cutCell': {
        const atMost = Math.floor(LONG_ACTION_MAX_STEP / job.strikeIntervalSimSeconds) + 1;
        const strikes = this.cutting?.strikesLeft(job.cell, job.toolUid, atMost);
        return strikes === undefined ? undefined : job.last + strikes * job.strikeIntervalSimSeconds - job.sinceStrike;
      }
      case 'rest':
      case 'sleep': {
        const wake = job.rest.wakeAtGameTimestamp;
        return wake === undefined ? undefined : simTimeAtElapsed(clock, wake - clock.start);
      }
      default:
        return undefined;
    }
  }
  get rest(): RestAction | undefined {
    const job = this.current;
    return job &&
      (job.jobType === 'rest' || job.jobType === 'sleep') &&
      (!job.stopped || this.sim.compression.interruption !== undefined)
      ? job.rest
      : undefined;
  }
  get restRate(): number | undefined {
    const { rest } = this;
    return this.current && !this.current.stopped && this.sim.compression.active && !rest?.sleepOnset
      ? rest?.rate
      : undefined;
  }
  /** Asleep: sleep onset has finished and recovery runs at the body's sleep factor. */
  get asleep(): boolean {
    return this.restRate !== undefined && this.rest?.kind === 'sleep';
  }
  snapshotState(): Readonly<LongActionState> {
    const staleStoppedReading =
      this.current?.jobType === 'reading' &&
      this.current.stopped &&
      this.reading !== undefined &&
      !this.reading.owns(this.current.bookUid);
    const job = this.current && !staleStoppedReading ? structuredClone(this.current) : null;
    const { wakeGameHour } = this;
    return freezeSnapshot({ job, ...(wakeGameHour === undefined ? {} : { wakeGameHour }) });
  }
  restoreState(state: LongActionState): void {
    validateLongJob(state.job, this.sim.time);
    validateWakeGameHour(state.wakeGameHour);
    const reason = this.restoredOwnerRefusal(state.job);
    if (reason) {
      throw new Error(refusalText(reason));
    }
    this.current = state.job === null ? undefined : structuredClone(state.job);
    this.wakeGameHour = state.wakeGameHour;
    this.restoreCompressionCap();
  }
  private restoredOwnerRefusal(job: LongJob | null): ActionRefusal | undefined {
    if (job?.jobType === 'craft' && !this.craft?.owns(job.workUid)) {
      return 'Missing craft work item';
    }
    if (job?.jobType === 'reading' && !this.reading?.owns(job.bookUid)) {
      return 'Missing reading book';
    }
    // A cut's cell may stand in a column that streams in after the restore, so its first tick asks instead.
    return job?.jobType === 'forceDoor' || job?.jobType === 'treatment' ? this.validateOwner(job) : undefined;
  }
  /** A restored running action compresses up to its own cap, not the default. */
  private restoreCompressionCap(): void {
    const job = this.current;
    if (job && !job.stopped && !alwaysRunsAt1x(job.jobType) && this.sim.compression.active) {
      this.sim.compressLongAction(compressionCapOf(job.jobType));
    }
  }
  startWait(): string | undefined {
    const actionRefusal = this.bodyActionRefusal();
    if (actionRefusal) {
      return actionRefusal;
    }
    if (this.current && !this.current.stopped) {
      return coreMessage(this.sim.registry, 'busy');
    }
    const result = this.sim.compressLongAction('wait');
    if (!result.ok) {
      return result.reason;
    }
    this.current = { jobType: 'wait', stopped: false, last: this.sim.time };
    return undefined;
  }
  startRest(kind: RestKind, rate: number, furnitureUid: number, options: RestStartOptions = {}): string | undefined {
    const { wakeAtGameTimestamp, sleepOnsetGameSeconds } = options;
    const actionRefusal = this.bodyActionRefusal() ?? restStartTimingRefusal(kind, this.sim.calendar, options);
    if (actionRefusal) {
      return actionRefusal;
    }
    if (wakeAtGameTimestamp === undefined && this.sim.needs.fatigue <= 0) {
      return coreMessage(this.sim.registry, 'notTired');
    }
    const currentActionRefusal = restActionRefusal(this.sim.registry, this.current);
    if (currentActionRefusal) {
      return currentActionRefusal;
    }
    const result = this.sim.compressLongAction(kind);
    if (!result.ok) {
      return result.reason;
    }
    this.current = {
      jobType: kind,
      stopped: false,
      last: this.sim.time,
      elapsed: 0,
      rest: {
        kind,
        furnitureUid,
        rate,
        startFatigue: this.sim.needs.fatigue,
        ...(wakeAtGameTimestamp === undefined ? {} : { wakeAtGameTimestamp }),
        ...(sleepOnsetGameSeconds === undefined
          ? {}
          : {
              sleepOnset: { durationGameSeconds: sleepOnsetGameSeconds, elapsedGameSeconds: 0 },
            }),
      },
    };
    return undefined;
  }
  /** Hands on a craft job, after every check, so a refused start leaves the player untouched. */
  private takeUp(job: Parameters<CraftActionHooks['handle']>[0]): ActionRefusal | undefined {
    const reason = this.craft!.handle(job);
    if (reason) {
      this.sim.compression.stop();
      this.sim.compression.snap();
      return reason;
    }
    // What the hands met may have opened a wound, which refuses compression.
    return this.startTiming('craft');
  }
  /** What the body and a job already running say against a new work job, which `beginCraft` asks before it admits. */
  beginRefusal(plan: WorkPlan, repair?: CraftRepair): ActionRefusal | undefined {
    const actionRefusal = this.bodyActionRefusal();
    if (actionRefusal) {
      return actionRefusal;
    }
    if (!this.craft) {
      return 'Missing craft action owner';
    }
    if (this.current?.jobType === 'craft' && !this.current.stopped) {
      return coreMessage(this.sim.registry, 'otherCraft');
    }
    if (repair && plan.kind !== 'craft') {
      return 'A disassembly cannot repair an item';
    }
    if (this.current?.jobType === 'reading' && !this.current.stopped) {
      return coreMessage(this.sim.registry, 'busyReading');
    }
    return strikeJobRefusal(this.sim.registry, this.current);
  }
  /** Admit and secure compression before any structural escrow effect. */
  beginCraft(plan: WorkPlan, repair?: CraftRepair): ActionRefusal | undefined {
    const blocked = this.beginRefusal(plan, repair);
    if (blocked || !this.craft) {
      return blocked;
    }
    const reason = this.craft.admit(plan, repair);
    if (reason) {
      return reason;
    }
    const refusal = this.startTiming('craft') ?? this.takeUp({ plan, repair });
    if (refusal) {
      return refusal;
    }
    this.craft.settle();
    let uid: number | undefined;
    try {
      uid = this.craft.begin(plan, repair);
    } catch (error) {
      this.stop();
      throw error;
    }
    if (uid === undefined) {
      this.stop();
      return coreMessage(this.sim.registry, 'materialsChanged');
    }
    const job: LongJob = { jobType: 'craft', stopped: false, last: this.sim.time, workUid: uid };
    this.current = job;
    this.craft.settle();
    // A zero-time job is whole at Start; left to the next tick, it would show as running for a moment.
    if (this.advanceJob(job, 0, this.sim.time)) {
      this.complete(job);
    }
    return undefined;
  }
  /** Release a legal unreferenced/stopped work item through its native effect owner. */
  cancelCraft(workUid: number): string | undefined {
    if (!this.craft?.owns(workUid)) {
      return coreMessage(this.sim.registry, 'gone');
    }
    if (this.current?.jobType === 'craft' && this.current.workUid === workUid) {
      this.cancel();
      return this.craft.owns(workUid) ? this.sim.compression.interruption : undefined;
    }
    try {
      this.craft.cancel(workUid);
    } catch (error) {
      return error instanceof Error ? error.message : 'Cannot return the inputs';
    }
    return undefined;
  }
  beginForcing(
    entityUid: number,
    toolUid: number,
    {
      method,
      durationSimSeconds: duration,
      strikeIntervalSimSeconds: strikeInterval,
    }: { method: string; durationSimSeconds: number; strikeIntervalSimSeconds: number },
  ): string | undefined {
    const actionRefusal = this.bodyActionRefusal();
    if (actionRefusal) {
      return actionRefusal;
    }
    if (!this.forcing) {
      return 'Missing forcing action owner';
    }
    if (this.current && !this.current.stopped) {
      return coreMessage(this.sim.registry, 'busy');
    }
    const reason = this.forcing.validate(entityUid, toolUid, method);
    if (reason) {
      return reason;
    }
    if (
      !(method && Number.isFinite(duration)) ||
      duration <= 0 ||
      !Number.isFinite(strikeInterval) ||
      strikeInterval <= 0
    ) {
      return 'Invalid forcing time';
    }
    const previous =
      this.current?.jobType === 'forceDoor' &&
      this.current.entityUid === entityUid &&
      this.current.toolUid === toolUid &&
      this.current.method === method
        ? this.current
        : undefined;
    this.sim.compression.stop();
    this.sim.compression.snap();
    this.current = {
      jobType: 'forceDoor',
      method,
      stopped: false,
      last: this.sim.time,
      entityUid,
      toolUid,
      elapsed: previous?.elapsed ?? 0,
      duration,
      strikeInterval,
      nextStrike: previous?.nextStrike ?? strikeInterval,
    };
    return undefined;
  }
  /** The first strike lands one interval in; resuming the same tool on the same cell keeps its strike cursor. */
  beginCutting(cell: Readonly<Vec3>, toolUid: number, strikeIntervalSimSeconds: number): string | undefined {
    const actionRefusal = this.bodyActionRefusal();
    if (actionRefusal) {
      return actionRefusal;
    }
    if (!this.cutting) {
      return 'Missing cutting action owner';
    }
    if (this.current && !this.current.stopped) {
      return coreMessage(this.sim.registry, 'busy');
    }
    const reason = this.cutting.validate(cell, toolUid);
    if (reason) {
      return reason;
    }
    if (!Number.isFinite(strikeIntervalSimSeconds) || strikeIntervalSimSeconds <= 0) {
      return 'Invalid cutting time';
    }
    const progress = this.strikeProgress(cell, toolUid, strikeIntervalSimSeconds);
    const refusal = this.startTiming('cutCell');
    if (refusal) {
      return refusal;
    }
    this.current = {
      jobType: 'cutCell',
      stopped: false,
      last: this.sim.time,
      cell: [cell[0], cell[1], cell[2]],
      toolUid,
      strikeIntervalSimSeconds,
      sinceStrike: progress?.simSeconds ?? 0,
      strikeGameSeconds: progress?.gameSeconds ?? 0,
    };
    return undefined;
  }
  beginTreatment(region: BodyRegion, itemUid: number, itemType: string, duration: number): string | undefined {
    const actionRefusal = this.bodyActionRefusal();
    if (actionRefusal) {
      return actionRefusal;
    }
    if (!this.treatment) {
      return 'Missing treatment owner';
    }
    const reason = this.treatment.validate(region, itemUid, itemType);
    if (reason) {
      return reason;
    }
    if (this.current && !this.current.stopped) {
      return coreMessage(this.sim.registry, 'busy');
    }
    if (!Number.isFinite(duration) || duration <= 0) {
      return 'Invalid treatment time';
    }
    const refusal = this.startTiming('treatment');
    if (refusal) {
      return refusal;
    }
    const elapsed =
      this.current?.jobType === 'treatment' &&
      this.current.region === region &&
      this.current.itemUid === itemUid &&
      this.current.itemType === itemType
        ? this.current.elapsed
        : 0;
    this.current = {
      jobType: 'treatment',
      stopped: false,
      last: this.sim.time,
      region,
      itemUid,
      itemType,
      elapsed,
      duration,
    };
    return undefined;
  }
  beginReading(bookUid: number): string | undefined {
    const actionRefusal = this.bodyActionRefusal();
    if (actionRefusal) {
      return actionRefusal;
    }
    if (!this.reading) {
      return 'Missing reading action owner';
    }
    if (this.current && !this.current.stopped) {
      return coreMessage(this.sim.registry, 'busy');
    }
    const reason = this.reading.validate(bookUid);
    if (reason) {
      return reason;
    }
    const duration = this.reading.duration(bookUid);
    if (duration === undefined || !Number.isFinite(duration) || duration <= 0) {
      return 'Invalid reading time';
    }
    const refusal = this.startTiming('reading');
    if (refusal) {
      return refusal;
    }
    const elapsed = this.current?.jobType === 'reading' && this.current.bookUid === bookUid ? this.current.elapsed : 0;
    this.current = { jobType: 'reading', stopped: false, last: this.sim.time, bookUid, elapsed, duration };
    return undefined;
  }
  /** Starting or going on with a stopped job: its dear proof, then the clock, then the work into hand. */
  private beginContinued(workUid: number): ActionRefusal | undefined {
    return this.craft!.continueRefusal(workUid) ?? this.startTiming('craft') ?? this.takeUp(workUid);
  }

  startCraft(workUid: number): ActionRefusal | undefined {
    const actionRefusal = this.bodyActionRefusal();
    if (actionRefusal) {
      return actionRefusal;
    }
    const reason = this.craft?.validate(workUid);
    if (!this.craft || reason) {
      return reason ?? 'Missing craft action owner';
    }
    if (this.current?.jobType === 'reading' && !this.current.stopped) {
      return coreMessage(this.sim.registry, 'busyReading');
    }
    if (this.current?.jobType === 'treatment' && !this.current.stopped) {
      return coreMessage(this.sim.registry, 'busyTreating');
    }
    const striking = strikeJobRefusal(this.sim.registry, this.current);
    if (striking) {
      return striking;
    }
    if (this.current && this.current.jobType === 'craft' && !this.current.stopped && this.current.workUid !== workUid) {
      return coreMessage(this.sim.registry, 'otherCraft');
    }
    // Going on with a job that never paused is no new start.
    const running = this.current?.jobType === 'craft' && !this.current.stopped;
    const refusal = running ? this.startTiming('craft') : this.beginContinued(workUid);
    if (refusal) {
      return refusal;
    }
    this.craft.settle();
    this.craft.resume(workUid);
    this.current = { jobType: 'craft', stopped: false, last: this.sim.time, workUid };
    this.craft.settle();
    return undefined;
  }
  resume(): ActionRefusal | undefined {
    const job = this.current;
    if (!job) {
      return undefined;
    }
    const actionRefusal = this.bodyActionRefusal();
    if (actionRefusal) {
      return actionRefusal;
    }
    if (this.discardMissingStoppedReading()) {
      return undefined;
    }
    const reason =
      this.validateOwner(job) ??
      (job.jobType === 'craft' && job.stopped ? this.craft!.continueRefusal(job.workUid) : undefined);
    if (reason) {
      return reason;
    }
    const refusal =
      this.startTiming(job.jobType) ?? (job.jobType === 'craft' && job.stopped ? this.takeUp(job.workUid) : undefined);
    if (refusal) {
      return refusal;
    }
    this.settlePower(job);
    if (job.jobType === 'craft') {
      this.craft!.resume(job.workUid);
    }
    job.stopped = false;
    job.last = this.sim.time;
    job.forecastMissed = false;
    this.settlePower(job);
    return undefined;
  }
  private discardMissingStoppedReading(): boolean {
    const job = this.current;
    if (job?.jobType !== 'reading' || !job.stopped || !this.reading || this.reading.owns(job.bookUid)) {
      return false;
    }
    this.current = undefined;
    this.sim.compression.stop();
    return true;
  }
  cancelWaitForMovement(action: string): boolean {
    if (this.current?.jobType !== 'wait' || !WAIT_CANCELLING_MOVEMENTS.has(action)) {
      return false;
    }
    this.stop();
    return true;
  }
  /** No payload is discarded. A second Stop cannot spend more time. */
  stop(): void {
    this.advance(this.sim.time);
    if (this.current?.jobType === 'wait') {
      this.current = undefined;
    } else if (this.current) {
      this.current.stopped = true;
    }
    this.sim.compression.stop();
    if (this.current) {
      this.settlePower(this.current);
    }
  }
  /**
   * An interruption stops the scheduler before the work's own tick, so what it worked since its cursor is credited
   * here. Nothing is finished: work then due is done by its first tick after Continue.
   */
  creditRunning(): void {
    const job = this.current;
    if (!job) {
      return;
    }
    this.settlePower(job);
    // Strike work is left alone: a strike lands, burns gas and can be refused only on the job's own tick.
    if (!(job.stopped || isStrikeJob(job.jobType)) && this.sim.time > job.last) {
      this.workTo(job, this.sim.time);
    }
  }
  interruptExposure(reason: string): void {
    const job = this.current;
    if (job && !job.stopped) {
      this.creditRunning();
      this.stopOrInterrupt(job, reason);
    }
  }
  interruptUncompressed(reason: string): void {
    const job = this.current;
    if (!job || job.stopped || !this.runsUncompressed(job.jobType)) {
      return;
    }
    this.advance(this.sim.time);
    if (this.current === job && !job.stopped) {
      this.stopWithNotice(job, reason);
    }
  }
  /** A machine's progress and draw follow power, so it is brought to now wherever a craft starts or stops running. */
  private settlePower(job: LongJob): void {
    if (job.jobType === 'craft') {
      this.craft?.settle();
    }
  }
  cancel(): void {
    const job = this.current;
    if (job) {
      this.settlePower(job);
    }
    this.current = undefined; // Clear before the effect: reentry cannot return inputs twice.
    this.sim.compression.stop();
    if (job?.jobType === 'craft') {
      try {
        this.craft?.cancel(job.workUid);
      } catch (error) {
        this.failedEffect(job, error);
      }
      this.settlePower(job);
    }
  }
  /** Cancels the job that names a piece of furniture: a door it forces, what it rests on, or the work it holds. */
  cancelNaming(entity: BlockEntity): void {
    const job = this.current;
    let names = false;
    if (job?.jobType === 'forceDoor') {
      names = job.entityUid === entity.uid;
    } else if (job?.jobType === 'rest' || job?.jobType === 'sleep') {
      names = job.rest.furnitureUid === entity.uid;
    } else if (job?.jobType === 'craft') {
      names = job.workUid === entity.work?.uid;
    }
    if (names) {
      this.cancel();
    }
  }
  private failedEffect(job: LongJob, error: unknown): void {
    // Native effects preflight before structural transfer; a refusal retains the owned work.
    this.current = job;
    let reason: ActionRefusal = 'Action effect refused';
    if (error instanceof RefusalError) {
      reason = error.refusal;
    } else if (error instanceof Error) {
      reason = error.message;
    }
    this.stopOrInterrupt(job, reason);
  }
  /**
   * Stops with a notice and no prompt, leaving the player free to move: an uncompressed job has no prompt to wait on,
   * and a job its own owner refuses, such as a cut whose torch ran dry, cannot go on by Continue alone.
   */
  private stopWithNotice(job: LongJob, reason: ActionRefusal): void {
    this.settlePower(job);
    job.stopped = true;
    this.sim.compression.stop();
    this.sim.compression.snap();
    this.settlePower(job);
    this.notice(reason);
  }
  private stopOrInterrupt(job: LongJob, reason: ActionRefusal): void {
    if (this.runsUncompressed(job.jobType)) {
      this.stopWithNotice(job, reason);
    } else {
      this.settlePower(job);
      job.stopped = true;
      this.sim.compression.interrupt(refusalText(reason));
      this.settlePower(job);
    }
  }
  syncInterruption(): void {
    const job = this.current;
    if (!job || this.sim.compression.active) {
      return;
    }
    const reason = this.sim.compression.interruption;
    if (alwaysRunsAt1x(job.jobType) || this.runsUncompressed(job.jobType)) {
      if (reason !== undefined) {
        this.stopWithNotice(job, reason);
      }
      return;
    }
    if (job.jobType === 'sleep' && reason !== undefined) {
      const wasFallingAsleep = job.rest.sleepOnset !== undefined;
      this.current = undefined;
      this.sim.compression.stop();
      this.notice(coreMessage(this.sim.registry, wasFallingAsleep ? 'cantFallAsleep' : 'wokenBy', { reason }));
      return;
    }
    // A job bleeding held at 1× compresses again once the body allows it, rather than stopping.
    if (
      reason === undefined &&
      !job.stopped &&
      RUN_AT_1X_WHILE_COMPRESSION_REFUSED.has(job.jobType) &&
      this.sim.compressLongAction(compressionCapOf(job.jobType)).ok
    ) {
      return;
    }
    job.stopped = true;
    this.settlePower(job);
  }
  private validateOwner(job: LongJob): ActionRefusal | undefined {
    switch (job.jobType) {
      case 'craft':
        return this.craft ? this.craft.validate(job.workUid, !job.stopped) : 'Missing craft action owner';
      case 'reading':
        return this.reading ? this.reading.validate(job.bookUid) : 'Missing reading action owner';
      case 'forceDoor':
        return this.forcing
          ? this.forcing.validate(job.entityUid, job.toolUid, job.method)
          : 'Missing forcing action owner';
      case 'cutCell':
        return this.cutting ? this.cutting.validate(job.cell, job.toolUid) : 'Missing cutting action owner';
      case 'treatment':
        return this.treatment
          ? this.treatment.validate(job.region, job.itemUid, job.itemType)
          : 'Missing treatment action owner';
      default:
        return undefined;
    }
  }
  /** Works a job from its cursor to `time`; true when that ends it. */
  private workTo(job: LongJob, time: number): boolean {
    const fromTime = job.last;
    const simSecondsElapsed = Math.max(0, time - fromTime);
    const elapsed =
      isStrikeJob(job.jobType) || job.jobType === 'treatment'
        ? simSecondsElapsed
        : gameSecondsOver(this.sim.clock, simSecondsElapsed, time);
    job.last = time;
    return this.advanceJob(job, elapsed, fromTime);
  }
  private advanceJob(job: LongJob, seconds: number, fromTime: number): boolean {
    if (job.jobType === 'forceDoor') {
      const previous = job.elapsed;
      job.elapsed = workedTo(previous + seconds, job.duration);
      while (job.nextStrike <= job.elapsed) {
        const time = fromTime + (job.nextStrike - previous);
        this.forcing!.strike(job.entityUid, job.toolUid, job.method, time);
        job.nextStrike += job.strikeInterval;
      }
      return job.elapsed === job.duration;
    }
    if (job.jobType === 'cutCell') {
      return this.advanceCutting(job, seconds, fromTime);
    }
    if (job.jobType === 'craft') {
      return this.craft!.advance(job.workUid, seconds);
    }
    if (job.jobType === 'reading' || job.jobType === 'treatment') {
      job.elapsed = workedTo(job.elapsed + seconds, job.duration);
      return job.elapsed === job.duration;
    }
    if (job.jobType === 'wait') {
      return false;
    }
    const { wakeAtGameTimestamp } = job.rest;
    // Tick lengths sum with rounding error, so an alarm due within the slack rings now.
    if (
      wakeAtGameTimestamp !== undefined &&
      calendarAt(this.sim.clock, job.last + WORK_END_SLACK) >= wakeAtGameTimestamp
    ) {
      return true;
    }
    if (job.rest.sleepOnset !== undefined) {
      job.rest.sleepOnset.elapsedGameSeconds = Math.min(
        job.rest.sleepOnset.durationGameSeconds,
        job.rest.sleepOnset.elapsedGameSeconds + seconds,
      );
      if (job.rest.sleepOnset.elapsedGameSeconds >= job.rest.sleepOnset.durationGameSeconds) {
        const { sleepOnset: _sleepOnset, ...rest } = job.rest;
        job.rest = rest;
      }
      return false;
    }
    job.elapsed += seconds;
    // An alarm wakes you at its time, with fatigue held at its floor of 0 once rested.
    return wakeAtGameTimestamp === undefined && this.sim.needs.fatigue <= 0;
  }
  /** Lands each strike due in `seconds`; the job ends when a strike breaks the cell, and stops when one is refused. */
  private advanceCutting(job: Extract<LongJob, { jobType: 'cutCell' }>, seconds: number, fromTime: number): boolean {
    let time = fromTime;
    const end = fromTime + seconds;
    for (;;) {
      const progress = strikeWork(this.sim.clock, job, time, end);
      // Tick lengths sum with rounding error, so a strike due within the slack lands now.
      if (progress.simSeconds < job.strikeIntervalSimSeconds - WORK_END_SLACK) {
        job.sinceStrike = progress.simSeconds;
        job.strikeGameSeconds = progress.gameSeconds;
        return false;
      }
      time += progress.workedSimSeconds;
      job.sinceStrike = 0;
      job.strikeGameSeconds = 0;
      const result = this.cutting!.strike(job.cell, job.toolUid, progress.gameSeconds);
      if (result === 'cut') {
        return true;
      }
      if (result !== 'going') {
        this.stopWithNotice(job, result.stop);
        return false;
      }
    }
  }
  /**
   * What the cut under way or stopped has worked towards its next strike, for this tool on this cell, including the
   * span a running cut has worked since its last tick, so its gas is admitted at the pace that span ran at.
   */
  strikeProgress(cell: Readonly<Vec3>, toolUid: number, strikeIntervalSimSeconds: number): StrikeProgress | undefined {
    const job = this.current;
    if (
      !(
        job?.jobType === 'cutCell' &&
        job.toolUid === toolUid &&
        job.strikeIntervalSimSeconds === strikeIntervalSimSeconds &&
        job.cell.every((value, axis) => value === cell[axis])
      )
    ) {
      return undefined;
    }
    const until = job.stopped ? job.last : Math.max(job.last, this.sim.time);
    const { simSeconds, gameSeconds } = strikeWork(this.sim.clock, job, job.last, until);
    return { simSeconds, gameSeconds };
  }
  private finishJob(job: LongJob): void {
    try {
      if (job.jobType === 'craft') {
        const reason = this.craft!.finish(job.workUid);
        if (reason) {
          this.notice(reason);
        }
      } else if (job.jobType === 'reading') {
        this.reading!.finish(job.bookUid);
      } else if (job.jobType === 'forceDoor') {
        const reason = this.forcing!.finish(job.entityUid, job.toolUid, job.method);
        if (reason) {
          throw new Error(reason);
        }
      } else if (job.jobType === 'treatment') {
        const reason = this.treatment!.finish(job.region, job.itemUid, job.itemType);
        if (reason !== true) {
          this.failedEffect(job, new Error(reason));
        }
      } else if (RESTING_JOBS.has(job.jobType)) {
        this.notice(coreMessage(this.sim.registry, 'rested'));
      }
    } catch (error) {
      this.failedEffect(job, error);
    }
  }
  advance(time: number): void {
    const job = this.current;
    if (!job) {
      return;
    }
    if (job.jobType === 'reading' && job.stopped && this.reading && !this.reading.owns(job.bookUid)) {
      this.current = undefined;
      this.sim.compression.stop();
      return;
    }
    const uncompressed = this.runsUncompressed(job.jobType);
    if (uncompressed && this.sim.compression.active) {
      this.sim.compression.stop();
      this.sim.compression.snap();
    }
    // A tick the scheduler still owes from before the work began, or was taken up again, moves it nowhere.
    if (job.stopped || !(uncompressed || this.sim.compression.active) || time <= job.last) {
      return;
    }
    const due = this.endsAt();
    this.settlePower(job);
    const { actionRefusal } = this.sim.body;
    if (actionRefusal) {
      this.stopOrInterrupt(job, actionRefusal);
      return;
    }
    const reason = this.validateOwner(job);
    if (reason) {
      this.stopWithNotice(job, reason);
      return;
    }
    if (this.workTo(job, time)) {
      this.complete(job);
    } else {
      job.forecastMissed = due !== undefined && time >= due - WORK_END_SLACK;
    }
  }
  private complete(job: LongJob): void {
    this.current = undefined;
    this.sim.compression.stop();
    this.finishJob(job);
    this.settlePower(job);
  }
}
