// Core's refusals, notices and action labels are content, read by key, so rewording one can't change behaviour.
// See `packages/mods/skelly.ui/ui-core-text.libsonnet` and `PILLARS.md`, "Content forward compatibility".

import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { fillText as fill } from './textTemplate.ts';

/** Each core message key, with the named slots its template fills. */
export const CORE_MESSAGE_SLOTS = {
  tooFar: [],
  gone: [],
  noRoomOnMe: [],
  pocketsFull: [],
  handsFull: [],
  handsBusy: [],
  cantStow: ['item'],
  cantFreeHands: [],
  notSearched: [],
  trapSet: [],
  trapShut: [],
  nothingToFit: [],
  outOfFuel: [],
  noFuel: [],
  consumableSpent: ['item'],
  noConsumable: ['item'],
  headlampOnHead: [],
  notInHands: ['item'],
  cantUse: ['item'],
  noActivation: ['item'],
  cannotAttach: ['item'],
  notWearable: [],
  attachOne: [],
  notDoor: [],
  notWindow: [],
  windowLatched: [],
  windowUnlatched: [],
  windowLatchInside: [],
  windowOpen: [],
  windowOccupied: [],
  alreadyOpen: [],
  alreadyClosed: [],
  boardedUp: [],
  barDoorOpen: [],
  alreadyBarred: [],
  liftBarFirst: [],
  barredOtherSide: [],
  notBarred: [],
  cantBar: [],
  cantBoard: [],
  alreadyBoarded: [],
  noCurtain: [],
  noHeldDoorBar: [],
  locked: [],
  broken: [],
  noLock: [],
  doorOpen: [],
  noKey: [],
  wrongKey: [],
  alreadyLocked: [],
  alreadyUnlocked: [],
  noPadlock: [],
  cantForce: [],
  nothingToForce: [],
  nothingToCut: [],
  consumableLow: ['item'],
  noLanding: [],
  tooHeavyToSwim: [],
  trunkHoldsCanopy: [],
  noGroundRoom: [],
  notLight: [],
  cantDouse: [],
  cantRelight: [],
  burnedOut: [],
  wrongBattery: [],
  batteryFull: [],
  chargerEmpty: [],
  wrongConsumable: ['item'],
  inWork: [],
  fitted: [],
  fittedToVehicle: [],
  cablePluggedIn: [],
  cablePaidOut: [],
  cableStartsHere: [],
  noFreeSocket: [],
  notPowered: [],
  cableTooShort: [],
  shutAway: [],
  partDoesNotFit: [],
  noFittingPart: [],
  partNeedsSupport: [],
  partSupportsOthers: [],
  leftHand: [],
  partCount: ['count', 'total'],
  stillLit: [],
  liquidTransferRefused: [],
  liquidReceiverFull: [],
  liquidSourceEmpty: [],
  liquidWrongKind: ['liquid'],
  needsSling: [],
  cantWear: [],
  alreadyWearing: [],
  wearingOther: ['item'],
  insideItself: [],
  workHand: [],
  alreadyInHand: [],
  rightHandHolding: ['item'],
  leftHandHolding: ['item'],
  otherNeedsBothHands: ['item'],
  needsBothHands: [],
  softBagNested: [],
  loadedInHardCase: [],
  tooBig: [],
  noRoomThere: [],
  containerAcceptsOnly: ['items'],
  containerFull: [],
  slotTaken: [],
  slotNotFor: [],
  holderHoldsOther: ['item'],
  holderNoRefill: [],
  noRoom: [],
  hurt: [],
  busy: [],
  busyCrafting: [],
  busyReading: [],
  busyForcing: [],
  busyCutting: [],
  busyTreating: [],
  notTired: [],
  rested: [],
  cantFallAsleep: ['reason'],
  wokenBy: ['reason'],
  otherCraft: [],
  alreadyWorking: [],
  materialsChanged: [],
  noRepairTarget: [],
  outOfReach: [],
  placementNearEnd: [],
  placementFarEnd: [],
  placementMiddle: [],
  placementBothEnds: [],
  placementWhole: [],
  placementReachDetail: ['distance', 'reach'],
  beamSpanDetail: ['length', 'span'],
  placementTaken: [],
  placementReserved: [],
  placementPlayerInWay: [],
  placementOtherInWay: [],
  openingPlayerInWay: [],
  openingOtherInWay: [],
  cantTakeApart: [],
  alreadyQueued: [],
  alreadyThere: [],
  repairTargetGone: [],
  rubbleGone: [],
  rubbleBlocked: [],
  yieldChanged: [],
  craftInputsChanged: [],
  workNeedsBothHands: [],
  recipeUnknown: [],
  placementTargetRequired: [],
  placementUnsupported: [],
  placementPartUnsupported: ['part'],
  beamUnsupported: ['part'],
  placementBothEndsUnsupported: [],
  placementSupportIncomplete: [],
  beamTooLong: [],
  skillTooLow: [],
  toolNotInReach: ['quality'],
  workstationNotInReach: [],
  machineOff: ['piece'],
  machineNotWired: ['piece'],
  machineNoPower: ['piece'],
  machineOverloaded: ['piece'],
  componentsShort: ['count', 'item', 'found'],
  craftLiquidShort: ['liquid'],
  craftSourcesShort: [],
  craftLiquidUnavailable: ['vessel', 'liquid'],
  craftLiquidSourceMissing: ['liquid'],
  recoverySpill: ['liquid', 'volume'],
  recoveryReceiverUnavailable: ['liquid'],
  componentsCompete: [],
  preferredCompete: [],
  bookGone: [],
  bookNotHeld: [],
  tooDarkToRead: [],
  rightHandOnLadder: [],
  leftHandOnLadder: [],
  causeInjuries: [],
  causeBloodLoss: [],
  causeThirst: [],
  causeHunger: [],
  causeThirstAndHunger: [],
} as const satisfies Record<string, readonly string[]>;

