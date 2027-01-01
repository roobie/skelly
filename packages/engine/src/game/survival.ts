// Using what's in your hands (`packages/deadvox/DESIGN.md`, "Hands"): eating, drinking and taking a painkiller
// are short actions in the handling queue, a light switches on and off, and a consumable goes into
// a device as the player chooses (`packages/deadvox/DESIGN.md`, "Light"), or comes out of it. A light whose content sets `wornSwitch` also stays lit while worn and answers the
// worn-light control (`toggleWornLights`).
// The needs themselves are in the simulation (core/needs.ts).

import { type ActionText, actionText, fillText } from '../core/actionText.ts';
import type { BlockEntity } from '../core/blockEntities.ts';
import { canonicalJson } from '../core/canonicalJson.ts';
import type { CraftCharacter } from '../core/character.ts';
import { CONSUMABLE_SLOT } from '../core/consumable.ts';
import { deviceInHands, keptConsumable, swapConsumable, unloadConsumable } from '../core/consumableSlot.ts';
import { coreLabel, coreMessage } from '../core/coreText.ts';
import { jobName } from '../core/craftCommands.ts';
import { freshnessWord, isRotten, servingDef } from '../core/food.ts';
import type { HandlingQueue, JobParams, JobValue } from '../core/handling.ts';
import { igniterRefusal, lightFire, lightRefusal, putOutFire, spendIgnition } from '../core/heat.ts';
import { usedItem } from '../core/holders.ts';
import type { HandSide, Inventory, Target, TargetState } from '../core/inventory.ts';
import { defOf, type Item } from '../core/items.ts';
import { isInHeldItemSlotTree } from '../core/itemTree.ts';
import { chargeOf, chargeShare, drainBurnLight, drainLight, toggleLight } from '../core/lights.ts';
import { consume } from '../core/needs.ts';
import { countText } from '../core/numberText.ts';
import {
  consumableHandRefusal,
  consumableSlotOption,
  consumableSlotRefusal,
  consumableSlotUnloadRefusal,
  consumption,
  stowTarget,
  useOption,
} from '../core/options.ts';
import {
  type AbortProcessRefusal,
  abortProcessor,
  type FireProcessRefusal,
  fireProcessor,
} from '../core/processors.ts';
import type { ReachSnapshot } from '../core/reach.ts';
import type { Readable, ReadRequest } from '../core/readable.ts';
import type { Simulation } from '../core/sim.ts';
import { type GameSeconds, gameSeconds, gameSecondsOver } from '../core/time.ts';
import { queueTrapAction } from './bearTrapActions.ts';
import { type ItemAction, ItemActionSelection, itemActionsFor } from './itemActions.ts';

const numberParam = (params: JobParams, key: string): number => {
  const value = params[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`Invalid action parameter ${key}`);
  }
  return value;
};

type LightSpec = NonNullable<ReturnType<typeof defOf>['light']>;
type LightLocation = NonNullable<ReturnType<Inventory['locate']>>;
const shouldDouse = (spec: LightSpec, location: LightLocation, path: string, sprinting: boolean): boolean => {
  const { burning } = spec;
  const wornSwitch = location.kind === 'worn' && spec.wornSwitch === true;
  const inHeldItemSlotTree = location.kind === 'slot' && isInHeldItemSlotTree(path);
  const movedOutOfHand = location.kind !== 'hand' && !wornSwitch && !inHeldItemSlotTree;
  const dropped = location.kind === 'pile';
  return (
    (dropped ? burning?.drop !== 'stay' : movedOutOfHand && burning?.stow !== 'stay') ||
    (sprinting && burning?.sprint === 'douse')
  );
};

export interface SurvivalHooks {
  scheduleLights?: (tick: (elapsed: GameSeconds) => void) => void;
  /** Where a swapped-out consumable is dropped; undefined with no ground nearby. */
  feet: (item: Item) => Target | undefined;
  notice: (text: string) => void;
  reach: () => ReachSnapshot;
  /** Presents a validated authored text or generated paper surface. */
  read: (request: ReadRequest) => void;
  /** Why carried paper can't be read at the reader, or undefined when it has enough light. */
  readingLight: () => string | undefined;
  /** Whether the book has already taught every recipe it owns. */
  bookRead?: (bookUid: number) => boolean;
  consumed?: ((type: string) => void) | undefined;
  /** Starts a pour between two vessels (`src/game/pourJobs.ts`). */
  pour: (sourceUid: number, receiverUid: number) => string | undefined;
  /** A consumable went into a device of this type. */
  consumableSwapped?: ((deviceType: string) => void) | undefined;
}

