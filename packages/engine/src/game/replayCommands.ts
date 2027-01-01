import { actionText } from '../core/actionText.ts';
import { isCastRay } from '../core/castRules.ts';
import type { CellWorkReview } from '../core/cellWork.ts';
import type { RecoveryChoices, WorkOperation } from '../core/craftCommands.ts';
import type { CraftPreference, CraftSources } from '../core/crafting.ts';
import { type FaceAnchor, validFaceAnchor } from '../core/faceAnchor.ts';
import type { HandlingQueue } from '../core/handling.ts';
import type { Inventory, TargetState } from '../core/inventory.ts';
import type { PartServiceRequest } from '../core/partService.ts';
import type { CableOperation } from '../core/sitePower.ts';
import { TREE_SHAPES } from '../core/treeShapes.ts';
import { validVehicleWorkTarget } from '../core/vehicleInstances.ts';
import type { WorldDestination } from '../core/worldDestination.ts';
import { type CastAttempt, PLAYER_CASTER_ID } from './castCommit.ts';
import { type DownedBodyWay, isDownedBodyWay } from './downedBody.ts';
import type { SeatDoorway } from './playerSeat.ts';
import { QUICKBAR_SLOTS, type Quickbar } from './quickbar.ts';

/** What a press on a doorway of the occupied seat does: work its door, or get out through it. */
export type SeatDoorwayAct = 'door' | 'leave';

export type ReplayActionPayload =
  | { kind: 'liquid.pour'; sourceUid: number; receiverUid: number }
  | { kind: 'inventory.move'; itemUid: number; target: TargetState; count: number }
  | { kind: 'inventory.to-hands'; itemUid: number; feet: [number, number, number] }
  | { kind: 'inventory.inspect'; itemUid: number }
  | { kind: 'inventory.activate'; itemUid: number }
  | { kind: 'hand.action'; itemUid: number; actionId: string }
  | { kind: 'item.place'; itemUid: number; anchor: FaceAnchor }
  | { kind: 'item.pin'; itemUid: number }
  | { kind: 'inventory.wield-or-pocket'; itemUid: number; feet: [number, number, number] }
  | { kind: 'item.pickup'; itemUid: number; mode: 'pocket' | 'wield'; feet: [number, number, number] }
  | { kind: 'furniture.interact'; entityUid: number; alternatives?: true; part?: 'curtain' }
  | { kind: 'furniture.lift'; entityUid: number; floorLocked?: boolean }
  | { kind: 'furniture.use'; entityUid: number }
  | { kind: 'furniture.fire'; entityUid: number; lit: boolean }
  | { kind: 'furniture.process'; entityUid: number; fire: boolean }
  | { kind: 'furniture.slide'; entityUid: number; way: 'push' }
  | { kind: 'furniture.place'; pos: [number, number, number] }
  | { kind: 'cell.cut'; cell: [number, number, number] }
  | { kind: 'power.set'; entityUid: number; enabled: boolean }
  | { kind: 'charger.start'; entityUid: number }
  | { kind: 'charger.stop'; entityUid: number }
  | { kind: 'cable.unplug'; entityUid: number; itemUid: number; socket: number }
  | { kind: 'furniture.turn' }
  | { kind: 'furniture.tip' }
  | { kind: 'body.search'; bodyId: number }
  | { kind: 'actor.downed'; actorId: number; way: DownedBodyWay }
  | { kind: 'actor.search'; actorId: number }
  | { kind: 'inventory.search'; entityUid: number }
  | ({ kind: 'inventory.work'; itemUid: number; operation: WorkOperation } & RecoveryChoices)
  | { kind: 'inventory.assign'; slot: number; itemUid: number }
  | { kind: 'inventory.cancel-handling' }
  | { kind: 'firearm.attachment.fit'; firearmUid: number; slotId: string; attachmentUid: number }
  | { kind: 'firearm.attachment.remove'; firearmUid: number; slotId: string }
  | { kind: 'vehicle.part'; vehicleId: number; fittingId: string }
  | { kind: 'vehicle.seat'; vehicleId: number; fittingId: string }
  | ({ kind: 'vehicle.doorway'; act: SeatDoorwayAct } & SeatDoorway)
  | { kind: 'vehicle.move'; vehicleId: number; from: string; to: string }
  | { kind: 'consumable.load'; deviceUid: number; consumableUid: number }
  | { kind: 'consumable.unload'; deviceUid: number; target: TargetState }
  | { kind: 'craft.start'; recipeId: string; preference?: CraftPreference; sources?: CraftSources }
  | {
      kind: 'craft.place';
      recipeId: string;
      destination: WorldDestination;
      preference?: CraftPreference;
      sources?: CraftSources;
    }
  | {
      kind: 'craft.repair-entity';
      recipeId: string;
      entityUid: number;
      preference: CraftPreference;
      sources?: CraftSources;
    }
  | {
      kind: 'craft.repair-cell';
      expected: Readonly<{ epoch: number }>;
      recipeId: string;
      cell: [number, number, number];
      preference: CraftPreference;
      sources?: CraftSources;
    }
  | { kind: 'craft.take-apart-entity'; entityUid: number }
  | {
      kind: 'craft.take-apart-cell';
      cell: [number, number, number];
      expected: CellWorkReview;
    }
  | ({ kind: 'craft.service-part' } & PartServiceRequest)
  | { kind: 'craft.continue' }
  | { kind: 'craft.stop' }
  | { kind: 'action.wait' }
  | { kind: 'action.wake-hour'; gameHour: number | null }
  | { kind: 'item.throw.cancel' }
  | { kind: 'item.throw'; itemUid: number; hand: 'left' | 'right'; distance: number }
  | { kind: 'cast.cancel' }
  | {
      kind: 'cast.commit';
      abilityId: string;
      itemUid: number;
      hand: 'left' | 'right';
      origin: [number, number, number];
      aim: [number, number, number];
      heldSimSeconds: number;
    };

