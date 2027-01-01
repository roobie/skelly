// Handling jobs are tagged data, not callbacks or object references. Their handlers
// live in the freshly-created runtime; a 1.9 snapshot omits pending jobs without
// mutating the running queue.

import { canonicalJson } from './canonicalJson.ts';
import { type CoreMessageKey, coreLabel, coreMessage, coreRefusal } from './coreText.ts';
import { bodyKit, describeTarget, type Inventory, type Location, type Target, type TargetState } from './inventory.ts';
import { defOf, type Item } from './items.ts';

export type JobValue = null | boolean | number | string | JobValue[] | { [key: string]: JobValue };
export interface JobParams {
  [key: string]: JobValue;
}

const isJobValue = (value: unknown, seen = new Set<object>()): value is JobValue => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (typeof value !== 'object') {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => isJobValue(item, seen))
    : Object.getPrototypeOf(value) === Object.prototype && Object.values(value).every((item) => isJobValue(item, seen));
  seen.delete(value);
  return valid;
};

interface JobBase {
  readonly label: string;
  /** Seconds. */
  duration: number;
  elapsed: number;
}

export interface MoveJob extends JobBase {
  readonly kind: 'move';
  readonly itemUid: number;
  readonly target: TargetState;
  readonly count: number;
}

export interface ActionJob extends JobBase {
  readonly kind: 'action';
  readonly jobType: string;
  readonly params: JobParams;
}

export type Job = MoveJob | ActionJob;

/** A snapshot intentionally cancels all pending jobs in its copy only. */
export interface HandlingQueueState {
  jobs: [];
}

export interface CompletedMove {
  readonly job: MoveJob;
  readonly source?: ReturnType<Inventory['locate']>;
  readonly sourceCount?: number;
}

export interface TickResult {
  done: Job[];
  failed: { job: Job; reason: string }[];
  completedMoves: CompletedMove[];
}

export interface MoveStart {
  readonly item: Item;
  readonly from: Location;
  readonly target: Target;
}

/** Why an item can't be moved from where it is held: in a job, fitted, or plugged in as a laid cable. */
const heldMessage = ({ kind }: Location): 'inWork' | 'fitted' | 'cablePluggedIn' | undefined => {
  if (kind === 'work' || kind === 'pieceWork' || kind === 'vehicleWork') {
    return 'inWork';
  }
  if (kind === 'slot' || kind === 'vehicle' || kind === 'housing') {
    return 'fitted';
  }
  return kind === 'cable' ? 'cablePluggedIn' : undefined;
};

export class HandlingQueue {
  readonly jobs: Job[] = [];
  private readonly inventory: Inventory;
  private readonly onMoveStart: ((move: MoveStart) => void) | undefined;
  private readonly onMoveComplete: ((move: MoveStart) => void) | undefined;
  private readonly handlers = new Map<string, (params: JobParams) => string | undefined>();
  private announced: MoveJob | undefined;

  constructor(
    inventory: Inventory,
    onMoveStart?: (move: MoveStart) => void,
    onMoveComplete?: (move: MoveStart) => void,
  ) {
    this.inventory = inventory;
    this.onMoveStart = onMoveStart;
    this.onMoveComplete = onMoveComplete;
  }

  /** Something is being handled: the player can't sprint and moves at half pace. */
  get busy(): boolean {
    return this.jobs.length > 0;
  }

  /** Seconds until the queue is empty. */
  get remaining(): number {
    return this.jobs.reduce((sum, job) => sum + job.duration - job.elapsed, 0);
  }

  /** Save-copy projection: no live jobs are advanced, canceled, or mutated. */
  snapshotCancelled(): Readonly<HandlingQueueState> {
    return Object.freeze({ jobs: Object.freeze([]) as [] });
  }

  registerAction(jobType: string, handler: (params: JobParams) => string | undefined): void {
    if (!jobType || this.handlers.has(jobType)) {
      throw new Error(`Action ${jobType} is already registered`);
    }
    this.handlers.set(jobType, handler);
  }

  /**
   * Queues a move if it could happen now. With `later`, a move that depends on
   * earlier jobs (a hand that is about to be freed) is queued anyway and checked
   * when it reaches the head, before spending time.
   */
  enqueue(
    item: Item,
    target: Target,
    count = item.count,
    later = false,
  ): { ok: true; job: MoveJob } | { ok: false; reason: string; key?: CoreMessageKey } {
    const { registry } = this.inventory;
    const state = this.inventory.targetState(target);
    if (
      this.jobs.some(
        (pending) =>
          pending.kind === 'move' &&
          pending.itemUid === item.uid &&
          pending.count === count &&
          canonicalJson(pending.target) === canonicalJson(state),
      )
    ) {
      return coreRefusal(registry, 'alreadyQueued');
    }
    const from = this.inventory.locate(item);
    this.inventory.settleStanding();
    const plan = this.inventory.plan(item, target, count);
    if (!(plan.ok || (later && from))) {
      return plan;
    }
    const duration = plan.ok ? plan.durationSimSeconds : this.inventory.handlingTime(item, from!, target);
    const { name } = defOf(registry, item.type);
    const into = describeTarget(this.inventory, target);
    const job: MoveJob = {
      kind: 'move',
      itemUid: item.uid,
      target: state,
      count,
      label:
        count > 1
          ? coreLabel(registry, 'moveJobCount', { item: name, count: String(count), target: into })
          : coreLabel(registry, 'moveJob', { item: name, target: into }),
      duration,
      elapsed: 0,
    };
    this.jobs.push(job);
    if (this.jobs.length === 1) {
      this.announceMoveStart(job);
    }
    return { ok: true, job };
  }