export class Survival {
  /** Selection is non-owning; a removed light resolves to empty immediately. */
  private litUid: number | undefined;

  get lit(): Item | undefined {
    if (this.litUid === undefined) {
      return undefined;
    }
    const light = this.inventory.itemByUid(this.litUid);
    if (!light) {
      this.litUid = undefined;
    }
    return light;
  }

  set lit(item: Item | undefined) {
    this.litUid = item?.uid;
  }
  private readonly sim: Simulation;
  private readonly inventory: Inventory;
  private readonly queue: HandlingQueue;
  private readonly hooks: SurvivalHooks;
  private readonly text: ActionText;
  private readonly itemActionSelection: ItemActionSelection;
  private sprinting = false;

  constructor(sim: Simulation, inventory: Inventory, queue: HandlingQueue, hooks: SurvivalHooks) {
    this.sim = sim;
    this.inventory = inventory;
    this.queue = queue;
    this.hooks = hooks;
    const text = actionText(inventory.registry);
    this.text = text;
    this.itemActionSelection = new ItemActionSelection();
    this.queue.registerAction('survival.consume', (params) => {
      const item = this.inventory.itemByUid(numberParam(params, 'itemUid'));
      if (!item || this.handOf(item) === undefined) {
        return text.survival.notInHands;
      }
      return this.finishConsuming(item);
    });
    this.queue.registerAction('survival.quickbarConsume', (params) => {
      const { source } = params;
      const item = this.inventory.itemByUid(numberParam(params, 'itemUid'));
      if (!(item && source) || typeof source !== 'object' || Array.isArray(source)) {
        return text.common.gone;
      }
      const name = defOf(this.inventory.registry, item.type).name.toLowerCase();
      const at = this.inventory.locate(item);
      const targetState = source as unknown as TargetState;
      const target = this.inventory.resolveTarget(targetState);
      if (
        at?.kind !== 'pocket' ||
        !target ||
        canonicalJson(this.inventory.targetState(this.inventory.targetForLocation(at))) !== canonicalJson(targetState)
      ) {
        return fillText(text.survival.itemMoved, { item: name });
      }
      const plan = this.inventory.plan(item, target);
      if (!plan.ok) {
        return plan.reason;
      }
      if (!this.hooks.reach().entries.some((entry) => entry.item === item)) {
        return fillText(text.survival.itemOutOfReach, { item: name });
      }
      return this.finishConsuming(item);
    });
    this.queue.registerAction('survival.consumable', (params) => {
      const device = this.inventory.itemByUid(numberParam(params, 'deviceUid'));
      const consumable = this.inventory.itemByUid(numberParam(params, 'consumableUid'));
      if (!(device && consumable)) {
        return coreMessage(this.inventory.registry, 'gone');
      }
      const { route } = params;
      if (route !== 'hands' && route !== 'slot') {
        throw new Error('Invalid action parameter route');
      }
      const reason =
        (route === 'hands'
          ? consumableHandRefusal(this.inventory, device, consumable)
          : consumableSlotRefusal(this.hooks.reach(), device, consumable)) ??
        swapConsumable(this.inventory, device, consumable, this.hooks.feet);
      if (reason === undefined) {
        this.hooks.consumableSwapped?.(device.type);
      }
      return reason;
    });
    this.queue.registerAction('survival.consumableOut', (params) => {
      const device = this.inventory.itemByUid(numberParam(params, 'deviceUid'));
      const reason = device ? this.unloadFor(device, params.target as unknown as TargetState | undefined) : undefined;
      if (device && reason === undefined && this.lit === device) {
        this.lit = undefined;
        this.fallBackToWornBeam();
      }
      return device ? reason : coreMessage(this.inventory.registry, 'gone');
    });
    const tickLights = this.tickLights.bind(this);
    if (hooks.scheduleLights) {
      hooks.scheduleLights(tickLights);
    } else {
      sim.scheduler.register({
        id: 'lights',
        rate: 1,
        maxStep: 30,
        tick: (dt, time) => tickLights(gameSecondsOver(sim.clock, dt, time)),
      });
    }
  }