// Checked against the payload union both ways, so a new screen command cannot reach the recorder without an
// encodable id: `satisfies` refuses an extra kind, and the exported type names a missing one. A list, not a record
// keyed by kind, because time-lint reads a property named for a unit as a runtime temporal name.
const PAYLOAD_KINDS = [
  'liquid.pour',
  'inventory.move',
  'inventory.to-hands',
  'inventory.inspect',
  'inventory.activate',
  'hand.action',
  'item.place',
  'item.pin',
  'inventory.wield-or-pocket',
  'item.pickup',
  'furniture.interact',
  'furniture.lift',
  'furniture.use',
  'furniture.fire',
  'furniture.process',
  'furniture.slide',
  'furniture.place',
  'cell.cut',
  'power.set',
  'charger.start',
  'charger.stop',
  'furniture.turn',
  'furniture.tip',
  'body.search',
  'actor.downed',
  'actor.search',
  'inventory.search',
  'inventory.work',
  'inventory.assign',
  'inventory.cancel-handling',
  'firearm.attachment.fit',
  'firearm.attachment.remove',
  'vehicle.part',
  'vehicle.seat',
  'vehicle.doorway',
  'vehicle.move',
  'consumable.load',
  'consumable.unload',
  'craft.start',
  'craft.place',
  'craft.repair-entity',
  'craft.repair-cell',
  'craft.take-apart-entity',
  'craft.take-apart-cell',
  'craft.service-part',
  'craft.continue',
  'craft.stop',
  'action.wait',
  'action.wake-hour',
  'item.throw.cancel',
  'item.throw',
  'cast.cancel',
  'cast.commit',
  'cable.unplug',
] as const satisfies readonly ReplayActionPayload['kind'][];
type MissingPayloadKind = Exclude<ReplayActionPayload['kind'], (typeof PAYLOAD_KINDS)[number]>;
export const REPLAY_PAYLOAD_KINDS: [MissingPayloadKind] extends [never] ? typeof PAYLOAD_KINDS : MissingPayloadKind =
  PAYLOAD_KINDS;

const isFellReview = (value: Record<string, unknown>): boolean =>
  value.epoch === 0 &&
  typeof value.block === 'string' &&
  value.block.length > 0 &&
  isTriple(value.origin, Number.isSafeInteger) &&
  (TREE_SHAPES as readonly unknown[]).includes(value.shape) &&
  Object.keys(value).every((key) => ['kind', 'block', 'epoch', 'origin', 'shape'].includes(key));

const isDigReview = (value: Record<string, unknown>): boolean =>
  value.epoch === 0 &&
  typeof value.block === 'string' &&
  value.block.length > 0 &&
  Object.keys(value).every((key) => ['kind', 'block', 'epoch'].includes(key));

const isCellExpected = (value: unknown, rubble: boolean): boolean => {
  if (!value || typeof value !== 'object' || !('epoch' in value)) {
    return false;
  }
  if (rubble && 'kind' in value && value.kind === 'fell') {
    return isFellReview(value as Record<string, unknown>);
  }
  if (rubble && 'kind' in value && value.kind === 'dig') {
    return isDigReview(value as Record<string, unknown>);
  }
  return (
    Number.isSafeInteger(value.epoch) &&
    (value.epoch as number) >= (rubble ? 0 : 1) &&
    (!rubble ||
      ('kind' in value &&
        value.kind === 'rubble' &&
        'block' in value &&
        typeof value.block === 'string' &&
        value.block.length > 0)) &&
    Object.keys(value).every((key) => key === 'epoch' || (rubble && (key === 'block' || key === 'kind')))
  );
};

