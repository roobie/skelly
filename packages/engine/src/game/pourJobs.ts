// Pouring as handling jobs, a step at a time: between two vessels, or from a held one into the tank behind a filler, a
// generator's or a vehicle's, while the hand's use is held (`packages/deadvox/docs/electricity.md`, "Refuelling";
// `packages/deadvox/docs/vehicles.md`, "Fuel tanks hold liquid"). A held vessel fills from liquid in the terrain the
// same way, and the terrain holds no account of it: only the vessel's contents record what was taken.

import type { BlockEntity } from '../core/blockEntities.ts';
import { coreLabel, coreMessage } from '../core/coreText.ts';
import type { HandlingQueue, Job, JobParams } from '../core/handling.ts';
import type { InteractionTarget } from '../core/interactionPick.ts';
import type { HandSide, Inventory } from '../core/inventory.ts';
import { defOf, type Item } from '../core/items.ts';
import type { LiquidSurfaceHit } from '../core/liquidSurfacePick.ts';
import { type LiquidEnd, type LiquidTransferPlan, vesselEnd } from '../core/liquids.ts';
import { liquidPlanRefusal, pourRefusal, pourTuning } from '../core/options.ts';
import { FILLER_PART } from '../core/powerInstruments.ts';
import type { ReachSnapshot } from '../core/reach.ts';
import type { SitePower } from '../core/sitePower.ts';
import { isTerrainReceiver, planTerrainFill, type TerrainFillStep } from '../core/terrainFill.ts';
import type { SimTimestamp } from '../core/time.ts';
import { shutAway, underRemoval } from '../core/vehicleInstances.ts';
import { handParam, releaseHeldJobs } from './heldJobs.ts';
import { selectPrimaryAction } from './primaryAction.ts';

export const VESSEL_POUR = 'pour.vessel';
export const FILLER_POUR = 'pour.filler';
export const TERRAIN_FILL = 'fill.terrain';

/**
 * A surface with the look that picked it. The eye leads the neck, so turning moves it: asking again at the pressed look
 * keeps the pick's own sight line until the body moves.
 */
export type AimedSurface = LiquidSurfaceHit & { readonly yaw: number; readonly pitch: number };

/** What filling from the terrain asks of the world. */
export interface TerrainFillSource {
  /** The surface the player's aim meets now. */
  readonly aim: () => AimedSurface | undefined;
  /** Why the pinned surface can't be taken from now: gone, covered, hidden, unloaded or out of reach. */
  readonly refusal: (surface: AimedSurface) => string | undefined;
}

/** A filler a held vessel can pour at: a generator's, or a vehicle's cap on the part in `fittingId`. */
export type FillerEnd =
  | { readonly kind: 'generator'; readonly entity: BlockEntity }
  | { readonly kind: 'vehicle'; readonly vehicleId: number; readonly fittingId: string; readonly port: string };

/** The filler a pick lands on, if it lands on one. */
export const fillerEndOf = (target: InteractionTarget | undefined): FillerEnd | undefined => {
  if (target?.kind === 'furniture') {
    return target.part === FILLER_PART ? { kind: 'generator', entity: target.entity } : undefined;
  }
  if (!(target?.kind === 'vehicle' && target.filler)) {
    return undefined;
  }
  const { vehicleId, fittingId, filler } = target;
  return { kind: 'vehicle', vehicleId, fittingId, port: filler.port };
};

export interface PourJobsOptions {
  readonly inventory: Inventory;
  readonly power: SitePower | undefined;
  readonly reach: () => ReachSnapshot;
  readonly now: () => SimTimestamp;
  /** Why the body can do nothing now. */
  readonly bodyRefusal: () => string | undefined;
  /** Why the body can't use this hand now. */
  readonly handRefusal: (hand: HandSide) => string | undefined;
  readonly terrain: TerrainFillSource;
}

/** What a press of one hand's use does with a held vessel, and why it would be refused. */
export type HandLiquid = { readonly refusal: string | undefined } & (
  | { readonly kind: 'pour'; readonly end: FillerEnd }
  | { readonly kind: 'fill'; readonly surface: AimedSurface }
);

