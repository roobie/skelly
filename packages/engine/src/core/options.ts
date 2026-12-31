// Item action availability. Views display these plans; commands revalidate at completion.
// The to-hands and quickbar commands also enqueue their handling jobs here, so a refusal reaches the caller as text.

import type { BlockEntity, DoorOperation } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import { dominantSide, offSide } from './character.ts';
import { CONSUMABLE_SLOT } from './consumable.ts';
import { deviceInHands, fitsDevice } from './consumableSlot.ts';
import type { ItemDef, Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type CoreMessageKey, coreLabel, coreMessage } from './coreText.ts';
import { HandlingQueue, type MoveJob } from './handling.ts';
import { usedItem } from './holders.ts';
import { dropSpots, type HandSide, type Inventory, type Plan, type Target } from './inventory.ts';
import { defOf, type Item, restoreItem, snapshotItem, takesBothHands } from './items.ts';
import { chargeOf, darkLightReason } from './lights.ts';
import type { LiquidTransferRefusal } from './liquids.ts';
import type { ReachSnapshot } from './reach.ts';
import type { Readable } from './readable.ts';
import { wornSlotOf } from './wornState.ts';

/** Keys stay ordinary Inventory-owned items; only held definitions authorize a door lock. */
export const heldKeyLocks = (inventory: Inventory): string[] =>
  Object.values(inventory.hands).flatMap((item) => {
    const lock = item && defOf(inventory.registry, item.type).key?.lock;
    return lock === undefined ? [] : [lock];
  });

/** A door bar the player holds; a bar is two-handed, so the other hand is empty. */
export const heldDoorBar = (inventory: Inventory): Item | undefined =>
  [inventory.hands.right, inventory.hands.left].find(
    (held) => held !== undefined && defOf(inventory.registry, held.type).doorBar !== undefined,
  );

/** Setting a bar takes it from both hands; lifting one needs both hands free. */
const barHandsRefusal = (inventory: Inventory, operation: DoorOperation): string | undefined => {
  if (operation === 'unbar') {
    return inventory.liftRefusal();
  }
  return operation !== 'bar' || heldDoorBar(inventory) ? undefined : coreMessage(inventory.registry, 'noHeldDoorBar');
};

const doorSimSeconds = (inventory: Inventory, entity: BlockEntity, operation: DoorOperation): number => {
  switch (operation) {
    case 'bar':
      return defOf(inventory.registry, heldDoorBar(inventory)!.type).doorBar!.setSimSeconds;
    case 'unbar':
      return defOf(inventory.registry, entity.bar!.item).doorBar!.liftSimSeconds;
    default:
      return inventory.entities.defOf(entity).door!.handlingSimSeconds;
  }
};

export const doorPlan = (
  inventory: Inventory,
  entity: BlockEntity,
  operation: DoorOperation,
  keyLocks = heldKeyLocks(inventory),
): Plan => {
  const refusal = inventory.entities.doorRefusal(entity, operation, keyLocks, inventory.actorPosition());
  const handled = operation !== 'open' && operation !== 'close';
  const reason =
    refusal ??
    (handled && !inventory.canReachEntity(entity) ? coreMessage(inventory.registry, 'tooFar') : undefined) ??
    barHandsRefusal(inventory, operation);
  return reason
    ? { ok: false, reason }
    : { ok: true, durationSimSeconds: doorSimSeconds(inventory, entity, operation) };
};

export const doorOptions = (
  inventory: Inventory,
  entity: BlockEntity,
): { operation: DoorOperation; label: string; plan: Plan }[] => {
  const operation = entity.open ? 'close' : 'open';
  const lock: DoorOperation = entity.lock?.locked ? 'unlock' : 'lock';
  return [
    { operation, label: coreLabel(inventory.registry, operation), plan: doorPlan(inventory, entity, operation) },
    ...(entity.lock
      ? [
          {
            operation: lock,
            label: coreLabel(inventory.registry, lock),
            plan: doorPlan(inventory, entity, lock),
          },
        ]
      : []),
  ];
};

/**
 * How one of `held`, or of what a holder holds, is consumed: eaten, drunk or, for a painkiller, taken.
 * Undefined for anything else.
 */
export const consumption = (held: Item, registry: Registry): { label: string; simSeconds: number } | undefined => {
  const def = defOf(registry, usedItem(registry, held).type);
  const item = def.name.toLowerCase();
  if (def.serving) {
    const food = defOf(registry, def.serving.food).food!;
    return { label: coreLabel(registry, 'eatFrom', { item }), simSeconds: food.consumeSimSeconds };
  }
  if (def.analgesic) {
    return { label: coreLabel(registry, 'takeOne', { item }), simSeconds: def.analgesic.takeSimSeconds };
  }
  if (!def.food) {
    return undefined;
  }
  const verb = def.category === 'drink' ? 'drink' : 'eat';
  return { label: coreLabel(registry, verb, { item }), simSeconds: def.food.consumeSimSeconds };
};

export interface MoveOption {
  kind: 'move';
  label: string;
  target: Target;
  plan: Plan;
}

export interface UseOption {
  kind: 'use';
  label: string;
  plan: Plan;
  operation?: 'consume' | 'switch' | 'consumable' | 'read' | 'trap' | 'pour';
  receiver?: Item;
  /** How a consumable load was admitted; completion rechecks the same route. */
  route?: ConsumableRoute;
  light?: Item;
  device?: Item;
  consumable?: Item;
  readable?: Readable;
}

