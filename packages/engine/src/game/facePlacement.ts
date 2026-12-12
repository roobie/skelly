import { actionText } from '../core/actionText.ts';
import { coreMessage } from '../core/coreText.ts';
import type { Fuses } from '../core/explosive.ts';
import type { FaceAnchor } from '../core/faceAnchor.ts';
import type { Inventory } from '../core/inventory.ts';
import type { Item } from '../core/items.ts';

/** Admission belongs to the held subject; a bad destination denies only a confirm, not the pick. */
export const createFacePlacement = (inventory: Inventory, actionRefusal: () => string | undefined) => {
  const admission = (uid: number): { refusal: { reason: string } | undefined } => {
    const item = inventory.itemByUid(uid);
    const reason = actionRefusal();
    if (reason) {
      return { refusal: { reason } };
    }
    if (!item) {
      return { refusal: { reason: coreMessage(inventory.registry, 'gone') } };
    }
    const plan = inventory.facePlacementAdmission(item);
    return { refusal: plan.ok ? undefined : plan };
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

/**
 * Pulling the pin of a charge where it sits on its support, so charges can be set first and armed later
 * (`packages/deadvox/DESIGN.md`, "Breach charge"). No hand holds it, so its fuse lights at once.
 */
export const createPlacedPin = ({
  inventory,
  fuses,
  actionRefusal,
  lit,
}: {
  inventory: Inventory;
  fuses: Fuses;
  actionRefusal: () => string | undefined;
  lit: (item: Item) => void;
}) => {
  const offered = (item: Item): boolean => inventory.locate(item)?.kind === 'face' && fuses.state(item) === 'in';
  return {
    /** Whether a hold on `item` offers pulling its pin: a placed explosive whose pin is still in. */
    offered,
    pull: (uid: number): string | undefined => {
      const reason = actionRefusal();
      if (reason) {
        return reason;
      }
      const item = inventory.itemByUid(uid);
      const location = item && inventory.locate(item);
      if (location?.kind !== 'face') {
        return coreMessage(inventory.registry, 'gone');
      }
      if (!inventory.canReachFace(location.mounted.anchor)) {
        return coreMessage(inventory.registry, 'tooFar');
      }
      if (!offered(item!)) {
        return actionText(inventory.registry).play.fuseBurning;
      }
      fuses.pullInPlace(item!);
      lit(item!);
      return undefined;
    },
  };
};
