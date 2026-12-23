// Plugging, unplugging and pairing as handling jobs, and the remote's press
// (`packages/deadvox/docs/electricity.md`, "Cable").

import { actionText } from '../core/actionText.ts';
import type { BlockEntity, CableEvent } from '../core/blockEntities.ts';
import type { Registry } from '../core/content.ts';
import type { Vec3 } from '../core/coords.ts';
import { coreMessage } from '../core/coreText.ts';
import { type FurniturePart, socketOf } from '../core/furniturePick.ts';
import type { HandlingQueue, JobParams } from '../core/handling.ts';
import type { HandSide, Inventory } from '../core/inventory.ts';
import type { Item } from '../core/items.ts';
import {
  type CableOperation,
  leadAnchor,
  type PlugPlan,
  type PowerControl,
  type SitePower,
} from '../core/sitePower.ts';
import type { SoundId } from '../core/soundEvents.ts';

export const CABLE_PLUG = 'cable.plug';
export const CABLE_UNPLUG = 'cable.unplug';
export const REMOTE_PAIR = 'remote.pair';

export interface CableJobsOptions {
  readonly inventory: Inventory;
  readonly power: SitePower | undefined;
  readonly blockSize: number;
  /** The controlled character's feet, in blocks. */
  readonly feet: () => Readonly<Vec3>;
  /** Why the body can't use this hand now. */
  readonly handRefusal: (hand: HandSide) => string | undefined;
  readonly playOwnSound: (event: SoundId) => void;
  readonly playWorldSound: (event: SoundId, pos: Vec3) => void;
  readonly setSwitch: (control: PowerControl, enabled: boolean) => void;
}