export type Option = MoveOption | UseOption;
const SIDES: readonly HandSide[] = ['right', 'left'];
const otherHand = (side: HandSide): HandSide => (side === 'right' ? 'left' : 'right');
const OBVIOUS: readonly CoreMessageKey[] = ['insideItself', 'alreadyInHand', 'alreadyWearing'];

/** Every pocket of what the player holds and wears, retaining ordinary move ordering. */
export const playerPockets = (
  inv: Pick<Inventory, 'carried' | 'registry' | 'name'>,
): { owner: Item; pocket: number; label: string }[] =>
  inv.carried().flatMap((owner) =>
    (defOf(inv.registry, owner.type).container?.pockets ?? []).map((spec, pocket) => ({
      owner,
      pocket,
      label: spec.name
        ? coreLabel(inv.registry, 'pocket', { container: inv.name(owner), pocket: spec.name })
        : inv.name(owner),
    })),
  );

type DropInventory = Pick<Inventory, 'locate' | 'planAdd' | 'plan' | 'landing' | 'registry'>;

/** The first spot with room on the ground below it, else the first with ground; undefined with no ground at all. */
const landedDrop = (
  inv: DropInventory,
  item: Item,
  feet: Vec3,
  fresh: boolean,
): { target: Target; plan: Plan } | undefined => {
  let first: { target: Target; plan: Plan } | undefined;
  for (const spot of dropSpots(feet)) {
    const pos = inv.landing(spot);
    if (!pos) {
      continue;
    }
    const target: Target = { kind: 'pile', pos };
    const plan = fresh ? inv.planAdd(item, target) : inv.plan(item, target);
    first ??= { target, plan };
    if (plan.ok) {
      return { target, plan };
    }
  }
  return first;
};

/** Ordinary drop finds room for either a carried move or a fresh emission, on the ground below each spot. */
export const dropTarget = (inv: DropInventory, item: Item, feet: Vec3): { target: Target; plan: Plan } =>
  landedDrop(inv, item, feet, inv.locate(item) === undefined) ?? {
    target: { kind: 'pile', pos: feet },
    plan: { ok: false, reason: coreMessage(inv.registry, 'noLanding') },
  };

/** Where a new item, or a part leaving its slot, is put down; undefined when nothing nearby has ground below. */
export const freshDropTarget = (inv: DropInventory, item: Item, feet: Vec3): Target | undefined =>
  landedDrop(inv, item, feet, true)?.target;

/** A sling-fitted long gun goes on a free shoulder before any pocket or the ground: the sling is for carrying it. */
const slingTarget = (inv: Inventory, item: Item): Target | undefined => {
  const target: Target = { kind: 'worn' };
  const slot = claimed(inv.registry.wearSlots, 'slungLongGun')?.id;
  return slot !== undefined && wornSlotOf(inv.registry, item) === slot && inv.plan(item, target).ok
    ? target
    : undefined;
};

/** Where an item leaving a held one goes: the first player pocket with room, else the ground at the feet. */
export const stowTarget = (inv: Inventory, item: Item, feet: Vec3): Target | undefined => {
  const inPocket = playerPockets(inv)
    .map(({ owner, pocket }): Target => ({ kind: 'pocket', owner, pocket }))
    .find((target) => inv.planAdd(item, target).ok);
  const ground = inPocket ? undefined : dropTarget(inv, item, feet);
  return inPocket ?? (ground?.plan.ok ? ground.target : undefined);
};

/** Ordinary E key still picks the quickest pocket, not quick-move's backpack priority. */
export const quickestPockets = (
  inv: Pick<Inventory, 'carried' | 'registry' | 'name' | 'plan'>,
  item: Item,
): MoveOption[] =>
  playerPockets(inv)
    .map(({ owner, pocket, label }): MoveOption => {
      const target: Target = { kind: 'pocket', owner, pocket };
      return { kind: 'move', label, target, plan: inv.plan(item, target) };
    })
    .filter((o) => o.plan.ok)
    .sort((a, b) => (a.plan.ok && b.plan.ok ? a.plan.durationSimSeconds - b.plan.durationSimSeconds : 0));

export const bestPocket = (
  inv: Pick<Inventory, 'carried' | 'registry' | 'name' | 'plan'>,
  item: Item,
): MoveOption | undefined => quickestPockets(inv, item)[0];

/** Queues an ordinary pickup of a loose or placed item into the quickest player pocket that can carry it. */
export const pocketGroundItem = (inv: Inventory, queue: HandlingQueue, item: Item): string | undefined => {
  const from = inv.locate(item)?.kind;
  if (from !== 'pile' && from !== 'face') {
    return coreMessage(inv.registry, 'gone');
  }
  inv.settleStanding();
  const carrySlot = claimed(inv.registry.wearSlots, 'preferredCarry')?.id;
  const target: Target | undefined =
    carrySlot !== undefined &&
    defOf(inv.registry, item.type).wearable?.slot === carrySlot &&
    inv.worn[carrySlot] === undefined
      ? { kind: 'worn' }
      : (slingTarget(inv, item) ?? bestPocket(inv, item)?.target);
  if (!target) {
    return coreMessage(inv.registry, 'noRoomOnMe');
  }
  const move = queue.enqueue(item, target);
  return move.ok ? undefined : move.reason;
};