  snapshotState(): Readonly<{ litUid?: number }> {
    const light = this.lit;
    return Object.freeze(light === undefined ? {} : { litUid: light.uid });
  }

  restoreState(state: { litUid?: number }): void {
    this.lit = state.litUid === undefined ? undefined : this.inventory.itemByUid(state.litUid);
    if (state.litUid !== undefined && !this.lit) {
      throw new Error(`Missing saved light item ${state.litUid}`);
    }
  }

  /** The hand holding `item`, if one is. */
  handOf(item: Item): HandSide | undefined {
    const at = this.inventory.locate(item);
    return at?.kind === 'hand' ? at.side : undefined;
  }

  availableItemActions(item: Item): readonly ItemAction[] {
    const actions = itemActionsFor(item, this.inventory, this.sim.body);
    const { job } = this.sim.actions;
    const paused = job?.jobType !== 'craft' || job.stopped;
    if (!(item.work && paused) || this.handOf(item) === undefined) {
      return actions;
    }
    // A fell or dig job is held as a nameless work item, so its Continue names the work.
    const onWorld = item.work.kind === 'cellDisassembly' && item.work.target.kind !== 'rubble';
    const { registry } = this.inventory;
    const name = (onWorld ? jobName(registry, item.work) : defOf(registry, item.type).name).toLowerCase();
    return [
      ...actions,
      {
        id: 'continue-work',
        label: coreLabel(this.inventory.registry, 'continueWork', { item: name }),
        continuing: true,
      },
    ];
  }

  selectedItemAction(item: Item): ItemAction | undefined {
    return this.itemActionSelection.forItem(item, this.availableItemActions(item));
  }

  /**
   * Runs `use` with the action `id` chosen for this one use of `item`. An action no longer offered refuses, so a
   * choice whose target went away never falls back to another action.
   */
  withItemAction(item: Item, id: string, use: (action: ItemAction) => string | undefined): string | undefined {
    const action = this.availableItemActions(item).find((candidate) => candidate.id === id);
    return action ? this.itemActionSelection.choose(item, action, () => use(action)) : this.text.common.gone;
  }

  private applyItemAction(item: Item, action: ItemAction | undefined): string | undefined {
    const treatment = action?.treatment;
    if (!treatment) {
      return fillText(this.text.survival.noWound, {
        item: defOf(this.inventory.registry, item.type).name.toLowerCase(),
      });
    }
    return this.sim.actions.beginTreatment(
      treatment.region,
      item.uid,
      treatment.itemType,
      this.sim.body.tuning.treatmentSimSeconds,
    );
  }

  private readItem(item: Item, readable: Readonly<Readable> | undefined): string | undefined {
    const dark = this.hooks.readingLight();
    if (dark) {
      return dark;
    }
    const definition = defOf(this.inventory.registry, item.type);
    const hasBook = definition.book !== undefined;
    if (hasBook && this.hooks.bookRead?.(item.uid) !== true) {
      const reason = this.sim.actions.beginReading(item.uid);
      if (reason) {
        return reason;
      }
    }
    if (definition.paperMap && item.paperMap) {
      this.hooks.read({
        kind: 'paperMap',
        ownerUid: item.uid,
        coverage: item.paperMap,
        title: definition.name,
        itemType: item.type,
      });
    } else if (readable) {
      this.hooks.read({ kind: 'text', readable, ...(hasBook ? { bookUid: item.uid } : {}), itemType: item.type });
    }
    return undefined;
  }

  /** Queues a consumable into a device from the device's consumable slot on its item card. */
  loadConsumable(deviceUid: number, consumableUid: number): string | undefined {
    if (this.sim.body.actionRefusal) {
      return this.sim.body.actionRefusal;
    }
    const device = this.inventory.itemByUid(deviceUid);
    const consumable = this.inventory.itemByUid(consumableUid);
    if (!(device && consumable)) {
      return coreMessage(this.inventory.registry, 'gone');
    }
    return this.enqueueConsumable(consumableSlotOption(this.hooks.reach(), device, consumable));
  }

  /** The one unload rule: with a `chosen` place the consumable goes there from the card slot, else the held device stows it. */
  private unloadFor(device: Item, chosen: TargetState | undefined): string | undefined {
    const { registry } = this.inventory;
    const place = chosen && this.inventory.resolveTarget(chosen);
    if (chosen && !place) {
      return coreMessage(registry, 'gone');
    }
    const reach = this.hooks.reach();
    const refusal = place ? consumableSlotUnloadRefusal(reach, device) : this.heldDeviceRefusal(device);
    return (
      refusal ??
      unloadConsumable(this.inventory, device, (item) => place ?? stowTarget(this.inventory, item, reach.feet))
    );
  }