const isUid = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const isTriple = (value: unknown, isPart: (part: unknown) => boolean = Number.isFinite): boolean =>
  Array.isArray(value) && value.length === 3 && value.every(isPart);
const isSpot = (value: unknown): boolean =>
  Boolean(value) &&
  typeof value === 'object' &&
  Number.isSafeInteger((value as { x?: unknown }).x) &&
  Number.isSafeInteger((value as { y?: unknown }).y) &&
  typeof (value as { rotated?: unknown }).rotated === 'boolean';
const isSpotPart = (target: Record<string, unknown>): boolean =>
  (target.at === undefined || isSpot(target.at)) &&
  (target.ontoUid === undefined || isUid(target.ontoUid)) &&
  (target.reserved === undefined || target.reserved === true);
const isTargetState = (value: unknown): value is TargetState => {
  if (!(value && typeof value === 'object')) {
    return false;
  }
  const target = value as Record<string, unknown>;
  switch (target.kind) {
    case 'face':
      return validFaceAnchor(target.anchor);
    case 'hand':
      return target.side === 'right' || target.side === 'left';
    case 'worn':
      return true;
    case 'pocket':
      return (
        isUid(target.ownerUid) &&
        Number.isSafeInteger(target.pocket) &&
        (target.pocket as number) >= 0 &&
        isSpotPart(target)
      );
    case 'pile':
      return (
        Array.isArray(target.pos) && target.pos.length === 3 && target.pos.every(Number.isFinite) && isSpotPart(target)
      );
    case 'furniture':
      return (
        isUid(target.entityUid) &&
        Number.isSafeInteger(target.pocket) &&
        (target.pocket as number) >= 0 &&
        isSpotPart(target)
      );
    default:
      return false;
  }
};

const isAttachmentPayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.firearmUid) &&
  typeof payload.slotId === 'string' &&
  (payload.kind !== 'firearm.attachment.fit' || isUid(payload.attachmentUid));

const isRecoveryChoices = (payload: Record<string, unknown>): boolean => {
  const { receivers, spillApproval: approval } = payload;
  return (
    (payload.recoveryOperation === undefined ||
      payload.recoveryOperation === 'salvage' ||
      payload.recoveryOperation === 'disassembly') &&
    (receivers === undefined ||
      (Array.isArray(receivers) &&
        receivers.every((row: unknown) => {
          if (!row || typeof row !== 'object') {
            return false;
          }
          const entry = row as Record<string, unknown>;
          return typeof entry.liquid === 'string' && entry.liquid.length > 0 && isUid(entry.uid);
        }))) &&
    (approval === undefined ||
      (Array.isArray(approval) &&
        approval.every((row: unknown) => {
          if (!row || typeof row !== 'object') {
            return false;
          }
          const entry = row as Record<string, unknown>;
          return (
            typeof entry.liquid === 'string' &&
            entry.liquid.length > 0 &&
            Number.isSafeInteger(entry.volumeMicrolitres) &&
            (entry.volumeMicrolitres as number) >= 0
          );
        })))
  );
};

const isPourPayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.sourceUid) && isUid(payload.receiverUid);

const isPowerPayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.entityUid) && typeof payload.enabled === 'boolean';

const isSlidePayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.entityUid) && payload.way === 'push';

/** A heat source's or a processor's action: the piece and which way. */
const isFirePayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.entityUid) && typeof payload[payload.kind === 'furniture.fire' ? 'lit' : 'fire'] === 'boolean';

const isInteractPayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.entityUid) &&
  (payload.alternatives === undefined || payload.alternatives === true) &&
  (payload.part === undefined || payload.part === 'curtain');

const isLiftPayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.entityUid) && (payload.floorLocked === undefined || typeof payload.floorLocked === 'boolean');

const isVehiclePartPayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.vehicleId) &&
  typeof payload.fittingId === 'string' &&
  payload.fittingId !== '' &&
  Object.keys(payload).length === 3;

const isVehicleMovePayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.vehicleId) &&
  [payload.from, payload.to].every((seat) => typeof seat === 'string' && seat !== '') &&
  Object.keys(payload).length === 4;

const isSeatDoorwayPayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.vehicleId) &&
  [payload.seat, payload.owner, payload.opening].every((id) => typeof id === 'string' && id !== '') &&
  (payload.act === 'door' || payload.act === 'leave') &&
  Object.keys(payload).length === 6;

/** An hour of the day, or null to sleep until rested. */
const isWakeGameHour = (value: unknown): boolean =>
  value === null || (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < 24);