/** Quick move uses worn inventory only: back, other containers, then clothing pockets. */
export const inventoryPocket = (inv: Inventory, item: Item): Target | undefined => {
  const priority = (owner: Item): number => {
    const def = defOf(inv.registry, owner.type);
    const carrySlot = claimed(inv.registry.wearSlots, 'preferredCarry')?.id;
    if (carrySlot !== undefined && def.wearable?.slot === carrySlot) {
      return 0;
    }
    return def.category === 'bag' ? 1 : 2;
  };
  const targets = Object.values(inv.worn)
    .filter((i): i is Item => i !== undefined)
    .sort((a, b) => priority(a) - priority(b))
    .flatMap((owner) =>
      (defOf(inv.registry, owner.type).container?.pockets ?? []).map((_, pocket) => ({
        target: { kind: 'pocket', owner, pocket } satisfies Target,
        plan: inv.plan(item, { kind: 'pocket', owner, pocket }),
      })),
    );
  return targets.find(({ plan }) => plan.ok && plan.merge)?.target ?? targets.find(({ plan }) => plan.ok)?.target;
};

/** Dominant-hand items stow; other carried items drop as an ordinary drop does. */
export const quickMove = (item: Item, view: ReachSnapshot): MoveOption => {
  const inv = view.player.inventory;
  const label = coreLabel(inv.registry, 'quickMove');
  const at = inv.locate(item);
  if (!(at && ((at.kind === 'hand' && at.side === dominantSide(inv.character)) || inv.placeOf(at) !== undefined))) {
    return { kind: 'move', label, ...dropTarget(inv, item, view.feet) };
  }
  const wear: Target = { kind: 'worn' };
  const target =
    slingTarget(inv, item) ??
    (at.kind === 'pile' && item.pockets && inv.plan(item, wear).ok ? wear : inventoryPocket(inv, item));
  return target
    ? { kind: 'move', label, target, plan: inv.plan(item, target) }
    : {
        kind: 'move',
        label,
        target: { kind: 'pile', pos: view.feet },
        plan: { ok: false, reason: coreMessage(inv.registry, 'noRoomOnMe') },
      };
};

const refuseUse = (inv: Inventory, reason: string): UseOption => ({
  kind: 'use',
  label: coreLabel(inv.registry, 'use'),
  plan: { ok: false, reason },
});

/** How fast a pour between two vessels goes: the source's rate, or the receiver's when the source is a fitted tank. */
export const pourTuning = ({ registry }: Pick<Inventory, 'registry'>, source: Item, receiver: Item) =>
  (defOf(registry, source.type).vessel!.pour ?? defOf(registry, receiver.type).vessel!.pour)!;

/** Why the end of a pour that is not the vessel in hand can't be poured into or out of where it is. */
const pourEndRefusal = (view: ReachSnapshot, item: Item): string | undefined => {
  const inv = view.player.inventory;
  const at = inv.locate(item);
  if (at?.kind === 'vehicle') {
    return inv.canReachFiller(at.vehicleId, at.fittingId) ? undefined : inv.unreachedReason(at);
  }
  return view.entries.some((entry) => entry.item === item) &&
    (at?.kind === 'hand' || at?.kind === 'pile' || at?.kind === 'furniture')
    ? undefined
    : coreMessage(inv.registry, 'liquidTransferRefused');
};

/** What the player is told when a transfer out of `source` can't be planned. */
export const liquidPlanRefusal = (
  inv: Inventory,
  reason: LiquidTransferRefusal,
  source: Item,
  lit: boolean,
): string => {
  if (reason === 'unserviceable' && lit) {
    return coreMessage(inv.registry, 'stillLit');
  }
  if (reason === 'empty-source') {
    return coreMessage(inv.registry, 'liquidSourceEmpty');
  }
  if (reason === 'incompatible-liquid' && source.liquidContents?.kind === 'filled') {
    const { name } = inv.registry.liquids.get(source.liquidContents.liquid)!;
    return coreMessage(inv.registry, 'liquidWrongKind', { liquid: name.toLowerCase() });
  }
  return coreMessage(inv.registry, reason === 'full-receiver' ? 'liquidReceiverFull' : 'liquidTransferRefused');
};

export const pourRefusal = (view: ReachSnapshot, sourceUid: number, receiverUid: number): string | undefined => {
  const inv = view.player.inventory;
  const source = inv.itemByUid(sourceUid);
  const receiver = inv.itemByUid(receiverUid);
  // A fitted tank stays where it is, so drawing from one is worked by the vessel that receives. It is filled only at
  // its cap (`src/game/pourJobs.ts`), so between two vessels it never receives.
  const fromFitted = source && inv.locate(source)?.kind === 'vehicle';
  const held = fromFitted ? receiver : source;
  const intoFitted = receiver && inv.locate(receiver)?.kind === 'vehicle';
  if (intoFitted || !(source && receiver && held && defOf(inv.registry, held.type).vessel?.pour)) {
    return coreMessage(inv.registry, 'liquidTransferRefused');
  }
  if (inv.locate(held)?.kind !== 'hand') {
    return coreMessage(inv.registry, 'notInHands', { item: inv.name(held).toLowerCase() });
  }
  const far = pourEndRefusal(view, fromFitted ? source : receiver);
  if (far) {
    return far;
  }
  const plan = inv.planLiquidTransfer(sourceUid, receiverUid);
  return plan.ok ? undefined : liquidPlanRefusal(inv, plan.reason, source, Boolean(source.on || receiver.on));
};

