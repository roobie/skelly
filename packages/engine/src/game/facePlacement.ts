import { coreMessage } from '../core/coreText.ts';
import type { FaceAnchor } from '../core/faceAnchor.ts';
import type { Inventory } from '../core/inventory.ts';
import { defOf } from '../core/items.ts';

/** Admission belongs to the held subject; a bad destination denies only a confirm, not the pick. */
export const createFacePlacement = (inventory: Inventory, actionRefusal: () => string | undefined) => {
  const admission = (uid: number): { refusal: { reason: string } | undefined } => {
    const item = inventory.itemByUid(uid);
    const reason = actionRefusal();
    if (reason) {
      return { refusal: { reason } };
    }
    if (!item || defOf(inventory.registry, item.type).explosive?.blast.materialTargets !== 'face-neighbours') {
      return { refusal: { reason: coreMessage(inventory.registry, 'placementTargetRequired') } };
    }
    return {
      refusal:
        inventory.locate(item)?.kind === 'hand'
          ? undefined
          : { reason: coreMessage(inventory.registry, 'notInHands', { item: inventory.name(item) }) },
    };
  };
  const preview = (uid: number, anchor: FaceAnchor | undefined): { refusal: { reason: string } | undefined } => {
    const admitted = admission(uid);
    if (admitted.refusal) {
      return admitted;
    }
    if (!anchor) {
      return { refusal: { reason: coreMessage(inventory.registry, 'placementTargetRequired') } };
    }
    const plan = inventory.plan(inventory.itemByUid(uid)!, { kind: 'face', anchor });
    return { refusal: plan.ok ? undefined : { reason: plan.reason } };
  };
  return {
    admission,
    preview,
    place: (uid: number, anchor: FaceAnchor): string | undefined => {
      const checked = preview(uid, anchor);
      if (checked.refusal) {
        return checked.refusal.reason;
      }
      const moved = inventory.move(inventory.itemByUid(uid)!, { kind: 'face', anchor });
      return moved.ok ? undefined : moved.reason;
    },
  };
};
