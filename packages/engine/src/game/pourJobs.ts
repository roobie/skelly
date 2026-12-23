// Pouring between two vessels as handling jobs, a step at a time.

import { coreLabel, coreMessage } from '../core/coreText.ts';
import type { HandlingQueue, JobParams } from '../core/handling.ts';
import type { Inventory } from '../core/inventory.ts';
import { pourRefusal, pourTuning } from '../core/options.ts';
import type { ReachSnapshot } from '../core/reach.ts';

export const VESSEL_POUR = 'pour.vessel';

export interface PourJobsOptions {
  readonly inventory: Inventory;
  readonly reach: () => ReachSnapshot;
  /** Why the body can do nothing now. */
  readonly bodyRefusal: () => string | undefined;
}

const numberParam = (params: JobParams, name: string): number => {
  const value = params[name];
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Invalid pour job ${name}`);
  }
  return value as number;
};

export const createPourJobs = ({ inventory, reach, bodyRefusal }: PourJobsOptions) => {
  /** The controlled character's handling queue, which `bind` sets and a new character replaces. */
  let queue: HandlingQueue;
  const { registry } = inventory;
  const label = (): string => coreLabel(registry, 'pour');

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
  };
};