const numberParam = (params: JobParams, name: string): number => {
  const value = params[name];
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Invalid cable job ${name}`);
  }
  return value as number;
};

const handParam = (params: JobParams): HandSide => {
  if (params.hand !== 'left' && params.hand !== 'right') {
    throw new Error('Invalid cable job hand');
  }
  return params.hand;
};

/** The sound content gives a cable transition; a pairing is silent beyond the remote's own click. */
const cableSoundOf = (registry: Registry, { kind, itemType }: CableEvent): SoundId | undefined => {
  const { cable, remote } = registry.items.get(itemType)!;
  switch (kind) {
    case 'plug':
      return cable?.plugSound;
    case 'unplug':
      return cable?.unplugSound;
    case 'snap':
      return cable?.snapSound;
    case 'relay':
      return remote?.relaySound;
    default:
      return undefined;
  }
};

export const createCableJobs = ({
  inventory,
  power,
  blockSize,
  feet,
  handRefusal,
  playOwnSound,
  playWorldSound,
  setSwitch,
}: CableJobsOptions) => {
  /** The controlled character's handling queue, which `bind` sets and a new character replaces. */
  let queue: HandlingQueue;
  const { registry, entities } = inventory;
  entities.onCableEvent = (event) => {
    const sound = cableSoundOf(registry, event);
    if (sound) {
      playWorldSound(sound, event.pos);
    }
  };
  const labels = actionText(registry).cables;
  const gone = (): string => coreMessage(registry, 'gone');
  const anchor = (): Vec3 => leadAnchor(registry, feet(), blockSize);

  /** Reach and the say of the piece and the hand, asked at the press and again when the job ends. */
  const gate = (entity: BlockEntity, hand: HandSide): string | undefined =>
    inventory.canReachEntity(entity)
      ? (entities.useRefusal(entity) ?? handRefusal(hand))
      : coreMessage(registry, 'tooFar');

  const handOf = (itemUid: number): HandSide | undefined =>
    (['left', 'right'] as const).find((side) => inventory.hands[side]?.uid === itemUid);

  /** What a press of the held coil at a piece would do; undefined when the piece takes no cable. */
  const plugAdmission = (
    hand: HandSide,
    item: Item,
    entity: BlockEntity,
    part: FurniturePart | undefined,
  ): PlugPlan | undefined => {
    if (!(power && entities.socketCount(entity) > 0)) {
      return undefined;
    }
    const refusal = gate(entity, hand);
    return refusal ? { refusal } : power.plugPlan(item.uid, entity, socketOf(part), anchor());
  };

  const pressCable = (
    hand: HandSide,
    item: Item,
    entity: BlockEntity,
    part: FurniturePart | undefined,
  ): string | undefined => {
    const plan = plugAdmission(hand, item, entity, part);
    if (!plan || 'refusal' in plan) {
      return plan?.refusal;
    }
    const lead = entities.leadPiece();
    queue.enqueueAction(CABLE_PLUG, labels.plug, registry.items.get(item.type)!.cable!.plugSimSeconds, {
      entityUid: entity.uid,
      itemUid: item.uid,
      hand,
      socket: plan.socket,
      leadPiece: lead?.entity.uid ?? 0,
      leadSocket: lead?.lead.socket ?? 0,
      held: true,
    });
    return undefined;
  };

  /** The hand an unplug works with: the one holding the lead's coil, or the one a laid cable's coil would enter. */
  const unplugWork = (
    entity: BlockEntity,
    socket: number,
  ): { itemUid: number; hand: HandSide; lead: boolean } | { refusal: string } => {
    const plan = power?.unplugPlan(entity, socket, anchor()) ?? { refusal: gone() };
    if ('refusal' in plan) {
      return plan;
    }
    const hand = plan.kind === 'lead' ? handOf(plan.itemUid) : plan.hand;
    return hand ? { itemUid: plan.itemUid, hand, lead: plan.kind === 'lead' } : { refusal: gone() };
  };

  const unplugAdmission = (entity: BlockEntity, socket: number) => {
    const work = unplugWork(entity, socket);
    if ('refusal' in work) {
      return work;
    }
    const refusal = gate(entity, work.hand);
    return refusal ? { refusal } : work;
  };

  const unplug = ({ entityUid, itemUid, socket }: CableOperation): string | undefined => {
    const entity = entities.byUid(entityUid);
    if (!entity) {
      return gone();
    }
    const work = unplugAdmission(entity, socket);
    if ('refusal' in work) {
      return work.refusal;
    }
    if (work.itemUid !== itemUid) {
      return gone();
    }
    queue.enqueueAction(
      CABLE_UNPLUG,
      labels.unplug,
      registry.items.get(inventory.itemByUid(itemUid)!.type)!.cable!.unplugSimSeconds,
      {
        entityUid,
        itemUid,
        socket,
        hand: work.hand,
        lead: work.lead,
      },
    );
    return undefined;
  };

  /** What a press of the held remote at a piece would start; undefined when the piece is no switch box. */
  const pairAdmission = (hand: HandSide, item: Item, entity: BlockEntity) => {
    if (!entities.isSwitchBox(entity)) {
      return;
    }
    const untie = entity.pairedRemote === item.uid;
    return { label: untie ? labels.untie : labels.pair, refusal: gate(entity, hand) };
  };

  /** A press of a held remote: a click, then pairing at an aimed switch box or a flip of the paired one. */
  const pressRemote = (hand: HandSide, item: Item, aimed: BlockEntity | undefined): string | undefined => {
    const spec = registry.items.get(item.type)!.remote!;
    playOwnSound(spec.clickSound);
    const pairing = aimed && pairAdmission(hand, item, aimed);
    if (pairing) {
      if (!pairing.refusal) {
        queue.enqueueAction(REMOTE_PAIR, pairing.label, spec.pairSimSeconds, {
          entityUid: aimed.uid,
          itemUid: item.uid,
          hand,
          paired: aimed.pairedRemote ?? 0,
          held: true,
        });
      }
      return pairing.refusal;
    }
    const target = power?.remoteTarget(item.uid, anchor());
    if (!target || entities.useRefusal(target.box) || handRefusal(hand)) {
      return handRefusal(hand);
    }
    setSwitch(target.control, !target.control.enabled);
    entities.emitCable('relay', target.box, undefined, item);
    return undefined;
  };

  const bind = (next: HandlingQueue): void => {
    queue = next;
    queue.registerAction(CABLE_PLUG, (params) => {
      const entity = entities.byUid(numberParam(params, 'entityUid'));
      const hand = handParam(params);
      const itemUid = numberParam(params, 'itemUid');
      const lead = entities.leadPiece();
      if (
        !(entity && power) ||
        inventory.hands[hand]?.uid !== itemUid ||
        (lead?.entity.uid ?? 0) !== numberParam(params, 'leadPiece') ||
        (lead?.lead.socket ?? 0) !== numberParam(params, 'leadSocket')
      ) {
        return gone();
      }
      return gate(entity, hand) ?? power.plug(itemUid, entity, numberParam(params, 'socket'), anchor());
    });

    queue.registerAction(CABLE_UNPLUG, (params) => {
      const entity = entities.byUid(numberParam(params, 'entityUid'));
      if (!(entity && power)) {
        return gone();
      }
      const socket = numberParam(params, 'socket');
      const work = unplugAdmission(entity, socket);
      if ('refusal' in work) {
        return work.refusal;
      }
      const same =
        work.itemUid === numberParam(params, 'itemUid') &&
        work.lead === params.lead &&
        (!work.lead || work.hand === handParam(params));
      return same ? power.unplug(entity, socket, anchor()) : gone();
    });

    queue.registerAction(REMOTE_PAIR, (params) => {
      const box = entities.byUid(numberParam(params, 'entityUid'));
      const hand = handParam(params);
      const itemUid = numberParam(params, 'itemUid');
      const remote = inventory.hands[hand];
      if (!(box && remote?.uid === itemUid) || (box.pairedRemote ?? 0) !== numberParam(params, 'paired')) {
        return gone();
      }
      const refusal = gate(box, hand);
      if (!refusal) {
        entities.pairRemote(box, box.pairedRemote === itemUid ? undefined : itemUid);
        entities.emitCable('paired', box, undefined, remote);
      }
      return refusal;
    });
  };

  return {
    /** Takes the queue the jobs run on, before any press. */
    bind,
    anchor,
    plugAdmission,
    pressCable,
    pairAdmission,
    unplugAdmission,
    unplug,
    pressRemote,
    /** Whether the held remote's paired box is within its range, which its lamp shows. */
    remoteInRange: (remoteUid: number): boolean => power?.remoteTarget(remoteUid, anchor()) !== undefined,
    /** Drops each held job whose hand let go of its use, with nothing changed. */
    releaseUnheld: (held: (hand: HandSide) => boolean): void => {
      for (const job of [...queue.jobs]) {
        if (job.kind === 'action' && job.params.held === true && !held(handParam(job.params))) {
          queue.cancelJob(job);
        }
      }
    },
  };
};
