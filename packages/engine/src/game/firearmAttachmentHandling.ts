import { type ActionText, actionText, fillText } from '../core/actionText.ts';
import { claimed, claimedId } from '../core/capabilities.ts';
import type { Registry } from '../core/content.ts';
import type { Vec3 } from '../core/coords.ts';
import { attachmentIdFor, firearmSlotIds, LIGHT_MOUNT_SLOT, SLING_SLOT } from '../core/firearmFitting.ts';
import type { HandlingQueue, Job } from '../core/handling.ts';
import { bodyKit, handlingWeights, type Inventory, type Location, type Target } from '../core/inventory.ts';
import { defOf, type Item } from '../core/items.ts';
import { slotsReason } from '../core/magazine.ts';
import { modified } from '../core/modifiers.ts';
import { opticViewSettings } from '../core/opticView.ts';
import { stowTarget } from '../core/options.ts';

const ATTACHMENT_ACTION = 'firearm.attachment';

const availableAt = (
  inventory: Inventory,
  location: Location | undefined,
  lookup: (item: Item) => Location | undefined,
): boolean => {
  if (!location) {
    return false;
  }
  switch (location.kind) {
    case 'hand':
    case 'worn':
      return true;
    case 'pocket': {
      const owner = lookup(location.owner);
      return availableAt(inventory, owner, lookup);
    }
    case 'pile':
      return inventory.canReach(location.pile.pos);
    case 'furniture':
      return inventory.canReachEntity(location.entity);
    case 'bodyWorn':
    case 'bodyCarry':
    case 'actorWorn':
    case 'actorCarry':
      return inventory.kitInReach(location);
    case 'face':
    case 'buried':
    case 'pendingPile':
    case 'vehicle':
    case 'slot':
    case 'work':
    case 'pieceWork':
    case 'vehicleWork':
    case 'housing':
    case 'cable':
    case 'process':
      return false;
    default: {
      const unhandled: never = location;
      throw new Error(`Unknown item location ${JSON.stringify(unhandled)}`);
    }
  }
};

const available = (
  inventory: Inventory,
  item: Item,
  lookup: (item: Item) => Location | undefined = (owned) => inventory.locate(owned),
): boolean => {
  const location = lookup(item);
  // A body's or downed actor's loose or worn roots cannot receive a failed fitting's rollback.
  return (
    location !== undefined &&
    !bodyKit(location) &&
    inventory.fittingSourceRefusal(item, lookup) === undefined &&
    availableAt(inventory, location, lookup)
  );
};

const rootTarget = (inventory: Inventory, location: Location): Target => inventory.targetForLocation(location);

export const attachmentWorkSkill = (registry: Registry): string => claimedId(registry.skills, 'firearmsCombat');

export const isAttachmentWorkAction = (job: Job): boolean => job.kind === 'action' && job.jobType === ATTACHMENT_ACTION;

const attachmentWorkSeconds = (inventory: Inventory): number =>
  modified('firearm.attachmentSimSeconds', handlingWeights(inventory.registry).groundSimSeconds, inventory.character, {
    skills: claimed(inventory.registry.combatPolicy, 'player')?.firearms?.skills?.attachment,
  });

/** Firearm attachment changes are serialized handling actions, with all fit rules rechecked at completion. */
export class FirearmAttachmentHandling {
  private readonly inventory: Inventory;
  private readonly queue: HandlingQueue;
  private readonly feet: () => Vec3;
  private readonly text: ActionText;

  constructor(inventory: Inventory, queue: HandlingQueue, feet: () => Vec3) {
    this.inventory = inventory;
    this.queue = queue;
    this.feet = feet;
    this.text = actionText(inventory.registry);
    queue.registerAction(ATTACHMENT_ACTION, (params) => this.complete(params));
  }

  candidates(firearmUid: number, slotId: string): Item[] {
    const entries = Array.from(this.inventory.items());
    const locations = new Map(entries.map(({ item, location }) => [item, location]));
    const lookup = (item: Item) => locations.get(item);
    const firearmEntry = entries.find(({ item }) => item.uid === firearmUid);
    if (!firearmEntry) {
      return [];
    }
    if (
      !available(this.inventory, firearmEntry.item, lookup) ||
      this.inventory.takesNothing(firearmEntry.item, lookup)
    ) {
      return [];
    }
    const firearm = firearmEntry.item;
    if (!defOf(this.inventory.registry, firearm.type).firearm || this.firearmSlotReason(firearm, slotId)) {
      return [];
    }
    return entries
      .filter(({ item }) => {
        if (item.uid === firearmUid) {
          return false;
        }
        const definition = defOf(this.inventory.registry, item.type);
        return (
          this.couldFit(slotId, item, definition) &&
          available(this.inventory, item, lookup) &&
          this.attachmentFitReason(firearm, slotId, item, false) === undefined
        );
      })
      .map(({ item }) => item);
  }