export const otherHandPour = (item: Item, view: ReachSnapshot): UseOption => {
  const inv = view.player.inventory;
  const at = inv.locate(item);
  const other = at?.kind === 'hand' ? inv.hands[otherHand(at.side)] : undefined;
  const receiver = other && defOf(inv.registry, other.type).vessel ? other : undefined;
  const refusal: string = receiver
    ? (pourRefusal(view, item.uid, receiver.uid) ?? '')
    : (coreMessage(inv.registry, 'liquidTransferRefused') ?? '');
  return {
    kind: 'use',
    label: coreLabel(inv.registry, 'pour'),
    operation: 'pour',
    ...(receiver ? { receiver } : {}),
    // Admission needs a resolved receiver outright, not merely a falsy refusal text: a pour without
    // endpoints has no encodable replay payload, so it must read as refused however the text fills.
    plan: receiver && !refusal ? swapPlan(0) : { ok: false, reason: refusal },
  };
};

type ConsumableRoute = 'hands' | 'slot';

const loadOption = (inv: Inventory, device: Item, consumable: Item, route: ConsumableRoute): UseOption => ({
  kind: 'use',
  label: coreLabel(inv.registry, 'consumableIn', {
    consumable: inv.name(consumable).toLowerCase(),
    item: inv.name(device).toLowerCase(),
  }),
  operation: 'consumable',
  route,
  device,
  consumable,
  plan: swapPlan(defOf(inv.registry, device.type).consumableSlot!.swapSimSeconds),
});

/** The item at the top of `item`'s slot chain, as a light fitted to a gun answers to the gun. */
const slotRoot = (inv: Inventory, item: Item): Item => {
  const at = inv.locate(item);
  return at?.kind === 'slot' ? slotRoot(inv, at.owner) : item;
};

/** Why a located item is not in the snapshot's reach, or undefined when it is. */
const unreachedRefusal = (view: ReachSnapshot, item: Item): string | undefined => {
  const at = view.player.inventory.locate(item);
  return !at || view.entries.some((entry) => entry.item === item)
    ? undefined
    : view.player.inventory.unreachedReason(at);
};

/**
 * Whether `consumable` can go into `device` from the device's consumable slot on its item card: both within reach,
 * a fitted device through the item it is fitted to. Returns why not, or undefined.
 */
export const consumableSlotRefusal = (view: ReachSnapshot, device: Item, consumable: Item): string | undefined => {
  const inv = view.player.inventory;
  if (!(inv.locate(device) && inv.locate(consumable))) {
    return coreMessage(inv.registry, 'gone');
  }
  const unreached =
    unreachedRefusal(view, slotRoot(inv, device)) ?? unreachedRefusal(view, consumable) ?? inv.takesNothing(device);
  if (unreached) {
    return unreached;
  }
  if (inv.locate(device)?.kind === 'worn') {
    return coreMessage(inv.registry, 'headlampOnHead');
  }
  return fitsDevice(inv.registry, device, consumable)
    ? undefined
    : coreMessage(inv.registry, 'wrongConsumable', { item: inv.name(consumable).toLowerCase() });
};

/**
 * Whether the consumable fitted to `device` can be taken out from the device's consumable slot on its item card:
 * the device within reach, a fitted device through the item it is fitted to. Returns why not, or undefined.
 */
export const consumableSlotUnloadRefusal = (view: ReachSnapshot, device: Item): string | undefined => {
  const inv = view.player.inventory;
  if (!inv.locate(device)) {
    return coreMessage(inv.registry, 'gone');
  }
  const unreached = unreachedRefusal(view, slotRoot(inv, device));
  if (unreached) {
    return unreached;
  }
  if (inv.locate(device)?.kind === 'worn') {
    return coreMessage(inv.registry, 'headlampOnHead');
  }
  return device.slots?.[CONSUMABLE_SLOT] ? undefined : coreMessage(inv.registry, 'gone');
};

/** Loading from the item card's consumable slot (`packages/deadvox/DESIGN.md`, "Light"). */
export const consumableSlotOption = (view: ReachSnapshot, device: Item, consumable: Item): UseOption => {
  const inv = view.player.inventory;
  const refusal = consumableSlotRefusal(view, device, consumable);
  return refusal ? refuseUse(inv, refusal) : loadOption(inv, device, consumable, 'slot');
};

/**
 * Whether a consumable in one hand can go into a device held, or fitted to a gun held, in the other.
 * Returns why not, or undefined.
 */
export const consumableHandRefusal = (inv: Inventory, device: Item, consumable: Item): string | undefined => {
  if (!(inv.locate(device) && inv.locate(consumable))) {
    return coreMessage(inv.registry, 'gone');
  }
  if (inv.locate(consumable)?.kind !== 'hand') {
    return coreMessage(inv.registry, 'notInHands', { item: inv.name(consumable).toLowerCase() });
  }
  return deviceInHands(inv, device) && fitsDevice(inv.registry, device, consumable)
    ? undefined
    : coreMessage(inv.registry, 'nothingToFit');
};

/** A consumable used from one hand goes into the device held, or fitted to the gun held, in the other. */
const consumableOption = (consumable: Item, inv: Inventory): UseOption => {
  if (inv.locate(consumable)?.kind !== 'hand') {
    return refuseUse(inv, coreMessage(inv.registry, 'notInHands', { item: inv.name(consumable).toLowerCase() }));
  }
  const device = [...inv.carriedTree()]
    .map(({ item }) => item)
    .find((item) => consumableHandRefusal(inv, item, consumable) === undefined);
  return device
    ? loadOption(inv, device, consumable, 'hands')
    : refuseUse(inv, coreMessage(inv.registry, 'nothingToFit'));
};