  private heldDeviceRefusal(device: Item): string | undefined {
    const { registry } = this.inventory;
    return deviceInHands(this.inventory, device)
      ? undefined
      : coreMessage(registry, 'notInHands', { item: defOf(registry, device.type).name.toLowerCase() });
  }

  /** Queues taking a device's consumable out from its item-card slot to the chosen place, as an item leaves an inventory slot. */
  unloadConsumableTo(deviceUid: number, target: TargetState): string | undefined {
    if (this.sim.body.actionRefusal) {
      return this.sim.body.actionRefusal;
    }
    const device = this.inventory.itemByUid(deviceUid);
    const place = this.inventory.resolveTarget(target);
    if (!(device && place)) {
      return coreMessage(this.inventory.registry, 'gone');
    }
    const refusal = consumableSlotUnloadRefusal(this.hooks.reach(), device);
    if (refusal) {
      return refusal;
    }
    const placement = keptConsumable(this.inventory.registry, device.slots?.[CONSUMABLE_SLOT]);
    const plan = placement && this.inventory.planAdd(placement, place);
    if (plan && !plan.ok) {
      return plan.reason;
    }
    this.enqueueUnload(device, { deviceUid, target: target as unknown as JobValue });
    return undefined;
  }

  private enqueueUnload(device: Item, params: JobParams): void {
    const { registry } = this.inventory;
    const fitted = device.slots![CONSUMABLE_SLOT]!;
    this.queue.enqueueAction(
      'survival.consumableOut',
      coreLabel(registry, 'consumableOut', { item: defOf(registry, fitted.type).name.toLowerCase() }),
      defOf(registry, device.type).consumableSlot!.swapSimSeconds,
      params,
    );
  }

  private enqueueConsumable(option: ReturnType<typeof useOption>): string | undefined {
    if (!option.plan.ok) {
      return option.plan.reason;
    }
    this.queue.enqueueAction('survival.consumable', option.label, option.plan.durationSimSeconds, {
      deviceUid: option.device!.uid,
      consumableUid: option.consumable!.uid,
      route: option.route!,
    });
    return undefined;
  }

  /** Executes the live core option; this owner retains effects and serializable queue actions. */
  use(item: Item): string | undefined {
    if (this.sim.body.actionRefusal) {
      return this.sim.body.actionRefusal;
    }
    const definition = defOf(this.inventory.registry, item.type);
    if (definition.treatment) {
      if (this.handOf(item) === undefined) {
        return fillText(this.text.survival.itemNotInHands, { item: definition.name.toLowerCase() });
      }
      return this.applyItemAction(item, this.selectedItemAction(item));
    }
    if (this.selectedItemAction(item)?.consumable === 'unload') {
      this.enqueueUnload(item, { deviceUid: item.uid });
      return undefined;
    }
    const option = useOption(item, this.hooks.reach());
    if (!option.plan.ok) {
      return option.plan.reason;
    }
    switch (option.operation) {
      case 'consume':
        this.queue.enqueueAction('survival.consume', option.label, option.plan.durationSimSeconds, {
          itemUid: item.uid,
        });
        return undefined;
      case 'pour':
        return this.hooks.pour(item.uid, option.receiver!.uid);
      case 'consumable':
        return this.enqueueConsumable(option);
      case 'switch':
        return this.switchLight(item);
      case 'read':
        return this.readItem(item, option.readable);
      case 'trap':
        queueTrapAction(this.queue, item, option.label, option.plan.durationSimSeconds);
        return undefined;
      default:
        throw new Error('Invalid usable core option');
    }
  }

  private useTreatmentFromQuickbar(
    item: Item,
    location: NonNullable<ReturnType<Inventory['locate']>>,
  ): string | undefined {
    const { name } = defOf(this.inventory.registry, item.type);
    if (location.kind === 'hand') {
      return this.use(item);
    }
    if (location.kind === 'pocket' && this.hooks.reach().entries.some((entry) => entry.item === item)) {
      return this.applyItemAction(item, this.selectedItemAction(item));
    }
    return fillText(this.text.survival.itemNotInHands, { item: name.toLowerCase() });
  }