/** Each core action label key, with the named slots its template fills. */
export const CORE_LABEL_SLOTS = {
  open: [],
  close: [],
  latch: [],
  unlatch: [],
  openCurtain: [],
  closeCurtain: [],
  lock: [],
  unlock: [],
  eatFrom: ['item'],
  takeOne: ['item'],
  eat: ['item'],
  drink: ['item'],
  quickMove: [],
  use: [],
  consumableIn: ['consumable', 'item'],
  consumableOut: ['item'],
  pour: [],
  reservoir: ['volume', 'capacity'],
  reservoirHolding: ['liquid', 'volume', 'capacity'],
  lightOnStatus: [],
  lightOffStatus: [],
  pourInto: ['item'],
  switchOn: [],
  switchOff: [],
  disarm: [],
  setTrap: [],
  read: [],
  rightHand: [],
  leftHand: [],
  sling: [],
  wear: [],
  dropHere: [],
  continueWork: ['item'],
  takeApart: [],
  fittingPart: ['item'],
  removingPart: ['item'],
  servicingSlot: ['work', 'slot'],
  pocket: ['container', 'pocket'],
  holderOf: ['container', 'contents'],
  toRightHand: [],
  toLeftHand: [],
  toWorn: [],
  toFloor: [],
  moveJob: ['item', 'target'],
  moveJobCount: ['item', 'count', 'target'],
} as const satisfies Record<string, readonly string[]>;

export type CoreMessageKey = keyof typeof CORE_MESSAGE_SLOTS;
export type CoreLabelKey = keyof typeof CORE_LABEL_SLOTS;

type SlotValues<S extends readonly string[]> = S extends readonly [] ? [] : [Readonly<Record<S[number], string>>];

const coreUi = (registry: Pick<Registry, 'ui'>) => claimed(registry.ui, 'interface')!;

export const coreMessage = <K extends CoreMessageKey>(
  registry: Pick<Registry, 'ui'>,
  key: K,
  ...values: SlotValues<(typeof CORE_MESSAGE_SLOTS)[K]>
): string => fill(coreUi(registry).coreMessages[key], values[0]);

export interface Refusal {
  ok: false;
  key: string;
  reason: string;
  slots: Readonly<Record<string, string>>;
  /** Empty when the refusal applies to the whole action rather than particular cells. */
  cells: readonly Vec3[];
  detail?: string;
}

/** Other action owners still return text; structured world refusals stay intact until their display boundary. */
export type ActionRefusal = string | Refusal;

export const refusalText = (refusal: ActionRefusal): string => (typeof refusal === 'string' ? refusal : refusal.reason);

export class RefusalError extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super(refusal.reason);
    this.refusal = refusal;
  }
}

/** A refusal worded by core text that carries its key, so a rule reacting to it compares the key, never wording. */
export const coreRefusal = <K extends CoreMessageKey>(
  registry: Pick<Registry, 'ui'>,
  key: K,
  ...values: SlotValues<(typeof CORE_MESSAGE_SLOTS)[K]>
): Refusal & { key: K } => ({
  ok: false,
  reason: coreMessage(registry, key, ...values),
  key,
  slots: values[0] ?? {},
  cells: [],
});

export const coreLabel = <K extends CoreLabelKey>(
  registry: Pick<Registry, 'ui'>,
  key: K,
  ...values: SlotValues<(typeof CORE_LABEL_SLOTS)[K]>
): string => fill(coreUi(registry).coreActionLabels[key], values[0]);