const swapPlan = (simSeconds: number): UseOption['plan'] => ({ ok: true, durationSimSeconds: simSeconds });

const lightOption = (item: Item, view: ReachSnapshot): UseOption => {
  const inv = view.player.inventory;
  if (!item.on && chargeOf(inv.registry, item) === 0) {
    return refuseUse(inv, darkLightReason(inv.registry, item));
  }
  return {
    kind: 'use',
    label: coreLabel(inv.registry, item.on ? 'switchOff' : 'switchOn'),
    operation: 'switch',
    light: item,
    plan: { ok: true, durationSimSeconds: 0 },
  };
};

const useLocationRefusal = (
  item: Item,
  at: NonNullable<ReturnType<Inventory['locate']>>,
  inventory: Inventory,
): string | undefined => {
  if (at.kind === 'hand') {
    return undefined;
  }
  const { light } = defOf(inventory.registry, item.type);
  if (
    at.kind === 'worn' &&
    at.slot === claimed(inventory.registry.wearSlots, 'headEquipment')?.id &&
    light?.beam !== undefined
  ) {
    return !item.on && chargeOf(inventory.registry, item) === 0
      ? coreMessage(inventory.registry, 'headlampOnHead')
      : undefined;
  }
  return coreMessage(inventory.registry, 'notInHands', {
    item: defOf(inventory.registry, item.type).name.toLowerCase(),
  });
};

/** Books, notes and maps all read through one use option, so every hand route agrees on what reads. */
export const isReadableItem = (def: ItemDef): boolean =>
  def.book !== undefined || def.readable !== undefined || def.paperMap !== undefined;

const goneReason = (registry: Registry, def: ItemDef, item: string): string =>
  def.consumable ? coreMessage(registry, 'gone') : coreMessage(registry, 'notInHands', { item });

/** A trap lying set is disarmed where it lies; an unset one is set from the hands. */
const trapOption = (
  item: Item,
  at: NonNullable<ReturnType<Inventory['locate']>>,
  inventory: Inventory,
  { disarmSimSeconds, setSimSeconds }: { disarmSimSeconds: number; setSimSeconds: number },
): UseOption => {
  const { registry } = inventory;
  if (item.trap) {
    return item.trap.state === 'armed'
      ? { kind: 'use', label: coreLabel(registry, 'disarm'), operation: 'trap', plan: swapPlan(disarmSimSeconds) }
      : refuseUse(inventory, coreMessage(registry, 'trapShut'));
  }
  const refusal = useLocationRefusal(item, at, inventory);
  return refusal
    ? refuseUse(inventory, refusal)
    : { kind: 'use', label: coreLabel(registry, 'setTrap'), operation: 'trap', plan: swapPlan(setSimSeconds) };
};

const vesselOrLightOption = (item: Item, view: ReachSnapshot): UseOption => {
  const inv = view.player.inventory;
  const def = defOf(inv.registry, item.type);
  if (def.light) {
    return lightOption(item, view);
  }
  return def.vessel?.pour
    ? otherHandPour(item, view)
    : refuseUse(inv, coreMessage(inv.registry, 'noActivation', { item: def.name.toLowerCase() }));
};

/** Eligibility only: effects remain in the domain command owner. */
export const useOption = (item: Item, view: ReachSnapshot): UseOption => {
  const inv = view.player.inventory;
  const def = defOf(inv.registry, item.type);
  const name = def.name.toLowerCase();
  const at = inv.locate(item);
  if (!at) {
    return refuseUse(inv, goneReason(inv.registry, def, name));
  }
  const unreached = unreachedRefusal(view, item);
  if (unreached) {
    return refuseUse(inv, unreached);
  }
  if (def.consumable) {
    return consumableOption(item, inv);
  }
  if (def.trap) {
    return trapOption(item, at, inv, def.trap);
  }
  const locationRefusal = useLocationRefusal(item, at, inv);
  if (locationRefusal) {
    return refuseUse(inv, locationRefusal);
  }
  if (isReadableItem(def)) {
    return {
      kind: 'use',
      label: coreLabel(inv.registry, 'read'),
      operation: 'read',
      ...(def.readable ? { readable: def.readable } : {}),
      plan: { ok: true, durationSimSeconds: 0 },
    };
  }
  const consumed = consumption(item, inv.registry);
  if (consumed) {
    return {
      kind: 'use',
      label: consumed.label,
      operation: 'consume',
      plan: { ok: true, durationSimSeconds: consumed.simSeconds },
    };
  }
  return vesselOrLightOption(item, view);
};

