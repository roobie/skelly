// Pouring as handling jobs, a step at a time: between two vessels, or from a held one into a generator's tank while
// the hand's use is held, pressed at its filler (`packages/deadvox/docs/electricity.md`, "Refuelling").

import type { BlockEntity } from '../core/blockEntities.ts';
import { coreLabel, coreMessage } from '../core/coreText.ts';
import type { HandlingQueue, Job, JobParams } from '../core/handling.ts';
import type { HandSide, Inventory } from '../core/inventory.ts';
import { defOf, type Item } from '../core/items.ts';
import { type LiquidEnd, type LiquidTransferPlan, vesselAccepts } from '../core/liquids.ts';
import { liquidPlanRefusal, pourRefusal, pourTuning } from '../core/options.ts';
import type { ReachSnapshot } from '../core/reach.ts';
import type { SitePower } from '../core/sitePower.ts';
import type { SimTimestamp } from '../core/time.ts';
import { handParam, releaseHeldJobs } from './heldJobs.ts';
import { selectPrimaryAction } from './primaryAction.ts';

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

/** Seconds of the pour's finished steps, which only the chain of jobs remembers. */
const beforeOf = ({ beforeSimSeconds }: JobParams): number => {
  if (typeof beforeSimSeconds !== 'number') {
    throw new Error('Invalid pour job beforeSimSeconds');
  }
  return beforeSimSeconds;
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

  const vesselTuning = (sourceUid: number, receiverUid: number) =>
    pourTuning(inventory, inventory.itemByUid(sourceUid)!, inventory.itemByUid(receiverUid)!);

  const enqueueVessel = (
    sourceUid: number,
    receiverUid: number,
    position: 'last' | 'next',
    beforeSimSeconds: number,
  ): void => {
    const tuning = vesselTuning(sourceUid, receiverUid);
    const plan = inventory.planLiquidTransfer(sourceUid, receiverUid, tuning.incrementMicrolitres);
    if (!plan.ok) {
      return;
    }
    const enqueue = position === 'next' ? 'enqueueNextAction' : 'enqueueAction';
    queue[enqueue](VESSEL_POUR, label(), plan.volumeMicrolitres / tuning.microlitresPerSimSecond, {
      sourceUid,
      receiverUid,
      limitMicrolitres: plan.volumeMicrolitres,
      beforeSimSeconds,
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

  /** A vessel with another use keeps it, unless what it holds suits the tank. */
  const takesPress = (hand: HandSide, { liquidContents }: Item, tank: LiquidEnd): boolean =>
    (liquidContents?.kind === 'filled' && vesselAccepts(tank, liquidContents.liquid)) ||
    selectPrimaryAction(inventory, hand).kind === 'none';

  /**
   * What a press of this hand's use at a generator's filler would do; undefined when the press is not the pour's: the
   * hand holds no pouring vessel, the piece has no tank, or the vessel's own use comes first. A press needs room for a
   * whole step: a running generator makes a sliver of room at once.
   */
  const fillerAdmission = (hand: HandSide, entity: BlockEntity): { refusal: string | undefined } | undefined => {
    const item = inventory.hands[hand];
    const tank = power?.tank(entity);
    if (!(item && tank && defOf(registry, item.type).vessel?.pour && takesPress(hand, item, tank))) {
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

  const enqueueFiller = (
    hand: HandSide,
    entity: BlockEntity,
    position: 'last' | 'next',
    beforeSimSeconds: number,
  ): void => {
    const item = inventory.hands[hand]!;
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
      beforeSimSeconds,
    });
  };

  /** A press of a held vessel at a generator's filler: starts the pour, or says why not. */
  const pressFiller = (hand: HandSide, entity: BlockEntity): string | undefined => {
    const admission = fillerAdmission(hand, entity);
    if (admission && !admission.refusal) {
      enqueueFiller(hand, entity, 'last', 0);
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
      const { microlitresPerSimSecond } = vesselTuning(sourceUid, receiverUid);
      const result = inventory.transferLiquid(sourceUid, receiverUid, numberParam(params, 'limitMicrolitres'));
      if (!result.ok) {
        return coreMessage(registry, 'liquidTransferRefused');
      }
      if (!vesselRefusal(sourceUid, receiverUid)) {
        const before = beforeOf(params) + result.volumeMicrolitres / microlitresPerSimSecond;
        enqueueVessel(sourceUid, receiverUid, 'next', before);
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
      // Planned at the instant the step ends, so a tank it filled has no room for another.
      const before = beforeOf(params) + plan.volumeMicrolitres / stepOf(item).microlitresPerSimSecond;
      enqueueFiller(hand, entity, 'next', before);
      return undefined;
    });
  };

  /** What is left to move before the source is empty or the receiving end full, whichever is first. */
  const restOfPour = (jobType: string, params: JobParams): LiquidTransferPlan | undefined => {
    const sourceUid = numberParam(params, 'sourceUid');
    if (jobType === VESSEL_POUR) {
      return inventory.planLiquidTransfer(sourceUid, numberParam(params, 'receiverUid'));
    }
    const entity = entities.byUid(numberParam(params, 'entityUid'));
    const tank = entity && power?.tank(entity);
    return tank && inventory.planPourOut(sourceUid, tank);
  };

  /** The whole pour `job` is a step of, in seconds, for the handling gauge; undefined for any other job. */
  const progress = (job: Job): { elapsedSimSeconds: number; durationSimSeconds: number } | undefined => {
    if (!(job.kind === 'action' && (job.jobType === VESSEL_POUR || job.jobType === GENERATOR_POUR))) {
      return undefined;
    }
    const rest = restOfPour(job.jobType, job.params);
    if (!rest?.ok) {
      return undefined;
    }
    const sourceUid = numberParam(job.params, 'sourceUid');
    const { microlitresPerSimSecond } =
      job.jobType === VESSEL_POUR
        ? vesselTuning(sourceUid, numberParam(job.params, 'receiverUid'))
        : stepOf(inventory.itemByUid(sourceUid)!);
    const before = beforeOf(job.params);
    return {
      elapsedSimSeconds: before + job.elapsed,
      durationSimSeconds: before + rest.volumeMicrolitres / microlitresPerSimSecond,
    };
  };

  return {
    progress,
    /** Takes the queue the jobs run on, before any press. */
    bind,
    vesselRefusal,
    /** Starts a pour between two vessels, which runs on until one is empty or full. */
    pour: (sourceUid: number, receiverUid: number): string | undefined => {
      const reason = vesselRefusal(sourceUid, receiverUid);
      if (!reason) {
        enqueueVessel(sourceUid, receiverUid, 'last', 0);
      }
      return reason;
    },
    fillerAdmission,
    pressFiller,
    /**
     * Stops each pour into a generator whose hand let go of its use, keeping the finished steps. The press picked the
     * tank, so looking elsewhere goes on; each step asks reach again.
     */
    releaseUnheld: (held: (hand: HandSide) => boolean): void => {
      releaseHeldJobs(queue, [GENERATOR_POUR], held);
    },
  };
};