  private useQuickbarConsumable(
    item: Item,
    use: NonNullable<ReturnType<typeof consumption>>,
    at: LightLocation,
  ): string | undefined {
    if (!this.hooks.reach().entries.some((entry) => entry.item === item)) {
      return this.text.common.tooFar;
    }
    const target = this.inventory.targetForLocation(at);
    const hand = { kind: 'hand', side: 'right' } as const;
    const duration =
      this.inventory.handlingTime(item, at, hand) + use.simSeconds + this.inventory.handlingTime(item, hand, target);
    this.queue.enqueueAction('survival.quickbarConsume', use.label, duration, {
      itemUid: item.uid,
      source: JSON.parse(canonicalJson(this.inventory.targetState(target))) as JobValue,
    });
    return undefined;
  }

  activateHeld(item: Item): string | undefined {
    if (this.inventory.locate(item)?.kind !== 'hand') {
      return fillText(this.text.survival.itemNotInHands, { item: this.inventory.name(item).toLowerCase() });
    }
    return this.use(item);
  }

  /** Quickbar hold uses pocket food or a painkiller as one action, without displacing either hand. */
  useFromQuickbar(item: Item): string | undefined {
    if (this.sim.body.actionRefusal) {
      return this.sim.body.actionRefusal;
    }
    const def = defOf(this.inventory.registry, item.type);
    const name = { item: def.name.toLowerCase() };
    const at = this.inventory.locate(item);
    if (!at) {
      return fillText(this.text.survival.itemGone, name);
    }
    if (def.treatment) {
      return this.useTreatmentFromQuickbar(item, at);
    }
    // A firearm, weapon or key keeps its own action; a tool's category refuses only when nothing in it can be consumed.
    const use = consumption(item, this.inventory.registry);
    if (def.firearm || def.weapon || def.key || (!use && def.category === 'tool' && !def.light)) {
      return fillText(this.text.survival.cantUseFromHere, name);
    }
    if (at.kind === 'hand' || def.consumable) {
      return this.use(item);
    }
    if (use && at.kind === 'pocket') {
      return this.useQuickbarConsumable(item, use, at);
    }
    return fillText(this.text.survival.itemNotInHands, name);
  }

  /** Whether the player is sprinting; content can extinguish lights when this changes. */
  setSprinting(sprinting: boolean): void {
    const started = sprinting && !this.sprinting;
    this.sprinting = sprinting;
    if (!started) {
      return;
    }
    for (const { item } of this.inventory.items()) {
      const spec = defOf(this.inventory.registry, item.type).light;
      if (item.on && spec?.burning?.sprint === 'douse') {
        this.douseLight(item, spec);
      }
    }
  }

  /** Lines for the inventory's details panel: freshness, charge, whether it's on. */
  describe(item: Item): string[] {
    const { registry } = this.inventory;
    const def = defOf(registry, item.type);
    const text = this.text.survival;
    const lines: string[] = [];
    const fresh = freshnessWord(servingDef(registry, def), this.inventory.shownFood(item));
    if (fresh) {
      lines.push(fillText(text.freshnessDetail, { freshness: fresh }));
    }
    const share = chargeShare(registry, item);
    if (def.light?.liquidFuel) {
      lines.push(coreLabel(registry, item.on ? 'lightOnStatus' : 'lightOffStatus'));
    } else if (share !== undefined) {
      const charge = fillText(text.fillDetail, { percent: countText(share * 100) });
      lines.push(def.light ? fillText(item.on ? text.lightOnDetail : text.lightOffDetail, { charge }) : charge);
    }
    if (def.igniter) {
      lines.push(text.igniterDetail);
    }
    return lines;
  }

  /** Eats, drinks or takes one of `held`, or of what it holds; rotten food makes you sick instead. */
  private finishConsuming(held: Item): string | undefined {
    if (!consumption(held, this.inventory.registry)) {
      return this.text.survival.nothingLeft;
    }
    const item = usedItem(this.inventory.registry, held);
    const vessel = defOf(this.inventory.registry, item.type);
    const foodType = vessel.serving?.food ?? item.type;
    const def = servingDef(this.inventory.registry, vessel);
    const rotten = isRotten(def, this.inventory.currentFood(item));
    if (vessel.serving) {
      this.inventory.transform(item, vessel.serving.empty, { kind: 'remove' });
    } else {
      this.inventory.consume(item);
    }
    if (def.analgesic) {
      this.sim.body.takeAnalgesic(item.type);
    } else if (rotten) {
      this.hooks.notice(fillText(this.text.survival.rotten, { item: def.name.toLowerCase() }));
      this.sim.hurt(def.food!.poisonHealth!, this.text.causes.foodPoisoning);
    } else {
      consume(this.sim.needs, def.food!, this.sim.body.nourishmentScale);
    }
    this.hooks.consumed?.(foodType);
    return undefined;
  }