const isCraftStartPayload = (payload: Record<string, unknown>): boolean =>
  typeof payload.recipeId === 'string' &&
  (payload.preference === undefined ||
    (payload.preference !== null &&
      typeof payload.preference === 'object' &&
      !Array.isArray(payload.preference) &&
      Object.entries(payload.preference).every(
        ([group, ref]) =>
          Number.isSafeInteger(Number(group)) &&
          Number(group) >= 0 &&
          ref !== null &&
          typeof ref === 'object' &&
          !Array.isArray(ref) &&
          Object.keys(ref).length === 2 &&
          (('kind' in ref &&
            ref.kind === 'item' &&
            'item' in ref &&
            typeof ref.item === 'string' &&
            ref.item.length > 0) ||
            ('kind' in ref &&
              ref.kind === 'liquid' &&
              'liquid' in ref &&
              typeof ref.liquid === 'string' &&
              ref.liquid.length > 0)),
      ))) &&
  (payload.sources === undefined ||
    (payload.sources !== null &&
      typeof payload.sources === 'object' &&
      !Array.isArray(payload.sources) &&
      Object.entries(payload.sources).every(
        ([group, uids]) =>
          Number.isSafeInteger(Number(group)) &&
          Number(group) >= 0 &&
          Array.isArray(uids) &&
          uids.every(isUid) &&
          new Set(uids).size === uids.length,
      )));

const isWorldDestination = (destination: unknown): boolean => {
  if (destination === null || typeof destination !== 'object' || !('kind' in destination)) {
    return false;
  }
  const fields = Object.keys(destination).length;
  switch (destination.kind) {
    case 'cell':
      return 'pos' in destination && isTriple(destination.pos, Number.isSafeInteger) && fields === 2;
    case 'run':
      return (
        fields === 4 &&
        'pos' in destination &&
        isTriple(destination.pos, Number.isSafeInteger) &&
        'axis' in destination &&
        (destination.axis === 'x' || destination.axis === 'z') &&
        'length' in destination &&
        Number.isSafeInteger(destination.length) &&
        (destination.length as number) > 0
      );
    case 'entity':
      return (
        'pos' in destination &&
        isTriple(destination.pos, Number.isFinite) &&
        'facing' in destination &&
        ['n', 's', 'e', 'w'].includes(destination.facing as string) &&
        fields === 3
      );
    case 'opening':
      return (
        'uid' in destination &&
        isUid(destination.uid) &&
        'side' in destination &&
        (destination.side === 'front' || destination.side === 'back') &&
        fields === 3
      );
    default:
      return false;
  }
};

const isCraftCommandPayload = (payload: Record<string, unknown>): boolean => {
  switch (payload.kind) {
    case 'craft.start':
      return isCraftStartPayload(payload);
    case 'craft.place':
      return (
        isCraftStartPayload(payload) &&
        isWorldDestination(payload.destination) &&
        Object.keys(payload).every((key) => ['kind', 'recipeId', 'destination', 'preference', 'sources'].includes(key))
      );
    case 'craft.repair-entity':
      return (
        isUid(payload.entityUid) &&
        payload.preference !== undefined &&
        isCraftStartPayload(payload) &&
        Object.keys(payload).every((key) => ['kind', 'recipeId', 'entityUid', 'preference', 'sources'].includes(key))
      );
    case 'craft.repair-cell':
      return (
        isCellExpected(payload.expected, false) &&
        isTriple(payload.cell, Number.isSafeInteger) &&
        payload.preference !== undefined &&
        isCraftStartPayload(payload) &&
        Object.keys(payload).every((key) =>
          ['kind', 'recipeId', 'cell', 'expected', 'preference', 'sources'].includes(key),
        )
      );
    case 'craft.take-apart-entity':
      return isUid(payload.entityUid) && Object.keys(payload).length === 2;
    case 'craft.take-apart-cell':
      return (
        isTriple(payload.cell, Number.isSafeInteger) &&
        isCellExpected(payload.expected, true) &&
        Object.keys(payload).length === 3
      );
    case 'craft.service-part':
      return isServicePartPayload(payload);
    default:
      return false;
  }
};

const isPartServiceTarget = (value: unknown): boolean => {
  const target = value as Record<string, unknown> | null | undefined;
  if (!target || Object.keys(target).length !== 3) {
    return false;
  }
  if (target.kind === 'piece') {
    return isUid(target.entityUid) && typeof target.slot === 'string' && target.slot !== '';
  }
  return target.kind === 'vehicle' && isUid(target.vehicleId) && validVehicleWorkTarget(target.site);
};

const isServicePartPayload = (payload: Record<string, unknown>): boolean =>
  isPartServiceTarget(payload.target) &&
  ((payload.operation === 'remove' && Object.keys(payload).length === 3) ||
    (payload.operation === 'fit' && isUid(payload.itemUid) && Object.keys(payload).length === 4));

const point = ([x, y, z]: [number, number, number]) => ({ x, y, z });

