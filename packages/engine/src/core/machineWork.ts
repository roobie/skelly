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

/**
 * The machines' share of the network's work. A machine asks for power only while a running job names it, and only
 * served time moves that job: the work item alone owns the progress.
 */
export class MachineWork implements PowerWork {
  /** The job a worker is running now, if any; absent outside a game, where no job runs. */
  job: () => MachineJob | undefined = () => undefined;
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
    return job ? Math.ceil((job.duration - job.elapsed) * POWER_UNITS.gameMillisecondsPerGameSecond) : 0;
  }

  settle(elapsedGameMilliseconds: number, served: readonly string[]): void {
    if (elapsedGameMilliseconds === 0) {
      return;
    }
    for (const id of served) {
      const job = this.jobAt(id);
      if (!job) {
        continue;
      }
      // Whole milliseconds reach the end exactly, whatever fraction of one the job had left.
      job.elapsed =
        elapsedGameMilliseconds >= this.remainingGameMilliseconds(id)!
          ? job.duration
          : job.elapsed + elapsedGameMilliseconds / POWER_UNITS.gameMillisecondsPerGameSecond;
      this.moved();
    }
  }
}
