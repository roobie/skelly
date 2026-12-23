import type { FurnitureDef } from './content.ts';
import type { PowerWork } from './power.ts';

/** A powered workstation: a piece whose work a recipe names and whose power its device draws. */
export const isMachine = (def: Pick<FurnitureDef, 'workstation' | 'power'>): boolean =>
  def.workstation !== undefined && def.power !== undefined;

/** The machines' share of the network's work: a machine with nothing to do asks for nothing. */
export class MachineWork implements PowerWork {
  private readonly consumers = new Set<string>();

  bind(consumerId: string): void {
    this.consumers.add(consumerId);
  }

  unbind(consumerId: string): void {
    this.consumers.delete(consumerId);
  }

  remainingGameMilliseconds(consumerId: string): number | undefined {
    return this.consumers.has(consumerId) ? 0 : undefined;
  }

  settle(): void {
    // No job draws on a machine, so none has work to move.
  }
}