/** The attempt a recorded commit replays; the player is the only caster a recording holds. */
export const castAttemptOf = (payload: Extract<ReplayActionPayload, { kind: 'cast.commit' }>): CastAttempt => ({
  casterId: PLAYER_CASTER_ID,
  abilityId: payload.abilityId,
  sourceItemUid: payload.itemUid,
  hand: payload.hand,
  origin: point(payload.origin),
  aim: point(payload.aim),
  heldSimSeconds: payload.heldSimSeconds,
});

/** What a live release records for its commit. */
export const castCommitPayload = ({
  abilityId,
  sourceItemUid,
  hand,
  origin,
  aim,
  heldSimSeconds,
}: CastAttempt): Extract<ReplayActionPayload, { kind: 'cast.commit' }> => ({
  kind: 'cast.commit',
  abilityId,
  itemUid: sourceItemUid,
  hand,
  origin: [origin.x, origin.y, origin.z],
  aim: [aim.x, aim.y, aim.z],
  heldSimSeconds,
});

const isCastCommitPayload = (payload: Record<string, unknown>): boolean =>
  Object.keys(payload).length === 7 &&
  typeof payload.abilityId === 'string' &&
  payload.abilityId.length > 0 &&
  isUid(payload.itemUid) &&
  (payload.hand === 'left' || payload.hand === 'right') &&
  isTriple(payload.origin) &&
  isTriple(payload.aim) &&
  isCastRay(point(payload.origin as [number, number, number]), point(payload.aim as [number, number, number])) &&
  Number.isFinite(payload.heldSimSeconds) &&
  (payload.heldSimSeconds as number) >= 0;

const isFacePlacementPayload = (payload: Record<string, unknown>): boolean =>
  isUid(payload.itemUid) && validFaceAnchor(payload.anchor);
const isCablePayload = (payload: Record<string, unknown>): boolean =>
  Object.keys(payload).length === 4 &&
  isUid(payload.entityUid) &&
  isUid(payload.itemUid) &&
  Number.isSafeInteger(payload.socket) &&
  (payload.socket as number) >= 0;

export const isReplayActionPayload = (value: unknown): value is ReplayActionPayload => {
  if (!(value && typeof value === 'object' && !Array.isArray(value))) {
    return false;
  }
  const payload = value as Record<string, unknown>;
  switch (payload.kind) {
    case 'liquid.pour':
      return isPourPayload(payload);
    case 'inventory.move':
      return (
        isUid(payload.itemUid) &&
        isTargetState(payload.target) &&
        Number.isSafeInteger(payload.count) &&
        (payload.count as number) > 0
      );
    case 'inventory.to-hands':
    case 'inventory.wield-or-pocket':
      return isUid(payload.itemUid) && isTriple(payload.feet);
    case 'inventory.activate':
    case 'inventory.inspect':
    case 'item.pin':
      return isUid(payload.itemUid);
    case 'item.place':
      return isFacePlacementPayload(payload);
    case 'hand.action':
      return isUid(payload.itemUid) && typeof payload.actionId === 'string' && payload.actionId.length > 0;
    case 'power.set':
      return isPowerPayload(payload);
    case 'charger.start':
    case 'charger.stop':
    case 'inventory.search':
    case 'furniture.use':
      return isUid(payload.entityUid);
    case 'cable.unplug':
      return isCablePayload(payload);
    case 'furniture.fire':
    case 'furniture.process':
      return isFirePayload(payload);
    case 'furniture.interact':
      return isInteractPayload(payload);
    case 'furniture.lift':
      return isLiftPayload(payload);
    case 'furniture.slide':
      return isSlidePayload(payload);
    case 'furniture.place':
      return isTriple(payload.pos, Number.isSafeInteger);
    case 'cell.cut':
      return isTriple(payload.cell, Number.isSafeInteger);
    case 'body.search':
      return isUid(payload.bodyId);
    case 'actor.downed':
      return isUid(payload.actorId) && isDownedBodyWay(payload.way);
    case 'actor.search':
      return isUid(payload.actorId);
    case 'item.pickup':
      return (
        isUid(payload.itemUid) && (payload.mode === 'pocket' || payload.mode === 'wield') && isTriple(payload.feet)
      );
    case 'inventory.work':
      return (
        isUid(payload.itemUid) &&
        ['continue', 'apart', 'disassemble'].includes(payload.operation as string) &&
        isRecoveryChoices(payload)
      );
    case 'inventory.assign':
      return (
        Number.isSafeInteger(payload.slot) &&
        (payload.slot as number) >= 0 &&
        (payload.slot as number) < QUICKBAR_SLOTS &&
        isUid(payload.itemUid)
      );
    case 'firearm.attachment.fit':
    case 'firearm.attachment.remove':
      return isAttachmentPayload(payload);
    case 'vehicle.part':
    case 'vehicle.seat':
      return isVehiclePartPayload(payload);
    case 'vehicle.move':
      return isVehicleMovePayload(payload);
    case 'vehicle.doorway':
      return isSeatDoorwayPayload(payload);
    case 'consumable.load':
      return isUid(payload.deviceUid) && isUid(payload.consumableUid);
    case 'consumable.unload':
      return isUid(payload.deviceUid) && isTargetState(payload.target);
    case 'inventory.cancel-handling':
    case 'furniture.turn':
    case 'furniture.tip':
    case 'craft.continue':
    case 'craft.stop':
    case 'action.wait':
    case 'item.throw.cancel':
    case 'cast.cancel':
      return Object.keys(payload).length === 1;
    case 'action.wake-hour':
      return isWakeGameHour(payload.gameHour);
    case 'item.throw':
      return (
        isUid(payload.itemUid) &&
        (payload.hand === 'left' || payload.hand === 'right') &&
        Number.isFinite(payload.distance) &&
        (payload.distance as number) >= 0 &&
        (payload.distance as number) <= 10_000
      );
    case 'cast.commit':
      return isCastCommitPayload(payload);
    case 'craft.start':
    case 'craft.place':
    case 'craft.repair-entity':
    case 'craft.repair-cell':
    case 'craft.take-apart-entity':
    case 'craft.take-apart-cell':
    case 'craft.service-part':
      return isCraftCommandPayload(payload);
    default:
      return false;
  }
};