/** All move/use choices, including their refusal reasons and ordinary handling times. */
export const options = (item: Item, view: ReachSnapshot): Option[] => {
  const inv = view.player.inventory;
  const out: Option[] = SIDES.map((side): MoveOption => {
    const target: Target = { kind: 'hand', side };
    const label = coreLabel(inv.registry, side === 'right' ? 'rightHand' : 'leftHand');
    return { kind: 'move', label, target, plan: inv.plan(item, target) };
  });
  const wornSlot = wornSlotOf(inv.registry, item);
  if (wornSlot) {
    const label = coreLabel(
      inv.registry,
      wornSlot === claimed(inv.registry.wearSlots, 'slungLongGun')?.id ? 'sling' : 'wear',
    );
    out.push({ kind: 'move', label, target: { kind: 'worn' }, plan: inv.plan(item, { kind: 'worn' }) });
  }
  for (const { owner, pocket, label } of playerPockets(inv)) {
    const target: Target = { kind: 'pocket', owner, pocket };
    out.push({ kind: 'move', label, target, plan: inv.plan(item, target) });
  }
  out.push(
    { kind: 'move', label: coreLabel(inv.registry, 'dropHere'), ...dropTarget(inv, item, view.feet) },
    quickMove(item, view),
    useOption(item, view),
  );
  return out.filter((o) => o.plan.ok || o.plan.key === undefined || !OBVIOUS.includes(o.plan.key));
};

const quickbarHand = (inv: Inventory, item: Item): HandSide => {
  const def = defOf(inv.registry, item.type);
  if (def.light && !def.twoHanded) {
    return offSide(inv.character);
  }
  const dominant = dominantSide(inv.character);
  const held = inv.hands[dominant];
  // A consumable goes beside the device it fits, so using it puts it in (`packages/deadvox/DESIGN.md`, "Light").
  return def.consumable && held && fitsDevice(inv.registry, held, item) ? otherHand(dominant) : dominant;
};

/** Where a displaced held item goes without being dropped: a free shoulder, else the best pocket's planned spot. */
const carryTarget = (inv: Inventory, item: Item): Target | undefined => {
  const sling = slingTarget(inv, item);
  if (sling) {
    return sling;
  }
  const pocket = bestPocket(inv, item);
  if (!(pocket?.plan.ok && pocket.target.kind === 'pocket')) {
    return undefined;
  }
  return pocket.plan.at ? { ...pocket.target, at: pocket.plan.at } : pocket.target;
};

const liveTargetFor = (inv: Inventory, target: Target): Target | undefined => {
  if (target.kind === 'furniture') {
    const entity = inv.entities.byUid(target.entity.uid);
    return entity ? { ...target, entity } : undefined;
  }
  if (target.kind !== 'pocket') {
    return target;
  }
  const owner = inv.itemByUid(target.owner.uid);
  return owner ? { ...target, owner } : undefined;
};

/**
 * Gives a planning copy what the live inventory asks of the world. Every reach question belongs here, with whatever
 * else a move asks outside the items: a hook left at its default on the copy says yes to anything.
 */
const shareWorldAnswers = (copy: Inventory, inv: Inventory): void => {
  Object.assign(copy, {
    landing: inv.landing,
    dropFeet: inv.dropFeet,
    actorPosition: inv.actorPosition,
    handHold: inv.handHold,
    canReach: inv.canReach,
    canReachEntity: inv.canReachEntity,
    canReachVehicle: inv.canReachVehicle,
    cargoReach: inv.cargoReach,
    canReachFiller: inv.canReachFiller,
    canReachCell: inv.canReachCell,
    canReachFacePoint: inv.canReachFacePoint,
    canReachDeadBody: inv.canReachDeadBody,
    canReachDownedActor: inv.canReachDownedActor,
  } satisfies Partial<Inventory>);
};

/** Gives a planning copy the searched downed actors' kit, as trees of its own for planned moves to change. */
const copyActorKits = (copy: Inventory, inv: Inventory): void => {
  const foodAt = inv.foodClock();
  const own = (item: Item) => restoreItem(inv.registry, snapshotItem(item, foodAt));
  const kits = new Map(
    [...inv.actorItems()].flatMap(([id]) => {
      const actor = inv.searchedActor(id);
      if (!actor) {
        return [];
      }
      const worn = Object.fromEntries(Object.entries(actor.worn).map(([slot, item]) => [slot, item && own(item)]));
      return [[id, { ...actor, worn, carry: actor.carry.map(own) }] as const];
    }),
  );
  copy.actorById = (id) => kits.get(id);
  copy.actorItems = () => kits;
};

/**
 * A copy to plan a sequence of moves on. What `Inventory.project` leaves out is added here, as taking is what needs it:
 * the other projections keep their own narrower sources.
 */
const planningCopy = (inv: Inventory): Inventory => {
  const copy = inv.project();
  shareWorldAnswers(copy, inv);
  copyActorKits(copy, inv);
  return copy;
};

const queueQuickbarStows = (
  inventory: Inventory,
  queue: HandlingQueue,
  displaced: ReadonlySet<Item>,
): { queued: number; unable: Item[] } => {
  const plannedInventory = planningCopy(inventory);
  const unable: Item[] = [];
  let queued = 0;
  for (const held of displaced) {
    const plannedItem = plannedInventory.itemByUid(held.uid);
    const plannedTarget = plannedItem && carryTarget(plannedInventory, plannedItem);
    const target = plannedTarget && liveTargetFor(inventory, plannedTarget);
    if (!(plannedItem && plannedTarget && target)) {
      unable.push(held);
      continue;
    }
    const stow = queue.enqueue(held, target);
    if (!stow.ok) {
      unable.push(held);
      continue;
    }
    if (!plannedInventory.move(plannedItem, plannedTarget).ok) {
      queue.cancelJob(stow.job);
      unable.push(held);
      continue;
    }
    queued += 1;
  }
  return { queued, unable };
};