  /** Fires a processor's charge, or gives its firing up. A refusal spends nothing. */
  setProcess(entity: BlockEntity, fire: boolean, character: CraftCharacter): string | undefined {
    const busy = this.sim.body.actionRefusal;
    if (busy) {
      return busy;
    }
    const refusal = fire ? fireProcessor(this.inventory, entity, character) : abortProcessor(this.inventory, entity);
    return refusal && this.processLine(entity, refusal);
  }

  private processLine(entity: BlockEntity, refusal: FireProcessRefusal | AbortProcessRefusal): string {
    const { registry, entities } = this.inventory;
    const text = this.text.survival;
    const lines: Record<typeof refusal, () => string> = {
      gone: () => coreMessage(registry, 'gone'),
      // Only a stale command reaches these three: the buttons show on a searched piece in the state they act on.
      notSearched: () => coreMessage(registry, 'gone'),
      notFiring: () => coreMessage(registry, 'gone'),
      noCalendar: () => coreMessage(registry, 'gone'),
      tooFar: () => coreMessage(registry, 'tooFar'),
      reserved: () => entities.useRefusal(entity)!,
      firing: () => entities.firingRefusal(entity)!,
      ruined: () => text.processRuined,
      notACharge: () => text.notACharge,
      recipeUnknown: () => text.processUnknown,
      skillTooLow: () => text.processSkill,
      chargeInUse: () => text.chargeInUse,
      needsFirestarter: () => text.stoveNeedsFirestarter,
      firestarterSpent: () => text.firestarterSpent,
      notLit: () => text.processNotLit,
    };
    return lines[refusal]();
  }

  /** Lights a heat source with an igniter in either hand, or puts it out. A refusal spends nothing. */
  setFire(entity: BlockEntity, lit: boolean): string | undefined {
    const { inventory } = this;
    const { registry } = inventory;
    const text = this.text.survival;
    const refusal =
      this.sim.body.actionRefusal ??
      (inventory.entities.defOf(entity).heatSource ? undefined : coreMessage(registry, 'gone')) ??
      inventory.entities.useRefusal(entity) ??
      (inventory.canReachEntity(entity) ? undefined : coreMessage(registry, 'tooFar'));
    if (refusal) {
      return refusal;
    }
    inventory.settleStanding();
    if (!lit) {
      putOutFire(inventory, entity);
      return undefined;
    }
    const unlightable = lightRefusal(inventory, entity);
    if (unlightable) {
      return text[unlightable];
    }
    const held = [inventory.hands.right, inventory.hands.left];
    const igniter = held.find((item) => igniterRefusal(registry, item) === undefined);
    if (!igniter) {
      return held.some((item) => igniterRefusal(registry, item) === 'spent')
        ? text.firestarterSpent
        : text.stoveNeedsFirestarter;
    }
    if (lightFire(inventory, entity)) {
      spendIgnition(registry, igniter);
      inventory.version += 1;
    }
    return undefined;
  }

  private heldFirestarterFor(light: Item): Item | string {
    const text = this.text.survival;
    const hand = this.handOf(light);
    if (!hand) {
      return text.lightNotInHands;
    }
    const igniter = this.inventory.hands[hand === 'right' ? 'left' : 'right'];
    if (!igniter) {
      return text.needFirestarter;
    }
    const refusal = igniterRefusal(this.inventory.registry, igniter);
    if (refusal) {
      return refusal === 'spent' ? text.outOfFuel : text.needFirestarter;
    }
    return igniter;
  }