import type { ActionRefusal } from '../core/coreText.ts';

export interface ReplayCommandOwners {
  inventory: Pick<Inventory, 'itemByUid' | 'carriedByUid' | 'resolveTarget' | 'registry'>;
  queue: Pick<HandlingQueue, 'enqueue' | 'cancel'>;
  quickbar: Pick<Quickbar, 'assign'>;
  search: (entityUid: number) => string | undefined;
  inspect?: (itemUid: number) => void;
  activate?: (itemUid: number) => string | undefined;
  /** Runs the held item's action `actionId` once, as the action menu or a tap chose it. */
  handAction?: (itemUid: number, actionId: string) => string | undefined;
  placeFace?: (itemUid: number, anchor: FaceAnchor) => string | undefined;
  /** Pulls the pin of a charge where it sits on its support. */
  pullPlacedPin?: (itemUid: number) => string | undefined;
  wieldOrPocket?: (itemUid: number, feet: [number, number, number]) => string | undefined;
  charger?: (entityUid: number, operation: 'start' | 'stop') => string | undefined;
  power?: (entityUid: number, enabled: boolean) => string | undefined;
  cable?: (operation: CableOperation) => string | undefined;
  work: (itemUid: number, operation: WorkOperation, choices?: RecoveryChoices) => ActionRefusal | undefined;
  pour?: (sourceUid: number, receiverUid: number) => string | undefined;
  fitAttachment?: (firearmUid: number, slotId: string, attachmentUid: number) => string | undefined;
  removeAttachment?: (firearmUid: number, slotId: string) => string | undefined;
  /** Opens a shut vehicle part or shuts an open one, as handling. */
  operateVehiclePart: (vehicleId: number, fittingId: string) => string | undefined;
  /** Seats the player in a vehicle seat from outside, through the door by it. */
  enterSeat: (vehicleId: number, fittingId: string) => string | undefined;
  /** Works the door of a doorway of the occupied seat, or gets the seated player out through it. */
  seatDoorway: (at: SeatDoorway, act: SeatDoorwayAct) => string | undefined;
  /** Moves the seated player to another seat of the same vehicle. */
  moveSeat: (vehicleId: number, from: string, to: string) => string | undefined;
  /** Puts a consumable into a device from the device's consumable slot on its item card. */
  loadConsumable: (deviceUid: number, consumableUid: number) => string | undefined;
  /** Takes a device's consumable out of its item-card slot to the chosen place. */
  unloadConsumable: (deviceUid: number, target: TargetState) => string | undefined;
  toHands: (itemUid: number, feet: [number, number, number]) => string | undefined;
  pickup: (itemUid: number, mode: 'pocket' | 'wield', feet: [number, number, number]) => string | undefined;
  /** Works a piece; `part` names the aimed part when it decides the action, such as a window's curtain cloth. */
  interact: (entityUid: number, alternatives?: true, part?: 'curtain') => string | undefined;
  lift: (entityUid: number, floorLocked?: boolean) => string | undefined;
  useFurniture: (entityUid: number) => string | undefined;
  fire: (entityUid: number, lit: boolean) => string | undefined;
  process: (entityUid: number, fire: boolean) => string | undefined;
  slide: (entityUid: number, way: 'push') => string | undefined;
  /** Sets the carried piece down at the aimed cell. */
  place: (pos: [number, number, number]) => string | undefined;
  /** Turns the carried piece a quarter, seen from above. */
  turn: () => string | undefined;
  /** Tips the carried piece onto its next face. */
  tip: () => string | undefined;
  /** Starts cutting the terrain cell with whichever carried tool cuts it. */
  cutCell: (cell: [number, number, number]) => string | undefined;
  searchDeadBody?: (bodyId: number) => string | undefined;
  clearDownedBody: (actorId: number, way: DownedBodyWay) => string | undefined;
  searchDownedActor?: (actorId: number) => string | undefined;
  craftStart: (recipeId: string, preference?: CraftPreference, sources?: CraftSources) => ActionRefusal | undefined;
  craftPlace?: (
    recipeId: string,
    destination: WorldDestination,
    preference?: CraftPreference,
    sources?: CraftSources,
  ) => ActionRefusal | undefined;
  craftRepairEntity: (
    recipeId: string,
    entityUid: number,
    preference: CraftPreference,
    sources?: CraftSources,
  ) => ActionRefusal | undefined;
  /** Starts mending one damaged terrain cell, as work held in the dominant hand; the command revalidates the cell. */
  craftRepairCell: (
    recipeId: string,
    cell: [number, number, number],
    expected: Readonly<{ epoch: number }>,
    options: { prefer: CraftPreference; sources: CraftSources | undefined },
  ) => ActionRefusal | undefined;
  /** Starts taking a world piece apart where it stands, as work hosted on the piece. */
  craftTakeApartEntity: (entityUid: number) => ActionRefusal | undefined;
  /** Starts clearing the rubble cell aimed at, as work held in the dominant hand; the command revalidates the cell. */
  craftTakeApartCell: (cell: [number, number, number], expected: CellWorkReview) => ActionRefusal | undefined;
  /** Starts removing or fitting one housing slot's part, as work hosted on the piece; the command revalidates. */
  craftServicePart: (request: PartServiceRequest) => ActionRefusal | undefined;
  craftContinue: () => ActionRefusal | undefined;
  craftStop: () => string | undefined;
  wait: () => string | undefined;
  /** The hour of day a sleep wakes at with an alarm carried; undefined sleeps until rested. */
  setWakeGameHour: (gameHour: number | undefined) => void;
  cancelItemThrow: () => void;
  throwItem: (itemUid: number, hand: 'left' | 'right', distance: number) => void;
  cancelCast: () => void;
  /**
   * The same commit a live release runs at the player tick, so a replayed cast pays once as the live one did;
   * returns what the caster says when it is refused.
   */
  commitCast: (attempt: CastAttempt) => string | undefined;
}

