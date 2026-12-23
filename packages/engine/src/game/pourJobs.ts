// Pouring as handling jobs, a step at a time: between two vessels, or from a held one into a generator's tank while
// the hand's use is held on its filler (`packages/deadvox/docs/electricity.md`, "Refuelling").

import type { BlockEntity } from '../core/blockEntities.ts';
import { coreLabel, coreMessage } from '../core/coreText.ts';
import type { HandlingQueue, JobParams } from '../core/handling.ts';
import type { HandSide, Inventory } from '../core/inventory.ts';
import { defOf, type Item } from '../core/items.ts';
import type { LiquidEnd, LiquidTransferPlan } from '../core/liquids.ts';
import { liquidPlanRefusal, pourRefusal, pourTuning } from '../core/options.ts';
import type { ReachSnapshot } from '../core/reach.ts';
import type { SitePower } from '../core/sitePower.ts';
import type { SimTimestamp } from '../core/time.ts';
import { handParam, releaseHeldJobs } from './heldJobs.ts';

export const VESSEL_POUR = 'pour.vessel';
export const GENERATOR_POUR = 'pour.generator';

export interface PourJobsOptions {
  readonly inventory: Inventory;
  readonly power: SitePower | undefined;
  readonly reach: () => ReachSnapshot;
  readonly now: () => SimTimestamp;
  /** Why the body can do nothing now. */
  readonly bodyRefusal: () => string | undefined;
  /** Why the body can't use this hand now. */
  readonly handRefusal: (hand: HandSide) => string | undefined;
}