  /**
   * The worn-light control: if any worn switchable light is off, every one comes on, otherwise every one goes off.
   * Returns why none could change, or undefined.
   */
  toggleWornLights(): string | undefined {
    const { registry } = this.inventory;
    const worn: Item[] = [];
    for (const { item, location } of this.inventory.items()) {
      if (location.kind === 'worn' && defOf(registry, item.type).light?.wornSwitch === true) {
        worn.push(item);
      }
    }
    if (worn.length === 0) {
      return undefined;
    }
    const turnOn = worn.some((light) => !light.on);
    const heldBeam = this.lit && !worn.includes(this.lit) && this.lit.on ? this.lit : undefined;
    let reason: string | undefined;
    let changed = false;
    for (const light of worn) {
      if (light.on === turnOn) {
        continue;
      }
      const refusal = this.switchLight(light);
      if (refusal === undefined) {
        changed = true;
      } else {
        reason ??= refusal;
      }
    }
    if (heldBeam) {
      this.lit = heldBeam;
    }
    return changed ? undefined : reason;
  }

  private switchLight(light: Item): string | undefined {
    const { registry } = this.inventory;
    const spec = defOf(registry, light.type).light!;
    if (light.on && spec.burnTimeGameHours !== undefined && drainBurnLight(light, this.sim.calendar)) {
      this.inventory.version += 1;
      return this.text.survival.burnedOut;
    }
    let igniter: Item | undefined;
    if (!light.on && spec.burning?.ignition === 'firestarter') {
      const held = this.heldFirestarterFor(light);
      if (typeof held === 'string') {
        return held;
      }
      igniter = held;
    }
    const reason = toggleLight(registry, light, this.sim.calendar);
    if (reason === undefined) {
      if (igniter) {
        spendIgnition(registry, igniter);
      }
      this.lit = light.on && defOf(registry, light.type).light!.beam !== undefined ? light : undefined;
      this.fallBackToWornBeam();
      this.inventory.version += 1;
    }
    return reason;
  }

  /** An on worn light must not stay dark because the active light went out, so it takes over. */
  private fallBackToWornBeam(): void {
    if (this.lit) {
      return;
    }
    const { registry } = this.inventory;
    for (const { item, location } of this.inventory.items()) {
      const spec = defOf(registry, item.type).light;
      if (item.on && location.kind === 'worn' && spec?.wornSwitch === true && spec.beam !== undefined) {
        this.lit = item;
        return;
      }
    }
  }

  /** Turns off a light without discarding its remaining burn. */
  private douseLight(item: Item, spec: LightSpec): void {
    if (spec.burnTimeGameHours !== undefined) {
      drainBurnLight(item, this.sim.calendar);
    } else if (spec.liquidFuel) {
      drainLight(this.inventory.registry, item, gameSeconds(0), this.sim.calendar);
    }
    item.on = false;
    item.litAtGameTimestamp = undefined;
    this.inventory.version += 1;
    if (this.lit === item) {
      this.lit = undefined;
      this.fallBackToWornBeam();
    }
  }

  /** Applies owner rules and burns every active item source, including pocketed and dropped lights. */
  private tickLights(elapsed: GameSeconds): void {
    for (const { item, location, path } of this.inventory.items()) {
      this.tickLight(item, location, path, elapsed);
    }
  }

  private tickLight(item: Item, location: LightLocation, path: string, elapsed: GameSeconds): void {
    const { registry } = this.inventory;
    const def = defOf(registry, item.type);
    const spec = def.light;
    if (!(spec && item.on)) {
      return;
    }
    const fittedPoweredLight =
      def.consumableSlot && location.kind === 'slot' && defOf(registry, location.owner.type).firearm;
    if (!fittedPoweredLight && shouldDouse(spec, location, path, this.sprinting)) {
      this.douseLight(item, spec);
      return;
    }
    const beforeCharge = chargeOf(registry, item);
    const beforeRemainder = item.liquidBurnRemainder;
    const expired =
      spec.burnTimeGameHours === undefined
        ? drainLight(registry, item, elapsed, this.sim.calendar) !== undefined
        : drainBurnLight(item, this.sim.calendar);
    if (chargeOf(registry, item) !== beforeCharge || item.liquidBurnRemainder !== beforeRemainder || expired) {
      this.inventory.version += 1;
    }
    if (!expired) {
      return;
    }
    if (this.lit === item) {
      this.lit = undefined;
      this.fallBackToWornBeam();
    }
    const reason = fillText(this.text.survival.lightDied, { item: defOf(registry, item.type).name.toLowerCase() });
    this.hooks.notice(reason);
    this.sim.emit({ kind: 'interrupt', reason });
  }
}
