import type { FurnitureDef } from '@skelly/engine/content';
import type { ReplayActionPayload } from '@skelly/engine/input';
import { conditionBand, housingBlueprint, type PartServiceOption } from '@skelly/engine/inventory';
import type { Session } from '@skelly/engine/session';
import type { BlockEntity } from '@skelly/engine/world';
import { housingFaults } from './housingFaults.ts';
import { partServiceRow } from './partServiceRow.ts';
import type { SiteAnchor, WorkSite, WorkSiteProducer, WorkTarget } from './workSite.ts';

type HousingSession = Pick<Session, 'inventory' | 'power'> & {
  crafting: Pick<Session['crafting'], 'partServiceOptions'>;
};

const serviceStart = (
  entityUid: number,
  { slot, operation, itemUid }: PartServiceOption,
): ReplayActionPayload | undefined => {
  const target = { kind: 'piece', entityUid, slot } as const;
  if (operation === 'remove') {
    return { kind: 'craft.service-part', target, operation };
  }
  return itemUid === undefined ? undefined : { kind: 'craft.service-part', target, operation, itemUid };
};
type SlotAnchor = NonNullable<FurnitureDef['slotAnchors']>[number];
const siteAnchor = ({ position, orientationDegrees, pickSize, socketShape }: SlotAnchor): SiteAnchor => ({
  position,
  ...(orientationDegrees ? { orientationDegrees } : {}),
  pickSize,
  socketArt: socketShape !== undefined,
});
/**
 * A housing's work sites: its blueprint slots in blueprint order, each where its look anchors it, with the part it
 * holds, the fault it causes and the services offered for it. A fit's service is one spare in reach, so the player
 * picks which part goes in.
 */
const slotSites = (target: BlockEntity, { inventory, crafting, power }: HousingSession): WorkSite[] => {
  const { registry, entities } = inventory;
  const anchors = registry.furniture.get(target.type)!.slotAnchors ?? [];
  const services = crafting.partServiceOptions(target.uid).map((option) => ({
    row: partServiceRow(registry, option),
    start: serviceStart(target.uid, option),
  }));
  const housing = entities.housingView(target);
  const faults = housingFaults(registry, target, power);
  return housingBlueprint(registry, target.type)!.slots.map((slot) => {
    const anchor = anchors.find((entry) => entry.slot === slot.id);
    const fitted = housing.find((view) => view.slot === slot.id)?.part;
    const fault = faults.find((entry) => entry.slot === slot.id);
    return {
      id: slot.id,
      name: slot.name,
      ...(anchor ? { anchor: siteAnchor(anchor) } : {}),
      ...(fitted
        ? {
            part: { name: registry.items.get(fitted.type)!.name, condition: conditionBand(registry, fitted.condition) },
          }
        : {}),
      ...(fault ? { fault } : {}),
      services: services.filter(({ row }) => row.part!.slot === slot.id),
    };
  });
};

/** The housing producer of work sites: a housing whose take apart names its parts is reviewed by its blueprint slots. */
export const housingSites = (session: HousingSession): WorkSiteProducer => {
  const { registry, entities } = session.inventory;
  const pieceOf = (target: WorkTarget): BlockEntity | undefined => (target.kind === 'piece' ? target.piece : undefined);
  return {
    serves: (target) => {
      const piece = pieceOf(target);
      return piece !== undefined && registry.furniture.get(piece.type)?.takeApart?.parts !== undefined;
    },
    name: (target) => entities.defOf(pieceOf(target)!).name,
    sites: (target) => slotSites(pieceOf(target)!, session),
    drawState: (target) => session.power?.instruments(pieceOf(target)!),
  };
};