/** Settles before a take is planned; a fire may burn the very item asked for. */
const settledGone = (inv: Inventory, item: Item): string | undefined => {
  inv.settleStanding();
  return inv.itemByUid(item.uid) ? undefined : coreMessage(inv.registry, 'gone');
};

/** Quickbar tap: stow what fits without dropping anything, then take only with free hands. */
export const quickbarTake = (inv: Inventory, queue: HandlingQueue, item: Item): string | undefined => {
  const gone = settledGone(inv, item);
  if (gone) {
    return gone;
  }
  const side = quickbarHand(inv, item);
  const both = takesBothHands(inv.registry, item);
  const needs: HandSide[] = both ? [...SIDES] : [side];
  const beside = inv.hands[otherHand(side)];
  if (!both && beside && takesBothHands(inv.registry, beside)) {
    needs.push(otherHand(side));
  }
  const displaced = new Set<Item>();
  for (const hand of needs) {
    const held = inv.hands[hand];
    if (held && held !== item) {
      displaced.add(held);
    }
  }
  const { queued, unable } = queueQuickbarStows(inv, queue, displaced);
  if (unable.length > 0) {
    return coreMessage(inv.registry, 'cantStow', { item: inv.name(unable[0]!).toLowerCase() });
  }
  const take = queue.enqueue(item, { kind: 'hand', side }, item.count, queued > 0);
  return take.ok ? undefined : take.reason;
};

/** Put a held quickbar item back at its captured location, or in the best pocket if that no longer fits. */
export const quickbarPutAway = (inv: Inventory, queue: HandlingQueue, item: Item): string | undefined => {
  inv.settleStanding();
  const origin = inv.quickbarOrigin(item);
  const remembered = origin && inv.resolveTarget(origin);
  const target =
    remembered && inv.plan(item, remembered).ok
      ? remembered
      : (slingTarget(inv, item) ?? bestPocket(inv, item)?.target);
  if (!target) {
    return coreMessage(inv.registry, 'pocketsFull');
  }
  const result = queue.enqueue(item, target);
  return result.ok ? undefined : result.reason;
};

const cancelStows = (queue: HandlingQueue, jobs: readonly MoveJob[]): void => {
  for (const job of jobs) {
    queue.cancelJob(job);
  }
};

const carriedStowTarget = (inv: Inventory, item: Item): Target | undefined =>
  slingTarget(inv, item) ?? bestPocket(inv, item)?.target;

/** The container grid a wielded item comes from, as a target that takes any free spot in it. */
const sourceGrid = (inv: Inventory, item: Item | undefined): Target | undefined => {
  const from = item && inv.locate(item);
  switch (from?.kind) {
    case 'furniture':
      return { kind: 'furniture', entity: from.entity, pocket: from.pocket };
    case 'pocket':
      return { kind: 'pocket', owner: from.owner, pocket: from.pocket };
    default:
      return undefined;
  }
};

/** Where a held item may make way besides the player: an empty off hand, and the wielded item's container. */
interface MakeWay {
  readonly offHand?: HandSide | undefined;
  readonly source?: Target | undefined;
}

const oneHandWay = (inv: Inventory, item: Item, offHand: HandSide): MakeWay => ({
  offHand: inv.hands[offHand] ? undefined : offHand,
  source: sourceGrid(inv, item),
});

const ifPlans = (inv: Inventory, held: Item, target: Target | undefined): Target | undefined =>
  target && inv.plan(held, target).ok ? target : undefined;

/**
 * A wielded item is one the player wants to keep, and so is the held item it displaces:
 * on the player first, then the empty off hand, then the wielded item's container, and only then at the feet.
 */
const stowRoom = (inv: Inventory, held: Item, way: MakeWay): Target | undefined =>
  carriedStowTarget(inv, held) ??
  // A two-handed item plans into the empty off hand but then bars the wielded item from the main hand.
  ifPlans(
    inv,
    held,
    way.offHand && !takesBothHands(inv.registry, held) ? { kind: 'hand', side: way.offHand } : undefined,
  ) ??
  ifPlans(inv, held, way.source);

const stowsHeldFirst = (inv: Inventory, displaced: readonly Item[], way: MakeWay): boolean =>
  displaced.length > 0 && displaced.every((held) => stowRoom(inv, held, way));

/** Where a displaced thing goes, or with no room and nowhere to land, why it can't be dropped. */
const plannedStowTarget = (
  inv: Inventory,
  item: Item,
  feet: Vec3,
  way: MakeWay = {},
): { target: Target } | { reason: string } => {
  const room = stowRoom(inv, item, way);
  if (room) {
    return { target: room };
  }
  const drop = dropTarget(inv, item, feet);
  return drop.plan.ok ? { target: drop.target } : { reason: drop.plan.reason };
};

/** A displaced thing's move on the planning copy and where it goes live, or why it can't be put away. */
const plannedPutAway = ({
  inv,
  planned,
  held,
  feet,
  way,
}: {
  readonly inv: Inventory;
  readonly planned: Inventory;
  readonly held: Item;
  readonly feet: Vec3;
  readonly way: MakeWay;
}): { item: Item; target: Target; live: Target } | { reason: string } => {
  const item = planned.itemByUid(held.uid);
  const away = item && plannedStowTarget(planned, item, feet, way);
  if (away && 'reason' in away) {
    return away;
  }
  const live = away && liveTargetFor(inv, away.target);
  return item && away && live
    ? { item, target: away.target, live }
    : { reason: coreMessage(inv.registry, 'cantFreeHands') };
};