  /** Candidates with the reason a fit is refused right now; a skill refusal stays offered so the player sees it. */
  offers(firearmUid: number, slotId: string): { item: Item; reason?: string }[] {
    const firearm = this.inventory.itemByUid(firearmUid);
    return this.candidates(firearmUid, slotId).map((item) => {
      const reason = firearm ? this.fitReason(firearm, slotId, item) : undefined;
      return reason === undefined ? { item } : { item, reason };
    });
  }

  private couldFit(slotId: string, item: Item, definition: ReturnType<typeof defOf>): boolean {
    if (slotId === SLING_SLOT) {
      return definition.sling === true;
    }
    if (slotId === LIGHT_MOUNT_SLOT) {
      return definition.lightMount !== undefined;
    }
    return attachmentIdFor(this.inventory.registry, item) !== undefined;
  }

  fitReason(firearm: Item, slotId: string, attachment: Item): string | undefined {
    if (!(available(this.inventory, firearm) && defOf(this.inventory.registry, firearm.type).firearm)) {
      return this.text.common.gone;
    }
    if (!available(this.inventory, attachment)) {
      return this.text.attachments.gone;
    }
    return (
      this.inventory.takesNothing(firearm) ??
      this.firearmSlotReason(firearm, slotId) ??
      this.attachmentFitReason(firearm, slotId, attachment)
    );
  }

  private firearmSlotReason(firearm: Item, slotId: string): string | undefined {
    if (!firearmSlotIds(this.inventory.registry, defOf(this.inventory.registry, firearm.type)).includes(slotId)) {
      return this.text.attachments.noSuchSlot;
    }
    if (firearm.slots?.[slotId]) {
      return this.text.attachments.slotTaken;
    }
    return undefined;
  }

  private attachmentFitReason(firearm: Item, slotId: string, attachment: Item, withSkill = true): string | undefined {
    return (
      this.kindReason(slotId, attachment, withSkill) ??
      slotsReason(this.inventory.registry, firearm.type, { ...firearm.slots, [slotId]: attachment })
    );
  }

  /**
   * The light mount's kind match is `slotsReason`'s; the gun authoring tool's certificate covers only the exported
   * slots.
   */
  private kindReason(slotId: string, attachment: Item, withSkill: boolean): string | undefined {
    if (slotId === SLING_SLOT) {
      return this.slingReason(attachment);
    }
    return slotId === LIGHT_MOUNT_SLOT ? undefined : this.exportedAttachmentReason(attachment, withSkill);
  }

  private slingReason(attachment: Item): string | undefined {
    return defOf(this.inventory.registry, attachment.type).sling ? undefined : this.text.attachments.slingOnly;
  }

  private exportedAttachmentReason(attachment: Item, withSkill: boolean): string | undefined {
    const attachmentId = attachmentIdFor(this.inventory.registry, attachment);
    if (!attachmentId) {
      return this.text.attachments.notExported;
    }
    const attachmentDefinition = defOf(this.inventory.registry, attachment.type);
    const attachmentModel = attachmentDefinition.model
      ? this.inventory.registry.models.get(attachmentDefinition.model)
      : undefined;
    const effects = attachmentDefinition.firearmAttachmentEffects;
    if (
      withSkill &&
      claimed(this.inventory.registry.skills, 'firearmsCombat') !== undefined &&
      effects?.kind === 'suppressor' &&
      (this.inventory.character.skillLevel?.('firearmsCombat') ?? 0) < effects.fitSkillLevel
    ) {
      return effects.fitRefusal;
    }
    if (attachmentModel?.gun?.attachment?.kind === 'optic') {
      if (attachmentDefinition.opticView === 'unavailable') {
        return this.text.attachments.viewUnavailable;
      }
      if (!opticViewSettings(attachmentDefinition, attachmentModel)) {
        return this.text.attachments.unsupportedView;
      }
    }
    return undefined;
  }