  /** Queues a tagged action; its handler is runtime wiring, never part of the job data. */
  enqueueAction(jobType: string, label: string, duration: number, params: JobParams = {}): ActionJob {
    if (!this.handlers.has(jobType)) {
      throw new Error(`No handler registered for action ${jobType}`);
    }
    if (!isJobValue(params)) {
      throw new Error(`Action ${jobType} parameters must be plain serializable data`);
    }
    const job: ActionJob = { kind: 'action', jobType, params: structuredClone(params), label, duration, elapsed: 0 };
    this.jobs.push(job);
    return job;
  }

  /** A completed action's continuation precedes unrelated waiting jobs. */
  enqueueNextAction(jobType: string, label: string, duration: number, params: JobParams): ActionJob {
    const job = this.enqueueAction(jobType, label, duration, params);
    this.jobs.pop();
    this.jobs.unshift(job);
    return job;
  }

  cancel(): void {
    this.jobs.length = 0;
    this.announced = undefined;
  }

  /** Withdraws one owned job without discarding unrelated queued handling. */
  cancelJob(job: Job): void {
    const index = this.jobs.indexOf(job);
    if (index >= 0) {
      this.jobs.splice(index, 1);
      if (this.announced === job) {
        this.announced = undefined;
      }
    }
  }

  /** Withdraws every job aimed at a piece of furniture: an action naming it, or a move into its pockets. */
  cancelNaming(entityUid: number): void {
    for (const job of [...this.jobs]) {
      const names =
        job.kind === 'action'
          ? job.params.entityUid === entityUid
          : job.target.kind === 'furniture' && job.target.entityUid === entityUid;
      if (names) {
        this.cancelJob(job);
      }
    }
  }

  /** Spends `dt` seconds on the queue, finishing jobs in order. */
  tick(dt: number): TickResult {
    const result: TickResult = { done: [], failed: [], completedMoves: [] };
    let left = dt;
    while (this.jobs.length > 0) {
      const job = this.jobs[0]!;
      if (job.kind === 'move' && job.elapsed === 0) {
        const reason = this.prepareMove(job);
        if (reason !== undefined) {
          this.jobs.shift();
          this.announced = undefined;
          result.failed.push({ job, reason });
          continue;
        }
      }
      const need = job.duration - job.elapsed;
      if (left < need - 1e-9) {
        job.elapsed += left;
        break;
      }
      left -= need;
      job.elapsed = job.duration;
      this.jobs.shift();
      this.announced = undefined;
      // An action's handler plans what its completion makes.
      this.inventory.settleStanding();
      this.execute(job, result);
    }
    return result;
  }

  /** Validate the new head against the live owner, before consuming any time. */
  private prepareMove(job: MoveJob): string | undefined {
    const item = this.inventory.itemByUid(job.itemUid);
    const target = this.inventory.resolveTarget(job.target);
    const { registry } = this.inventory;
    if (!(item && target)) {
      return coreMessage(registry, 'gone');
    }
    this.inventory.settleStanding();
    const plan = this.inventory.plan(item, target, job.count);
    if (!plan.ok) {
      return plan.reason;
    }
    const from = this.inventory.locate(item)!;
    const held = heldMessage(from);
    if (held) {
      return coreMessage(registry, held);
    }
    let current = bodyKit(from) ? undefined : this.inventory.targetState(this.inventory.targetForLocation(from));
    // An automatic grid target means this container/pile; an explicit spot still permits rearranging it.
    if (current && 'at' in current && !('at' in job.target && job.target.at)) {
      const { at: _spot, ...owner } = current;
      current = owner;
    }
    if (current && job.count === item.count && canonicalJson(current) === canonicalJson(job.target)) {
      return coreMessage(registry, 'alreadyThere');
    }
    job.duration = plan.durationSimSeconds;
    if (this.announced !== job) {
      this.announceMoveStart(job);
    }
    return undefined;
  }

  private announceMoveStart(job: MoveJob): void {
    const item = this.inventory.itemByUid(job.itemUid);
    const from = item ? this.inventory.locate(item) : undefined;
    const target = this.inventory.resolveTarget(job.target);
    if (item && from && target) {
      this.announced = job;
      this.onMoveStart?.({ item, from, target });
    }
  }

  private execute(job: Job, result: TickResult): void {
    const item = job.kind === 'move' ? this.inventory.itemByUid(job.itemUid) : undefined;
    const source = item ? this.inventory.locate(item) : undefined;
    const sourceCount = item?.count;
    const reason = this.finish(job);
    if (reason !== undefined) {
      result.failed.push({ job, reason });
      return;
    }
    result.done.push(job);
    if (job.kind === 'move') {
      result.completedMoves.push({
        job,
        ...(source ? { source } : {}),
        ...(sourceCount === undefined ? {} : { sourceCount }),
      });
    }
  }

  private finish(job: Job): string | undefined {
    if (job.kind === 'action') {
      const handler = this.handlers.get(job.jobType);
      return handler ? handler(job.params) : `Unknown action ${job.jobType}`;
    }
    const item = this.inventory.itemByUid(job.itemUid);
    const target = this.inventory.resolveTarget(job.target);
    if (!(item && target)) {
      return coreMessage(this.inventory.registry, 'gone');
    }
    const from = this.inventory.locate(item);
    const moved = this.inventory.move(item, target, job.count);
    if (moved.ok && from) {
      this.onMoveComplete?.({ item, from, target });
    }
    return moved.ok ? undefined : moved.reason;
  }
}