/**
 * Puts the displaced things away and then takes the wielded one. A planning copy makes the same moves first, and a
 * refusal of any of them, the take's included, leaves nothing queued.
 */
const takeAfterStowing = (args: {
  readonly inv: Inventory;
  readonly queue: HandlingQueue;
  readonly item: Item;
  readonly feet: Vec3;
  readonly displaced: readonly Item[];
  readonly target: Target;
  /** Where a displaced thing may make way, asked of the planning copy before anything moves in it. */
  readonly wayOf: (planned: Inventory) => MakeWay;
}): string | undefined => {
  const { inv, queue, item, feet, displaced, target, wayOf } = args;
  const planned = planningCopy(inv);
  const way = wayOf(planned);
  const stows: MoveJob[] = [];
  for (const held of displaced) {
    const away = plannedPutAway({ inv, planned, held, feet, way });
    if ('reason' in away) {
      cancelStows(queue, stows);
      return away.reason;
    }
    const stow = queue.enqueue(held, away.live, held.count, stows.length > 0);
    if (!stow.ok) {
      cancelStows(queue, stows);
      return stow.reason;
    }
    stows.push(stow.job);
    if (!planned.move(away.item, away.target).ok) {
      cancelStows(queue, stows);
      return coreMessage(inv.registry, 'cantFreeHands');
    }
  }
  const plannedItem = planned.itemByUid(item.uid);
  const plan = plannedItem && planned.plan(plannedItem, target);
  if (!plan?.ok) {
    cancelStows(queue, stows);
    return plan?.reason ?? coreMessage(inv.registry, 'gone');
  }
  const take = queue.enqueue(item, target, item.count, true);
  if (!take.ok) {
    cancelStows(queue, stows);
    return take.reason;
  }
  return undefined;
};

const wieldTwoHanded = (inv: Inventory, queue: HandlingQueue, item: Item, feet: Vec3): string | undefined => {
  const preferred = dominantSide(inv.character);
  const secondary = offSide(inv.character);
  const target: Target = { kind: 'hand', side: preferred };
  const displaced = [...new Set([inv.hands[preferred], inv.hands[secondary]])].filter(
    (held): held is Item => held !== undefined && held !== item,
  );
  if (!stowsHeldFirst(inv, displaced, { source: sourceGrid(inv, item) })) {
    const direct = queue.enqueue(item, target);
    if (direct.ok || direct.key === 'alreadyQueued') {
      return direct.ok ? undefined : direct.reason;
    }
    if (inv.hands[preferred] === item && inv.hands[secondary] === item) {
      return undefined;
    }
    if (displaced.length === 0) {
      return direct.reason;
    }
  }
  const wayOf = (planned: Inventory): MakeWay => ({ source: sourceGrid(planned, planned.itemByUid(item.uid)) });
  return takeAfterStowing({ inv, queue, item, feet, displaced, target, wayOf });
};

/** Probe without queuing displacements: a failed wield must not move anything before the pocket fallback. */
export const wieldOrPocket = (inv: Inventory, queue: HandlingQueue, item: Item, feet: Vec3): string | undefined => {
  const gone = settledGone(inv, item);
  if (gone) {
    return gone;
  }
  const planned = planningCopy(inv);
  const candidate = planned.itemByUid(item.uid)!;
  const wieldRefusal = toHands(planned, new HandlingQueue(planned), candidate, feet);
  if (wieldRefusal === undefined) {
    return toHands(inv, queue, item, feet);
  }
  const target = inventoryPocket(inv, item);
  if (!target) {
    return wieldRefusal;
  }
  const take = queue.enqueue(item, target);
  return take.ok ? undefined : take.reason;
};

/** Ordinary to-hands behavior, including moving an occupied hand away first. */
export const toHands = (inv: Inventory, queue: HandlingQueue, item: Item, feet: Vec3): string | undefined => {
  inv.settleStanding();
  if (takesBothHands(inv.registry, item)) {
    return wieldTwoHanded(inv, queue, item, feet);
  }
  const preferred = dominantSide(inv.character);
  const secondary = offSide(inv.character);
  const occupant = inv.hands[preferred];
  const displaced = occupant && occupant !== item ? [occupant] : [];
  const way = oneHandWay(inv, item, secondary);
  // A direct move into the occupied hand swaps the held item into the wielded item's own spot,
  // the last room in its container; a free off hand takes the held item, never the wielded one.
  const sides = displaced.length > 0 ? [preferred] : [preferred, secondary];
  if (
    !stowsHeldFirst(inv, displaced, way) &&
    sides.some((hand) => queue.enqueue(item, { kind: 'hand', side: hand }).ok)
  ) {
    return undefined;
  }
  const held = inv.hands[preferred] ?? inv.hands[secondary];
  if (!held || held === item) {
    // Nothing to put away, so what refused the take is the move's own reason; a take already queued still plans.
    const plan = inv.plan(item, { kind: 'hand', side: preferred });
    return plan.ok ? undefined : plan.reason;
  }
  const side: HandSide = inv.hands.right === held ? 'right' : 'left';
  const wayOf = (planned: Inventory): MakeWay => oneHandWay(planned, planned.itemByUid(item.uid)!, secondary);
  return takeAfterStowing({ inv, queue, item, feet, displaced: [held], target: { kind: 'hand', side }, wayOf });
};