/** A pinned surface as a job keeps it. */
const surfaceParam = ({ cell, block, liquid, point, yaw, pitch }: AimedSurface): JobParams => ({
  cell: [...cell],
  block,
  liquid,
  point: [...point],
  yaw,
  pitch,
});

const surfaceFrom = ({ surface }: JobParams): AimedSurface => {
  if (typeof surface !== 'object' || surface === null || Array.isArray(surface)) {
    throw new Error('Invalid fill job surface');
  }
  return surface as unknown as AimedSurface;
};

const numberParam = (params: JobParams, name: string): number => {
  const value = params[name];
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Invalid pour job ${name}`);
  }
  return value as number;
};

const stringParam = (params: JobParams, name: string): string => {
  const value = params[name];
  if (typeof value !== 'string') {
    throw new Error(`Invalid pour job ${name}`);
  }
  return value;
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

interface Refused {
  readonly ok: false;
  readonly refusal: string;
}
/** A next step that can be taken, and the tank that takes it. */
type FillerPlan = (Extract<LiquidTransferPlan, { ok: true }> & { readonly tank: FillerTank }) | Refused;

const refused = (refusal: string): Refused => ({ ok: false, refusal });

/** A filler with no tank behind it, and why. */
interface NoTank {
  readonly absent: string;
}

/** The tank behind a filler, as a step of a pour finds it. */
interface FillerTank {
  /** Why the cap or its tank can't be poured at now, the body apart. */
  readonly barred: () => string | undefined;
  readonly plan: (item: Item, limitMicrolitres?: number) => LiquidTransferPlan;
  /** Moves what `plan` found: out of the vessel and into the tank together. */
  readonly commit: (item: Item, limitMicrolitres: number) => void;
  /** Whether a press finds too little room to start on. */
  readonly brimmed: (stepMicrolitres: number) => boolean;
}

export const createPourJobs = ({
  inventory,
  power,
  reach,
  now,
  bodyRefusal,
  handRefusal,
  terrain,
}: PourJobsOptions) => {
  /** The controlled character's handling queue, which `bind` sets and a new character replaces. */
  let queue: HandlingQueue;
  const { registry, entities, vehicles } = inventory;
  const label = (): string => coreLabel(registry, 'pour');
  const gone = (): string => coreMessage(registry, 'gone');
  const stepOf = (item: Item) => defOf(registry, item.type).vessel!.pour!;

  /** Each hand that holds one of the two vessels has to be free to act. */
  const vesselRefusal = (sourceUid: number, receiverUid: number): string | undefined =>
    bodyRefusal() ??
    (['left', 'right'] as const)
      .filter((hand) => {
        const uid = inventory.hands[hand]?.uid;
        return uid === sourceUid || uid === receiverUid;
      })
      .map(handRefusal)
      .find((refusal) => refusal !== undefined) ??
    pourRefusal(reach(), sourceUid, receiverUid);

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

  /** A generator's tank is read at the instant of the call, after power has settled to it. */
  const generatorTank = (entity: BlockEntity): FillerTank | undefined => {
    if (!power?.tank(entity)) {
      return undefined;
    }
    const tank = () => power.tank(entity)!;
    return {
      barred: () => (inventory.canReachEntity(entity) ? entities.useRefusal(entity) : coreMessage(registry, 'tooFar')),
      plan: (item, limit) => inventory.planPourOut(item.uid, tank(), limit),
      commit: (item, limit) => {
        const plan = inventory.pourOut(item.uid, tank(), limit);
        if (plan.ok) {
          power.refuel(now(), entity, plan.volumeMicrolitres);
        }
      },
      // A running generator makes a sliver of room at once.
      brimmed: (step) => roomOf(tank()) < step,
    };
  };

  /** Undefined when the part that draws the cap is gone. */
  const vehicleTank = ({
    vehicleId,
    fittingId,
    port,
  }: Extract<FillerEnd, { kind: 'vehicle' }>): FillerTank | NoTank | undefined => {
    const vehicle = vehicles.get(vehicleId);
    const owner = vehicle?.fittings.find(({ id }) => id === fittingId);
    if (!(vehicle && owner)) {
      return undefined;
    }
    const tankId = owner.fillers?.[port];
    const tank = vehicle.fittings.find(({ id }) => id === tankId);
    const capInWork = (): string | undefined =>
      underRemoval(vehicle, fittingId) ? coreMessage(registry, 'inWork') : undefined;
    if (!tank) {
      return { absent: capInWork() ?? coreMessage(registry, 'noTank') };
    }
    return {
      barred: () => {
        const work = capInWork();
        if (work) {
          return work;
        }
        if (underRemoval(vehicle, tank.id)) {
          return coreMessage(registry, 'noTank');
        }
        if (inventory.canReachFiller(vehicleId, tank.id)) {
          return;
        }
        return coreMessage(registry, shutAway(vehicle, fittingId) ? 'shutAway' : 'tooFar');
      },
      plan: (item, limit) => inventory.planLiquidTransfer(item.uid, tank.item.uid, limit),
      commit: (item, limit) => {
        inventory.transferLiquid(item.uid, tank.item.uid, limit);
      },
      // A running engine makes a sliver of room at once, as a running generator does.
      brimmed: (step) => {
        const end = vesselEnd(registry, tank.item);
        return end.ok && roomOf(end.end) < step;
      },
    };
  };

  const tankOf = (end: FillerEnd): FillerTank | NoTank | undefined =>
    end.kind === 'generator' ? generatorTank(end.entity) : vehicleTank(end);

  /** Why `item` can't pour into this tank now, and the plan of its next step when it can. */
  const fillerPlan = (hand: HandSide, item: Item, tank: FillerTank | NoTank): FillerPlan => {
    if ('absent' in tank) {
      return refused(tank.absent);
    }
    const barred = tank.barred() ?? bodyRefusal() ?? handRefusal(hand);
    if (barred) {
      return refused(barred);
    }
    const plan = tank.plan(item, stepOf(item).incrementMicrolitres);
    return plan.ok ? { ...plan, tank } : refused(liquidPlanRefusal(inventory, plan.reason, item, item.on === true));
  };

  /**
   * What a press of this hand's use at a filler would do; undefined when the press is not the pour's: the hand holds no
   * pouring vessel, there is no tank to have a filler, or the vessel's own use comes first.
   */
  const fillerAdmission = (hand: HandSide, end: FillerEnd): { refusal: string | undefined } | undefined => {
    const item = inventory.hands[hand];
    const tank = tankOf(end);
    const pours =
      item && defOf(registry, item.type).vessel?.pour && selectPrimaryAction(inventory, hand).kind === 'none';
    if (!(pours && tank)) {
      return undefined;
    }
    const plan = fillerPlan(hand, item, tank);
    if (!plan.ok) {
      return { refusal: plan.refusal };
    }
    return {
      refusal: plan.tank.brimmed(stepOf(item).incrementMicrolitres)
        ? coreMessage(registry, 'liquidReceiverFull')
        : undefined,
    };
  };

  const endParams = (end: FillerEnd): JobParams =>
    end.kind === 'generator'
      ? { entityUid: end.entity.uid }
      : { vehicleId: end.vehicleId, fittingId: end.fittingId, port: end.port };

  /** The filler a job names; undefined once its piece is gone. */
  const endFrom = (params: JobParams): FillerEnd | undefined => {
    if (params.entityUid !== undefined) {
      const entity = entities.byUid(numberParam(params, 'entityUid'));
      return entity && { kind: 'generator', entity };
    }
    return {
      kind: 'vehicle',
      vehicleId: numberParam(params, 'vehicleId'),
      fittingId: stringParam(params, 'fittingId'),
      port: stringParam(params, 'port'),
    };
  };

  const enqueueFiller = (hand: HandSide, end: FillerEnd, position: 'last' | 'next', beforeSimSeconds: number): void => {
    const item = inventory.hands[hand]!;
    const tank = tankOf(end);
    const plan = tank && fillerPlan(hand, item, tank);
    if (!plan?.ok) {
      return;
    }
    const enqueue = position === 'next' ? 'enqueueNextAction' : 'enqueueAction';
    queue[enqueue](FILLER_POUR, label(), plan.volumeMicrolitres / stepOf(item).microlitresPerSimSecond, {
      ...endParams(end),
      sourceUid: item.uid,
      hand,
      held: true,
      beforeSimSeconds,
    });
  };

  /** A press of a held vessel at a filler: starts the pour, or says why not. */
  const pressFiller = (hand: HandSide, end: FillerEnd): string | undefined => {
    const admission = fillerAdmission(hand, end);
    if (admission && !admission.refusal) {
      enqueueFiller(hand, end, 'last', 0);
    }
    return admission?.refusal;
  };

  /** The next step into the vessel `receiverUid` in `hand`, asked afresh of everything that can change. */
  const fillStep = (
    hand: HandSide,
    receiverUid: number,
    surface: AimedSurface,
    limitMicrolitres?: number,
  ): TerrainFillStep => {
    const item = inventory.hands[hand];
    if (item?.uid !== receiverUid) {
      return refused(gone());
    }
    const barred =
      bodyRefusal() ??
      handRefusal(hand) ??
      (selectPrimaryAction(inventory, hand).kind === 'none'
        ? terrain.refusal(surface)
        : coreMessage(registry, 'liquidTransferRefused'));
    return barred ? refused(barred) : planTerrainFill(inventory, item, surface.liquid, limitMicrolitres);
  };

  /**
   * The first step a press of this hand's use at a liquid surface would take; undefined when the press is not a fill's:
   * the hand holds no pouring vessel, or the vessel's own use comes first.
   */
  const firstFillStep = (hand: HandSide, surface: AimedSurface): TerrainFillStep | undefined => {
    const item = inventory.hands[hand];
    const fills =
      item && isTerrainReceiver(registry, item.type) && selectPrimaryAction(inventory, hand).kind === 'none';
    return fills ? fillStep(hand, item.uid, surface) : undefined;
  };

  /** What a press would do; undefined when the press is not a fill's. */
  const fillAdmission = (hand: HandSide, surface: AimedSurface): { refusal: string | undefined } | undefined => {
    const step = firstFillStep(hand, surface);
    return step && { refusal: step.ok ? undefined : step.refusal };
  };

  const enqueueFill = (
    step: Extract<TerrainFillStep, { ok: true }>,
    { hand, surface, beforeSimSeconds }: { hand: HandSide; surface: AimedSurface; beforeSimSeconds: number },
    position: 'last' | 'next',
  ): void => {
    const enqueue = position === 'next' ? 'enqueueNextAction' : 'enqueueAction';
    queue[enqueue](TERRAIN_FILL, coreLabel(registry, 'fill'), step.durationSimSeconds, {
      hand,
      held: true,
      receiverUid: inventory.hands[hand]!.uid,
      surface: surfaceParam(surface),
      limitMicrolitres: step.volumeMicrolitres,
      beforeSimSeconds,
    });
  };

  /** A press of a held vessel at a liquid surface: starts filling, or says why not. */
  const pressFill = (hand: HandSide, surface: AimedSurface): string | undefined => {
    const step = firstFillStep(hand, surface);
    if (!step?.ok) {
      return step?.refusal;
    }
    enqueueFill(step, { hand, surface, beforeSimSeconds: 0 }, 'last');
    return undefined;
  };

  /**
   * The one answer the hint and the press share: an aimed filler, its refusal included, comes before the liquid the aim
   * meets, and undefined leaves the press to its ordinary use.
   */
  const handLiquid = (hand: HandSide, target: InteractionTarget | undefined): HandLiquid | undefined => {
    const end = fillerEndOf(target);
    const pour = end && fillerAdmission(hand, end);
    if (end && pour) {
      return { kind: 'pour', end, refusal: pour.refusal };
    }
    const item = inventory.hands[hand];
    const surface = item && isTerrainReceiver(registry, item.type) ? terrain.aim() : undefined;
    const fill = surface && fillAdmission(hand, surface);
    return surface && fill ? { kind: 'fill', surface, refusal: fill.refusal } : undefined;
  };

  const completeFill = (params: JobParams): string | undefined => {
    const hand = handParam(params);
    const receiverUid = numberParam(params, 'receiverUid');
    const surface = surfaceFrom(params);
    const limit = numberParam(params, 'limitMicrolitres');
    const step = fillStep(hand, receiverUid, surface, limit);
    if (!step.ok) {
      return step.refusal;
    }
    const { liquid } = surface;
    const receipt = inventory.receiveLiquids([{ liquid, volumeMicrolitres: step.volumeMicrolitres }], {
      receivers: [{ liquid, uid: receiverUid }],
    });
    if (!receipt.ok) {
      return coreMessage(registry, 'liquidTransferRefused');
    }
    // The time the step was given, though the room may since have taken less.
    const timed = limit / stepOf(inventory.hands[hand]!).microlitresPerSimSecond;
    // A vessel now full takes no next step, which ends the chain quietly.
    const next = fillStep(hand, receiverUid, surface);
    if (next.ok) {
      enqueueFill(next, { hand, surface, beforeSimSeconds: beforeOf(params) + timed }, 'next');
    }
    return undefined;
  };

  const bind = (next: HandlingQueue): void => {
    queue = next;
    queue.registerAction(TERRAIN_FILL, completeFill);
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

    queue.registerAction(FILLER_POUR, (params): string | undefined => {
      const end = endFrom(params);
      const hand = handParam(params);
      const item = inventory.hands[hand];
      if (!(end && item?.uid === numberParam(params, 'sourceUid'))) {
        return gone();
      }
      if (end.kind === 'generator') {
        power?.advance(now());
      }
      const tank = tankOf(end);
      if (!tank) {
        return gone();
      }
      const plan = fillerPlan(hand, item, tank);
      if (!plan.ok) {
        return plan.refusal;
      }
      plan.tank.commit(item, stepOf(item).incrementMicrolitres);
      // Planned at the instant the step ends, so a tank it filled has no room for another.
      const before = beforeOf(params) + plan.volumeMicrolitres / stepOf(item).microlitresPerSimSecond;
      enqueueFiller(hand, end, 'next', before);
      return undefined;
    });
  };

  /** What is left to move before the source is empty or the receiving end full, whichever is first. */
  const restOfPour = (jobType: string, params: JobParams): LiquidTransferPlan | undefined => {
    const sourceUid = numberParam(params, 'sourceUid');
    if (jobType === VESSEL_POUR) {
      return inventory.planLiquidTransfer(sourceUid, numberParam(params, 'receiverUid'));
    }
    const end = endFrom(params);
    const item = inventory.itemByUid(sourceUid);
    const tank = end && tankOf(end);
    return item && tank && !('absent' in tank) ? tank.plan(item) : undefined;
  };

  /** The gauge of a fill: its finished steps and this one, against the room left to fill. */
  const fillProgress = ({ params, elapsed }: Extract<Job, { kind: 'action' }>) => {
    const item = inventory.itemByUid(numberParam(params, 'receiverUid'));
    const end = vesselEnd(registry, item);
    const room = end.ok ? roomOf(end.end) : 0;
    if (!(item && room > 0)) {
      return;
    }
    const before = beforeOf(params);
    return {
      elapsedSimSeconds: before + elapsed,
      durationSimSeconds: before + room / stepOf(item).microlitresPerSimSecond,
    };
  };

  /** The whole pour or fill `job` is a step of, in seconds, for the handling gauge; undefined for any other job. */
  const progress = (job: Job): { elapsedSimSeconds: number; durationSimSeconds: number } | undefined => {
    if (job.kind === 'action' && job.jobType === TERRAIN_FILL) {
      return fillProgress(job);
    }
    if (!(job.kind === 'action' && (job.jobType === VESSEL_POUR || job.jobType === FILLER_POUR))) {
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
    fillAdmission,
    pressFill,
    handLiquid,
    /**
     * Stops each pour at a filler, and each fill, whose hand let go of its use, keeping the finished steps. The press
     * picked the tank or surface, so looking elsewhere goes on; each step asks reach again. A fill also ends once its
     * vessel has left the hand.
     */
    releaseUnheld: (held: (hand: HandSide) => boolean): void => {
      releaseHeldJobs(queue, [FILLER_POUR, TERRAIN_FILL], held);
      for (const job of [...queue.jobs]) {
        if (
          job.kind === 'action' &&
          job.jobType === TERRAIN_FILL &&
          inventory.hands[handParam(job.params)]?.uid !== numberParam(job.params, 'receiverUid')
        ) {
          queue.cancelJob(job);
        }
      }
    },
  };
};