const applyInventoryItemAction = (
  payload: Extract<ReplayActionPayload, { kind: 'inventory.activate' | 'inventory.wield-or-pocket' }>,
  owners: ReplayCommandOwners,
): string | undefined => {
  if (payload.kind === 'inventory.activate') {
    return owners.activate ? owners.activate(payload.itemUid) : 'Item activation is unavailable';
  }
  return owners.wieldOrPocket ? owners.wieldOrPocket(payload.itemUid, payload.feet) : 'Item handling is unavailable';
};

const applyPlacementCommand = (
  payload: Extract<ReplayActionPayload, { kind: 'craft.place' }>,
  owners: ReplayCommandOwners,
): ActionRefusal | undefined =>
  owners.craftPlace
    ? owners.craftPlace(payload.recipeId, payload.destination, payload.preference, payload.sources)
    : 'Missing world placement command';

const servicePartRequest = (
  payload: Extract<ReplayActionPayload, { kind: 'craft.service-part' }>,
): PartServiceRequest =>
  payload.operation === 'fit'
    ? { target: payload.target, operation: 'fit', itemUid: payload.itemUid }
    : { target: payload.target, operation: 'remove' };

export const applyReplayActionPayload = (
  payload: ReplayActionPayload,
  owners: ReplayCommandOwners,
): ActionRefusal | undefined => {
  switch (payload.kind) {
    case 'liquid.pour':
      return owners.pour?.(payload.sourceUid, payload.receiverUid);
    case 'inventory.move': {
      const item = owners.inventory.itemByUid(payload.itemUid);
      const target = owners.inventory.resolveTarget(payload.target);
      if (!(item && target)) {
        return actionText(owners.inventory.registry).common.gone;
      }
      const result = owners.queue.enqueue(item, target, payload.count);
      return result.ok ? undefined : result.reason;
    }
    case 'inventory.to-hands':
      return owners.toHands(payload.itemUid, payload.feet);
    case 'inventory.activate':
    case 'inventory.wield-or-pocket':
      return applyInventoryItemAction(payload, owners);
    case 'hand.action':
      return owners.handAction?.(payload.itemUid, payload.actionId);
    case 'item.place':
      return owners.placeFace?.(payload.itemUid, payload.anchor);
    case 'item.pin':
      return owners.pullPlacedPin?.(payload.itemUid);
    case 'inventory.inspect':
      owners.inspect?.(payload.itemUid);
      return undefined;
    case 'item.pickup':
      return owners.pickup(payload.itemUid, payload.mode, payload.feet);
    case 'furniture.interact':
      return owners.interact(payload.entityUid, payload.alternatives, payload.part);
    case 'furniture.lift':
      return owners.lift(payload.entityUid, payload.floorLocked);
    case 'furniture.use':
      return owners.useFurniture(payload.entityUid);
    case 'furniture.fire':
      return owners.fire(payload.entityUid, payload.lit);
    case 'furniture.process':
      return owners.process(payload.entityUid, payload.fire);
    case 'furniture.slide':
      return owners.slide(payload.entityUid, payload.way);
    case 'furniture.place':
      return owners.place(payload.pos);
    case 'furniture.turn':
      return owners.turn();
    case 'furniture.tip':
      return owners.tip();
    case 'cell.cut':
      return owners.cutCell(payload.cell);
    case 'body.search':
      return owners.searchDeadBody?.(payload.bodyId);
    case 'actor.downed':
      return owners.clearDownedBody(payload.actorId, payload.way);
    case 'actor.search':
      return owners.searchDownedActor?.(payload.actorId);
    case 'power.set':
      return owners.power?.(payload.entityUid, payload.enabled);
    case 'charger.start':
    case 'charger.stop':
      return owners.charger?.(payload.entityUid, payload.kind === 'charger.start' ? 'start' : 'stop');
    case 'cable.unplug':
      return owners.cable?.({
        operation: 'unplug',
        entityUid: payload.entityUid,
        itemUid: payload.itemUid,
        socket: payload.socket,
      });
    case 'inventory.search':
      return owners.search(payload.entityUid);
    case 'inventory.work':
      return owners.work(payload.itemUid, payload.operation, payload);
    case 'inventory.assign': {
      const item = owners.inventory.carriedByUid(payload.itemUid);
      if (!item) {
        return actionText(owners.inventory.registry).common.notCarried;
      }
      owners.quickbar.assign(payload.slot, item);
      return undefined;
    }
    case 'firearm.attachment.fit':
      return owners.fitAttachment
        ? owners.fitAttachment(payload.firearmUid, payload.slotId, payload.attachmentUid)
        : 'Attachment handling is unavailable';
    case 'firearm.attachment.remove':
      return owners.removeAttachment
        ? owners.removeAttachment(payload.firearmUid, payload.slotId)
        : 'Attachment handling is unavailable';
    case 'vehicle.part':
      return owners.operateVehiclePart(payload.vehicleId, payload.fittingId);
    case 'vehicle.seat':
      return owners.enterSeat(payload.vehicleId, payload.fittingId);
    case 'vehicle.doorway': {
      const { vehicleId, seat, owner, opening } = payload;
      return owners.seatDoorway({ vehicleId, seat, owner, opening }, payload.act);
    }
    case 'vehicle.move':
      return owners.moveSeat(payload.vehicleId, payload.from, payload.to);
    case 'consumable.load':
      return owners.loadConsumable(payload.deviceUid, payload.consumableUid);
    case 'consumable.unload':
      return owners.unloadConsumable(payload.deviceUid, payload.target);
    case 'inventory.cancel-handling':
      owners.queue.cancel();
      return undefined;
    case 'craft.start':
      return owners.craftStart(payload.recipeId, payload.preference, payload.sources);
    case 'craft.place':
      return applyPlacementCommand(payload, owners);
    case 'craft.repair-entity':
      return owners.craftRepairEntity(payload.recipeId, payload.entityUid, payload.preference, payload.sources);
    case 'craft.repair-cell':
      return owners.craftRepairCell(payload.recipeId, payload.cell, payload.expected, {
        prefer: payload.preference,
        sources: payload.sources,
      });
    case 'craft.take-apart-entity':
      return owners.craftTakeApartEntity(payload.entityUid);
    case 'craft.take-apart-cell':
      return owners.craftTakeApartCell(payload.cell, payload.expected);
    case 'craft.service-part':
      return owners.craftServicePart(servicePartRequest(payload));
    case 'craft.continue':
      return owners.craftContinue();
    case 'craft.stop':
      return owners.craftStop();
    case 'action.wait':
      return owners.wait();
    case 'action.wake-hour':
      owners.setWakeGameHour(payload.gameHour ?? undefined);
      return undefined;
    case 'item.throw.cancel':
      owners.cancelItemThrow();
      return undefined;
    case 'item.throw':
      owners.throwItem(payload.itemUid, payload.hand, payload.distance);
      return undefined;
    case 'cast.cancel':
      owners.cancelCast();
      return undefined;
    case 'cast.commit':
      return owners.commitCast(castAttemptOf(payload));
    default: {
      const exhaustive: never = payload;
      return exhaustive;
    }
  }
};
