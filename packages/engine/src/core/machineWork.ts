import type { FurnitureDef, Registry } from './content.ts';
import type { Item } from './items.ts';
import type { PowerWork } from './power.ts';
import { POWER_UNITS } from './powerContent.ts';

/** A powered workstation: a piece whose work a recipe names and whose power its device draws. */
export const isMachine = (def: Pick<FurnitureDef, 'workstation' | 'power'>): boolean =>
  def.workstation !== undefined && def.power !== undefined;

/** Whether a workstation kind is a machine's. */
export const isMachineStation = (registry: Pick<Registry, 'furniture'>, station: string | null | undefined): boolean =>
  typeof station === 'string' &&
  [...registry.furniture.values()].some((def) => def.workstation?.id === station && isMachine(def));

/** A craft job's work, which names the machine whose power moves it. */
export type MachineJob = Extract<NonNullable<Item['work']>, { kind: 'craft' }>;

/** The heat a job needs, in the network's time. */
export interface JobHeat {
  now: () => number;
  /** Until when the job has its heat: undefined if it needs none, no later than `now` if it is without. */
  until: (job: MachineJob) => number | undefined;
}

/**
 * Game seconds by which credited parts of a second added up may fall short of the whole, which must not put a job's end
 * a millisecond past the supply or fire that ends with it.
 */
const ROUNDING_SECONDS = 1e-7;
const jobLeft = (job: MachineJob): number =>
  Math.ceil((job.duration - job.elapsed) * POWER_UNITS.gameMillisecondsPerGameSecond);

/**
 * The share of the network's work that moves jobs: those on a machine and those that need heat. A machine asks for power
 * only while a running job names it and has its heat, and only time with every such service moves the job: the work
 * item alone owns the progress.
 */
export class MachineWork implements PowerWork {
  /** The job a worker is running now, if any; absent outside a game, where no job runs. */
  job: () => MachineJob | undefined = () => undefined;
  heat: JobHeat = { now: () => 0, until: () => undefined };
  private readonly pieces = new Map<string, () => number | undefined>();
  private readonly moved: () => void;

  constructor(moved: () => void) {
    this.moved = moved;
  }

  bind(consumerId: string, uid: () => number | undefined): void {
    this.pieces.set(consumerId, uid);
  }

  unbind(consumerId: string): void {
    this.pieces.delete(consumerId);
  }

  private jobAt(consumerId: string): MachineJob | undefined {
    const uid = this.pieces.get(consumerId)?.();
    const job = this.job();
    return uid !== undefined && job?.machine === uid ? job : undefined;
  }

  remainingGameMilliseconds(consumerId: string): number | undefined {
    if (!this.pieces.has(consumerId)) {
      return undefined;
    }
    const job = this.jobAt(consumerId);
    if (!job) {
      return 0;
    }
    const until = this.heat.until(job);
    return until === undefined || until > this.heat.now() ? jobLeft(job) : 0;
  }

  boundary(): number | undefined {
    const job = this.job();
    const until = job && jobLeft(job) > 0 ? this.heat.until(job) : undefined;
    const left = until === undefined ? 0 : until - this.heat.now();
    return left > 0 ? left : undefined;
  }

  settle(elapsedGameMilliseconds: number, served: readonly string[]): void {
    if (elapsedGameMilliseconds === 0) {
      return;
    }
    // A served machine had its heat all interval: it asked only while it had some, and `boundary` ended the interval.
    for (const id of served) {
      const job = this.jobAt(id);
      if (job) {
        this.credit(job, elapsedGameMilliseconds);
      }
    }
    // Heat alone moves a job on no machine. The interval ends no later than a fire that burned in it.
    const job = this.job();
    const until = job && job.machine === undefined ? this.heat.until(job) : undefined;
    if (until !== undefined && until >= this.heat.now()) {
      this.credit(job!, elapsedGameMilliseconds);
    }
  }

  private credit(job: MachineJob, elapsedGameMilliseconds: number): void {
    // Whole milliseconds reach the end exactly, whatever fraction of one the job had left.
    const worked = job.elapsed + elapsedGameMilliseconds / POWER_UNITS.gameMillisecondsPerGameSecond;
    job.elapsed =
      elapsedGameMilliseconds >= jobLeft(job) || job.duration - worked <= ROUNDING_SECONDS ? job.duration : worked;
    this.moved();
  }
}