const numberParam = (params: JobParams, name: string): number => {
  const value = params[name];
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Invalid pour job ${name}`);
  }
  return value as number;
};

const roomOf = ({ capacityMicrolitres, contents }: LiquidEnd): number =>
  capacityMicrolitres - (contents.kind === 'empty' ? 0 : contents.volumeMicrolitres);

export const createPourJobs = ({ inventory, power, reach, now, bodyRefusal, handRefusal }: PourJobsOptions) => {
  /** The controlled character's handling queue, which `bind` sets and a new character replaces. */
  let queue: HandlingQueue;
  const { registry, entities } = inventory;
  const label = (): string => coreLabel(registry, 'pour');
  const gone = (): string => coreMessage(registry, 'gone');
  const stepOf = (item: Item) => defOf(registry, item.type).vessel!.pour!;

  const vesselRefusal = (sourceUid: number, receiverUid: number): string | undefined =>
    bodyRefusal() ?? pourRefusal(reach(), sourceUid, receiverUid);

  const enqueueVessel = (sourceUid: number, receiverUid: number, position: 'last' | 'next'): void => {
    const tuning = pourTuning(inventory, inventory.itemByUid(sourceUid)!, inventory.itemByUid(receiverUid)!);
    const plan = inventory.planLiquidTransfer(sourceUid, receiverUid, tuning.incrementMicrolitres);
    if (!plan.ok) {
      return;
    }
    const enqueue = position === 'next' ? 'enqueueNextAction' : 'enqueueAction';
    queue[enqueue](VESSEL_POUR, label(), plan.volumeMicrolitres / tuning.microlitresPerSimSecond, {
      sourceUid,
      receiverUid,
      limitMicrolitres: plan.volumeMicrolitres,
    });
  };

  /** Why `item` can't pour into this generator now, and the plan of its next step when it can. */
  const fillerPlan = (
    hand: HandSide,
    item: Item,
    entity: BlockEntity,
  ): Extract<LiquidTransferPlan, { ok: true }> | { ok: false; refusal: string } => {
    const tank = power!.tank(entity)!;
    const refused = (refusal: string) => ({ ok: false as const, refusal });
    const barred = inventory.canReachEntity(entity)
      ? (entities.useRefusal(entity) ?? bodyRefusal() ?? handRefusal(hand))
      : coreMessage(registry, 'tooFar');
    if (barred) {
      return refused(barred);
    }
    const plan = inventory.planPourOut(item.uid, tank, stepOf(item).incrementMicrolitres);
    return plan.ok ? plan : refused(liquidPlanRefusal(inventory, plan.reason, item, item.on === true));
  };

  /**
   * What a press of this hand's use at a generator's filler would do; undefined when the hand holds no pouring vessel
   * or the piece has no tank. A press needs room for a whole step: a running generator makes a sliver of room at once.
   */
  const fillerAdmission = (hand: HandSide, entity: BlockEntity): { refusal: string | undefined } | undefined => {
    const item = inventory.hands[hand];
    const tank = power?.tank(entity);
    if (!(item && tank && defOf(registry, item.type).vessel?.pour)) {
      return undefined;
    }
    const plan = fillerPlan(hand, item, entity);
    if (!plan.ok) {
      return { refusal: plan.refusal };
    }
    return {
      refusal:
        roomOf(tank) < stepOf(item).incrementMicrolitres ? coreMessage(registry, 'liquidReceiverFull') : undefined,
    };
  };

  const enqueueFiller = (hand: HandSide, item: Item, entity: BlockEntity, position: 'last' | 'next'): void => {
    const plan = fillerPlan(hand, item, entity);
    if (!plan.ok) {
      return;
    }
    const enqueue = position === 'next' ? 'enqueueNextAction' : 'enqueueAction';
    queue[enqueue](GENERATOR_POUR, label(), plan.volumeMicrolitres / stepOf(item).microlitresPerSimSecond, {
      entityUid: entity.uid,
      sourceUid: item.uid,
      hand,
      held: true,
      // The step that reaches the brim is the last, or the sliver a running generator burns would be poured forever.
      tops: plan.volumeMicrolitres === roomOf(power!.tank(entity)!),
    });
  };

  /** A press of a held vessel at a generator's filler: starts the pour, or says why not. */
  const pressFiller = (hand: HandSide, entity: BlockEntity): string | undefined => {
    const admission = fillerAdmission(hand, entity);
    if (admission && !admission.refusal) {
      enqueueFiller(hand, inventory.hands[hand]!, entity, 'last');
    }
    return admission?.refusal;
  };

  const bind = (next: HandlingQueue): void => {
    queue = next;
    queue.registerAction(VESSEL_POUR, (params): string | undefined => {
      const sourceUid = numberParam(params, 'sourceUid');
      const receiverUid = numberParam(params, 'receiverUid');
      const reason = vesselRefusal(sourceUid, receiverUid);
      if (reason) {
        return reason;
      }
      const result = inventory.transferLiquid(sourceUid, receiverUid, numberParam(params, 'limitMicrolitres'));
      if (!result.ok) {
        return coreMessage(registry, 'liquidTransferRefused');
      }
      if (!vesselRefusal(sourceUid, receiverUid)) {
        enqueueVessel(sourceUid, receiverUid, 'next');
      }
      return undefined;
    });

    queue.registerAction(GENERATOR_POUR, (params): string | undefined => {
      const entity = entities.byUid(numberParam(params, 'entityUid'));
      const hand = handParam(params);
      const item = inventory.hands[hand];
      if (!(entity && item?.uid === numberParam(params, 'sourceUid') && power)) {
        return gone();
      }
      const at = now();
      power.advance(at);
      if (!power.tank(entity)) {
        return gone();
      }
      const plan = fillerPlan(hand, item, entity);
      if (!plan.ok) {
        return plan.refusal;
      }
      inventory.pourOut(item.uid, power.tank(entity)!, stepOf(item).incrementMicrolitres);
      power.refuel(at, entity, plan.volumeMicrolitres);
      if (params.tops !== true) {
        enqueueFiller(hand, item, entity, 'next');
      }
      return undefined;
    });
  };

  return {
    /** Takes the queue the jobs run on, before any press. */
    bind,
    vesselRefusal,
    /** Starts a pour between two vessels, which runs on until one is empty or full. */
    pour: (sourceUid: number, receiverUid: number): string | undefined => {
      const reason = vesselRefusal(sourceUid, receiverUid);
      if (!reason) {
        enqueueVessel(sourceUid, receiverUid, 'last');
      }
      return reason;
    },
    fillerAdmission,
    pressFiller,
    /**
     * Stops each pour into a generator whose hand let go of its use or whose filler is no longer aimed at, keeping the
     * finished steps. `aimed` is the generator whose filler the crosshair is on within reach, so walking off stops it.
     */
    releaseLost: (held: (hand: HandSide) => boolean, aimed: () => number | undefined): void => {
      releaseHeldJobs(queue, [GENERATOR_POUR], (hand, params) => held(hand) && aimed() === params.entityUid);
    },
  };
};
