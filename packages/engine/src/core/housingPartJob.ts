// The housing side of part service (`packages/deadvox/docs/holdout.md`, "Supplies and progression"): the piece hosts
// the job, and its blueprint slot says what fits and what the work takes.
import type { Character } from './character.ts';
import { coreMessage } from './coreText.ts';
import { equipmentRefusal } from './crafting.ts';
import { pieceJobRefusal } from './craftWork.ts';
import { slotAccepts } from './housing.ts';
import type { Inventory } from './inventory.ts';
import type { Item } from './items.ts';
import { type PartHosts, type PartJob, serviceSlot, serviceStatus } from './partService.ts';
import type { ReachSnapshot } from './reach.ts';

/**
 * Why a part service can't run now, at Start, at each resume and at completion alike: the piece as for any job on
 * it, then the slot still in the state the job needs, then the spare before Start, then the slot's tools and skills.
 * A fit's spare may be in hand at Start, which escrows it. Once begun, the spare is the job's own component, so only
 * the slot and the piece can change under it.
 */
const partServiceRefusal = (
  inventory: Inventory,
  job: PartJob,
  context: { snapshot: ReachSnapshot; character: Character; work?: Item },
): string | undefined => {
  const { registry } = inventory;
  const { host: entity, slot: slotId } = job.site;
  const blocked = pieceJobRefusal(inventory, entity, { work: context.work, taken: job.spare });
  if (blocked) {
    return blocked;
  }
  const slot = serviceSlot(registry, entity.type, slotId);
  const part = inventory.entities.housingView(entity).find((view) => view.slot === slotId)?.part;
  if (!slot || (job.operation === 'remove' ? part?.type !== job.part : part !== undefined)) {
    return coreMessage(registry, 'gone');
  }
  if (!slot.accepts.includes(job.part)) {
    return coreMessage(registry, 'partDoesNotFit');
  }
  if (job.operation === 'fit' && !context.work) {
    const { spare } = job;
    const reachable = spare && context.snapshot.entries.some(({ item }) => item === spare);
    if (!(spare && reachable && spare.type === job.part && slotAccepts(slot, spare))) {
      return coreMessage(registry, 'noFittingPart');
    }
    const held = inventory.fittingSourceRefusal(spare);
    if (held) {
      return held;
    }
  }
  const refusal = equipmentRefusal(registry, serviceStatus(slot, context.snapshot, context.character));
  return refusal?.reason;
};

export const housingPartHosts = (inventory: Inventory): PartHosts => ({
  takes: ({ host }) =>
    inventory.entities.stands(host) && !inventory.entities.useRefusal(host) && inventory.canReachEntity(host),
  hold: ({ host }, work) => inventory.entities.hostWork(host, work),
  hosted: (work, { site, operation, part }) => {
    const at = inventory.locate(work);
    return at?.kind === 'pieceWork' ? { site: { ...site, host: at.entity }, operation, part } : undefined;
  },
  refusal: (job, context) => partServiceRefusal(inventory, job, context),
  finish: (work, _payload, feet) => inventory.finishHousingPartJob(work, feet),
});