  removeReason(firearm: Item, slotId: string): string | undefined {
    const { attachments } = this.text;
    if (!(available(this.inventory, firearm) && defOf(this.inventory.registry, firearm.type).firearm)) {
      return this.text.common.gone;
    }
    if (!firearmSlotIds(this.inventory.registry, defOf(this.inventory.registry, firearm.type)).includes(slotId)) {
      return attachments.noSuchSlot;
    }
    if (!firearm.slots?.[slotId]) {
      return attachments.slotEmpty;
    }
    // The shoulder holds the gun by its sling, so the sling stays while the gun is slung.
    if (slotId === SLING_SLOT && this.inventory.locate(firearm)?.kind === 'worn') {
      return attachments.onShoulder;
    }
    return undefined;
  }

  fit(firearmUid: number, slotId: string, attachmentUid: number): string | undefined {
    const firearm = this.inventory.itemByUid(firearmUid);
    const attachment = this.inventory.itemByUid(attachmentUid);
    if (!(firearm && attachment)) {
      return this.text.common.gone;
    }
    const reason = this.fitReason(firearm, slotId, attachment);
    if (reason) {
      return reason;
    }
    this.queue.enqueueAction(
      ATTACHMENT_ACTION,
      fillText(this.text.attachments.fit, { item: this.inventory.name(attachment) }),
      attachmentWorkSeconds(this.inventory),
      {
        operation: 'fit',
        firearmUid,
        slotId,
        attachmentUid,
      },
    );
    return undefined;
  }

  remove(firearmUid: number, slotId: string): string | undefined {
    const firearm = this.inventory.itemByUid(firearmUid);
    if (!firearm) {
      return this.text.common.gone;
    }
    const reason = this.removeReason(firearm, slotId);
    if (reason) {
      return reason;
    }
    const attachment = firearm.slots![slotId]!;
    this.queue.enqueueAction(
      ATTACHMENT_ACTION,
      fillText(this.text.attachments.remove, { item: this.inventory.name(attachment) }),
      attachmentWorkSeconds(this.inventory),
      {
        operation: 'remove',
        firearmUid,
        slotId,
      },
    );
    return undefined;
  }

  private complete(params: Record<string, unknown>): string | undefined {
    const firearm = typeof params.firearmUid === 'number' ? this.inventory.itemByUid(params.firearmUid) : undefined;
    const slotId = typeof params.slotId === 'string' ? params.slotId : undefined;
    if (!(firearm && slotId)) {
      return this.text.common.gone;
    }
    if (params.operation === 'fit') {
      const attachmentUid = typeof params.attachmentUid === 'number' ? params.attachmentUid : undefined;
      return attachmentUid === undefined
        ? this.text.attachments.gone
        : this.completeFit(firearm, slotId, attachmentUid);
    }
    if (params.operation === 'remove') {
      return this.completeRemove(firearm, slotId);
    }
    return 'Unknown firearm attachment operation';
  }

  private completeFit(firearm: Item, slotId: string, attachmentUid: number): string | undefined {
    const { attachments } = this.text;
    const attachment = this.inventory.itemByUid(attachmentUid);
    if (!attachment) {
      return attachments.gone;
    }
    const reason = this.fitReason(firearm, slotId, attachment);
    if (reason) {
      return reason;
    }
    const source = this.inventory.locate(attachment);
    if (!source) {
      return attachments.gone;
    }
    const returnTo = rootTarget(this.inventory, source);
    if (!this.inventory.consume(attachment, attachment.count)) {
      return attachments.gone;
    }
    try {
      this.inventory.fitSlot(firearm, slotId, attachment);
    } catch (error) {
      this.inventory.add(attachment, returnTo);
      return error instanceof Error ? error.message : attachments.noLongerFits;
    }
    return undefined;
  }

  private completeRemove(firearm: Item, slotId: string): string | undefined {
    const reason = this.removeReason(firearm, slotId);
    if (reason) {
      return reason;
    }
    const location = this.inventory.locate(firearm);
    const feet = location?.kind === 'pile' ? location.pile.pos : this.feet();
    const removed = this.inventory.fitSlot(firearm, slotId, undefined);
    const destination = removed ? stowTarget(this.inventory, removed, feet) : undefined;
    if (removed && destination && this.inventory.add(removed, destination)) {
      return undefined;
    }
    if (removed) {
      this.inventory.fitSlot(firearm, slotId, removed);
    }
    return this.text.attachments.nowhereToPut;
  }
}
