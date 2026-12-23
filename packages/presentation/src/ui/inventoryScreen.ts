// The inventory screen (`packages/deadvox/DESIGN.md`, "Inventory screen"): what you hold and wear, with
// each pocket drawn as its grid, and the piles and furniture within reach. Items move
// by drag and drop with a destination preview, or by keys. Every move
// goes through the handling queue, so it takes real seconds while the world keeps
// running. Furniture shows its contents once it has been searched.

import type { ItemDef, Registry, ScreenText } from '@skelly/engine/content';
import { type BindingRegistry, PressHoldInput, type ReplayActionPayload } from '@skelly/engine/input';
import {
  bestPocket,
  GRID_CELL_REM as CELL_REM,
  CONSUMABLE_SLOT,
  type ConditionBand,
  claimed,
  conditionBand,
  consumableSlotRefusal,
  contentsLine,
  defOf,
  dropTarget,
  firearmSlotIds,
  footprint,
  type GridSize,
  type HandlingQueue,
  type Inventory,
  type Item,
  inventoryPocket,
  jobName,
  LIGHT_MOUNT_SLOT,
  type Option,
  options,
  otherHandPour,
  PILE_GRID,
  type Pile,
  type Placed,
  pourRefusal,
  quickestPockets,
  type RecoveryChoices,
  type RecoveryProjection,
  SLING_SLOT,
  sameGrid,
  spotOf,
  type Target,
  type WorkOperation,
  type WorkOption,
  wantedConsumable,
  weightOf,
  wornSlotOf,
} from '@skelly/engine/inventory';
import { compareCodeUnits } from '@skelly/engine/packs';
import {
  BODY_REGIONS,
  type Body,
  type BodyRegion,
  bodyRegionLabel,
  offSide,
  practiceForNextLevel,
  type ReachSnapshot,
  reachTuning,
} from '@skelly/engine/sim';
import {
  type ActionRefusal,
  coreLabel,
  countText,
  decimalText,
  fillText,
  hundredthsText,
  percentText,
  refusalText,
  statText,
  volumeText,
} from '@skelly/engine/text';
import { vehicleName } from '@skelly/engine/vehicles';
import { type BlockEntity, searchTime, type Vec3 } from '@skelly/engine/world';
import { html, nothing, render, type TemplateResult } from 'lit-html';
import type { InputCommand } from '../presentation/inputBindings.ts';
import { comboBox } from './comboBox.ts';
import { conditionMark } from './conditionMark.ts';
import { craftingText, craftTime, workName } from './craftReadout.ts';
import { factDetail } from './factDetail.ts';
import { type FindActions, findField } from './findField.ts';
import { matchesFind, queryWords } from './inventoryFind.ts';
import { type InventoryTab, InventoryTabState, type WorldOperation } from './inventoryTabs.ts';
import { ItemViewer, type ItemViewSource, isViewItemPress } from './itemViewer.ts';
import { fillHint, type KeyLabels, keyCap } from './keyCap.ts';

/** One cell's rendered size in a node's document, for maths against pointer coordinates. */
const cellPx = (node: Element): number => {
  const { defaultView, documentElement } = node.ownerDocument;
  return CELL_REM * Number.parseFloat(defaultView!.getComputedStyle(documentElement).fontSize);
};
const EMPTY_DROP_GRID: GridSize = { w: 2, h: 2 };

const inventoryControlVisible = (node: HTMLElement): boolean => {
  if (
    (node.tabIndex < 0 && !node.matches('summary:not([tabindex])')) ||
    node.matches(':disabled') ||
    node.closest('[hidden],[inert]')
  ) {
    return false;
  }
  for (let ancestor: HTMLElement | null = node; ancestor; ancestor = ancestor.parentElement) {
    const style = node.ownerDocument.defaultView!.getComputedStyle(ancestor);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
    if (ancestor.matches('details:not([open])') && !ancestor.querySelector('summary')?.contains(node)) {
      return false;
    }
  }
  return true;
};

const activateInventoryControl = (control: HTMLElement): void => {
  if (control.matches('input:not([type="checkbox"]):not([type="radio"]),textarea,select')) {
    control.blur();
  } else {
    control.click();
  }
};

export const targetForPackedFloorDrop = (
  inventory: Pick<Inventory, 'locate' | 'plan'>,
  dragged: Item,
  pos: Vec3,
  underPointer?: Item,
): Target => {
  if (underPointer && underPointer.uid !== dragged.uid) {
    const location = inventory.locate(underPointer);
    if (location?.kind === 'pile' && location.pile.pos.every((coordinate, index) => coordinate === pos[index])) {
      const at = spotOf(location);
      if (at) {
        const target: Target = { kind: 'pile', pos, at };
        const plan = inventory.plan(dragged, target);
        if (plan.ok && (plan.merge === underPointer || plan.swap === underPointer)) {
          return target;
        }
      }
    }
  }
  return { kind: 'pile', pos };
};

import type { CableAction, CablePanel } from './cablePanel.ts';
import type { ChargerPanel } from './chargerPanel.ts';
import type { HousingFault } from './housingFaults.ts';
import type { PowerControlPanel } from './powerControlPanel.ts';
import type { VehicleInspectionViewModel, VehicleServiceAction } from './vehicleInspection.ts';

export interface ScreenHooks {
  /** The page's key bindings: hints show their keys and inventory gestures read their commands. */
  bindings: BindingRegistry;
  /** The existing crafting/world-work pane joins the screen's control order while that tab is active. */
  reviewControls?: () => HTMLElement;
  /** The active external panel's Find owner, if it has one. */
  activeFind?: () => FindActions | undefined;
  charger?: (entity: BlockEntity) => ChargerPanel | undefined;
  powerControl?: (entity: BlockEntity) => PowerControlPanel | undefined;
  /** Made once per pass over the pieces in view; see `src/ui/cablePanel.ts`, `cablePanels`. */
  cablePanels?: () => (entity: BlockEntity) => CablePanel | undefined;
  housingFaults?: (entity: BlockEntity) => readonly HousingFault[];
  chargerRevision?: () => number;
  /** The vehicle the player opened by interacting with it, while it stays in reach. */
  openedVehicle?: () => { readonly view: VehicleInspectionViewModel; readonly distanceMetres: number } | undefined;
  pictures?: { readonly version: number; picture: (item: Item, size?: GridSize) => string | undefined } | undefined;
  /** Draws an item's model for the item viewer; without it the viewer does not open. */
  itemView?: ItemViewSource | undefined;
  reach: () => ReachSnapshot;
  /** The air block at the player's feet, where drops land. */
  feet: () => Vec3;
  /** Piles within reach. */
  nearby: () => readonly Pile[];
  /** Distance in metres from the player to a pile. */
  distance: (pile: Pile) => number;
  /** Furniture with pockets within reach, nearest first. */
  containers: () => readonly BlockEntity[];
  /** Distance in metres from the player to a piece of furniture. */
  entityDistance: (entity: BlockEntity) => number;
  /** Distance in metres from the player to a vehicle. */
  vehicleDistance: (vehicleId: number) => number;
  /** Every simulation-changing screen action goes through the replay dispatcher. */
  dispatch: (payload: ReplayActionPayload) => ActionRefusal | undefined;
  /** Whether a search of it is queued. */
  searching: (entity: BlockEntity) => boolean;
  notice: (text: string) => void;
  /** Diegetic feedback for an action the inventory cannot perform. */
  refusal?: (text: string) => void;
  /** Extra lines for the details panel: freshness, charge. */
  describe: (item: Item) => string[];
  workOptions: (uid: number) => readonly WorkOption[];
  recovery?: (uid: number, choices: RecoveryChoices) => RecoveryProjection | undefined;
  character: () => {
    readonly skills: Readonly<Record<string, number>>;
    readonly practice: Readonly<Record<string, number>>;
  };
  body: () => Pick<Body, 'health' | 'blood' | 'shock' | 'regionDamage' | 'wounds' | 'bleedingTier'>;
  needs: () => string;
  /** The alarm's wake hour (undefined: when rested), or undefined while no alarm is carried. */
  wakeGameHour?: () => { readonly gameHour: number | undefined } | undefined;
  actionRefusal?: () => string | undefined;
  attachmentCandidates?: (
    firearmUid: number,
    slotId: string,
  ) => readonly { readonly item: Item; readonly reason?: string }[];
}

interface Drag {
  item: Item;
  /** Pointer offset from the item's top-left corner, in px. */
  grab: [number, number];
  rotated: boolean;
  start: [number, number];
  moved: boolean;
  /** Keep the receiver fixed while dragging onto a service target. */
  card: Item | undefined;
  position?: [number, number];
  hover?: (({ target: Target } | { device: Item } | { receiver: Item }) & { ok: boolean; reason: string }) | undefined;
}

/** The drop zone of a device's consumable slot on its card. */
const consumableSlotTarget = (deviceUid: number): string => `consumable:${deviceUid}`;

interface ItemViewModel {
  readonly item: Item;
  readonly uid: string;
  readonly className: string;
  readonly title: string;
  readonly name: string;
  readonly count?: string | undefined;
  readonly picture?: string | undefined;
  readonly style?: string | undefined;
}

interface StorageViewModel {
  readonly target: string;
  readonly width: number;
  readonly height: number;
  readonly items: readonly ItemViewModel[];
  readonly packed?: boolean | undefined;
  readonly list?: boolean | undefined;
}

interface PocketViewModel {
  readonly label: string;
  readonly grid: StorageViewModel;
}

interface SlotViewModel {
  readonly target: string;
  readonly label: string;
  readonly item?: ItemViewModel | undefined;
  readonly pockets?: readonly PocketViewModel[];
  readonly occupied?: string | undefined;
}

/** A container item opened in the surroundings: a bag in a pile, or a rack or locker fitted to a vehicle. */
interface BagViewModel {
  readonly uid: number;
  readonly chosen: boolean;
  readonly selected: boolean;
  readonly label: string;
  readonly pockets: readonly PocketViewModel[];
}

interface PileViewModel {
  readonly label: string;
  readonly grids: readonly StorageViewModel[];
  readonly bags: readonly BagViewModel[];
}

interface FurnitureViewModel {
  readonly charger?: ChargerPanel | undefined;
  readonly powerControl?: PowerControlPanel | undefined;
  readonly cable?: CablePanel | undefined;
  readonly housingFaults: readonly HousingFault[];
  readonly storage: boolean;
  readonly uid: number;
  readonly label: string;
  /** The container's own condition, shown as its blip before the title. */
  readonly condition: ConditionBand;
  readonly searching: boolean;
  readonly targeted: boolean;
  readonly chosen: boolean;
  readonly selected: boolean;
  readonly searchLabel?: string | undefined;
  readonly grids: readonly { readonly label?: string | undefined; readonly grid: StorageViewModel }[];
}

interface VehicleOptionViewModel {
  readonly label: string;
  /** The work's length, already worded. */
  readonly span?: string;
  readonly reason?: string;
  readonly payload: VehicleServiceAction['payload'];
  readonly work?: VehicleServiceAction['work'];
  readonly itemUid?: number;
}

interface VehicleSiteViewModel {
  readonly id: string;
  readonly item?: ItemViewModel | undefined;
  readonly label: string;
  readonly site?: string | undefined;
  readonly condition?: ConditionBand | undefined;
  readonly options: readonly VehicleOptionViewModel[];
  /** The held job's progress line. */
  readonly progress?: string | undefined;
  readonly noPart?: string | undefined;
}

interface VehicleViewModel {
  readonly vehicleId: number;
  readonly label: string;
  readonly sites: readonly VehicleSiteViewModel[];
}

interface OptionViewModel {
  readonly label: string;
  readonly button: boolean;
  readonly time?: string;
  readonly reason?: string;
  readonly target?: Target;
  readonly operation?: WorkOperation;
}

interface AttachmentSlotViewModel {
  readonly id: string;
  readonly label: string;
  readonly occupied?: string;
  readonly attachmentUid?: number;
  readonly consumable?: ConsumableSlotViewModel;
  readonly candidates: readonly { readonly uid: number; readonly name: string; readonly reason?: string }[];
}

/** A device's consumable slot, which takes a dragged consumable. */
interface ConsumableSlotViewModel {
  readonly deviceUid: number;
  /** The name of the consumable the device asks for. */
  readonly label: string;
  /** The fitted consumable, drawn and dragged like any item in an inventory slot. */
  readonly item?: ItemViewModel | undefined;
}

interface DetailsViewModel {
  readonly item?: Item;
  readonly empty: boolean;
  readonly category?: string;
  readonly name?: string;
  readonly condition?: ConditionBand;
  readonly description?: string | undefined;
  readonly lines: readonly string[];
  readonly options: readonly OptionViewModel[];
  /** A fitted vehicle part goes only where its service work takes it. */
  readonly vehicleOptions?: readonly VehicleOptionViewModel[];
  readonly attachmentSlots?: readonly AttachmentSlotViewModel[];
  readonly consumable?: ConsumableSlotViewModel;
  readonly recovery?: RecoveryProjection;
  readonly reservoir?: string;
  readonly pour?: { readonly label: string; readonly receiverUid?: number; readonly reason?: string };
}

const consumableSlotTemplate = (slot: ConsumableSlotViewModel, text: InventoryText): TemplateResult =>
  html`<div class="inv-slot inv-service-target" data-target=${consumableSlotTarget(slot.deviceUid)} data-occupied=${slot.item !== undefined}>
    <span class="inv-slot-label">${slot.label}</span>${slot.item ? itemTemplate(slot.item) : html`<span class="inv-slot-empty">${text.consumableEmpty}</span>`}
  </div>`;

/** Only a tier content marks `warn` gets the warning style (`packages/deadvox/DESIGN.md`, "Bleeding"). */
const bleedingTemplate = (bleeding: BodyRegionViewModel['bleeding']) => {
  if (!bleeding) {
    return nothing;
  }
  return bleeding.warn
    ? html`<span class="inv-body-warning">${bleeding.label}</span>`
    : html`<span>${bleeding.label}</span>`;
};

interface BodyRegionViewModel {
  readonly region: BodyRegion;
  readonly bleeding: Readonly<{ label: string; warn: boolean }> | undefined;
  readonly infection: string;
  readonly damage: string;
}

interface SkillViewModel {
  readonly detail: string | undefined;
  readonly id: string;
  readonly name: string;
  readonly level: number;
  readonly practice: number;
  readonly nextLevelPractice: number;
  readonly progress: number;
}

interface InventoryScreenViewModel {
  readonly body: {
    readonly health: string;
    readonly blood: string;
    readonly shock: string;
    readonly regions: readonly BodyRegionViewModel[];
  };
  readonly skills: readonly SkillViewModel[];
  readonly containerMaxWidthCells?: number | undefined;
  readonly weight: string;
  readonly hands: readonly SlotViewModel[];
  readonly worn: readonly SlotViewModel[];
  readonly piles: readonly PileViewModel[];
  readonly hasFeetPile: boolean;
  readonly feetTarget: string;
  readonly furniture: readonly FurnitureViewModel[];
  readonly vehicleContainers: readonly BagViewModel[];
  readonly vehicle?: VehicleViewModel | undefined;
  readonly details: DetailsViewModel;
}

type InventoryText = ScreenText['inventory'];

/** Names a firearm's slots by mount kind, numbering exported slots in export order among those of the same kind. */
const attachmentSlotLabels = (
  registry: Registry,
  def: ItemDef,
  text: ScreenText['attachmentSlot'],
): ((slotId: string) => string) => {
  const model = def.model === undefined ? undefined : registry.models.get(def.model);
  const counted = new Map<string, number>();
  const exported = new Map(
    (model?.gun?.attachmentSlots ?? []).map(({ id, mount }) => {
      const number = (counted.get(mount) ?? 0) + 1;
      counted.set(mount, number);
      return [id, fillText(text[mount], { number: countText(number) })];
    }),
  );
  const owned = new Map([
    [SLING_SLOT, text.sling],
    [LIGHT_MOUNT_SLOT, text['light-mount']],
  ]);
  return (slotId) => {
    const label = exported.get(slotId) ?? owned.get(slotId);
    if (label === undefined) {
      throw new Error(`Firearm slot ${slotId} has no label`);
    }
    return label;
  };
};

const secs = (text: InventoryText, s: number) => fillText(text.secs, { value: decimalText(s) });
const kg = (text: InventoryText, g: number) => fillText(text.kg, { value: hundredthsText(g / 1000) });
const occupiedHand = (inv: Pick<Inventory, 'hands' | 'registry'>, side: 'right' | 'left'): string | undefined => {
  const other = inv.hands[side === 'right' ? 'left' : 'right'];
  return !inv.hands[side] && other && defOf(inv.registry, other.type).twoHanded
    ? workName(inv.registry, other)
    : undefined;
};

const handContents = (slot: SlotViewModel, text: InventoryText): TemplateResult | typeof nothing => {
  if (slot.item) {
    return itemTemplate(slot.item);
  }
  return slot.occupied
    ? html`<span class="inv-occupied-hand">${fillText(text.reserved, { item: slot.occupied })}</span>`
    : nothing;
};
const optionAction = (option: Option | WorkOption): Pick<OptionViewModel, 'target' | 'operation'> => {
  if ('kind' in option) {
    return option.kind === 'move' ? { target: option.target } : {};
  }
  return { operation: option.operation };
};

const addScrollOffset = (parent: HTMLElement, axis: 'x' | 'y', offset: number): void => {
  if (axis === 'x') {
    parent.scrollLeft += offset;
  } else {
    parent.scrollTop += offset;
  }
};

const scrollItemWithinAncestor = (row: HTMLElement, parent: HTMLElement, axis: 'x' | 'y'): void => {
  const style = parent.ownerDocument.defaultView?.getComputedStyle(parent);
  if (!style) {
    return;
  }
  const overflow = axis === 'x' ? style.overflowX : style.overflowY;
  if (!['auto', 'scroll', 'hidden'].includes(overflow)) {
    return;
  }
  const bounds = parent.getBoundingClientRect();
  const viewportStart = axis === 'x' ? bounds.left + parent.clientLeft : bounds.top + parent.clientTop;
  const viewportSize = axis === 'x' ? parent.clientWidth : parent.clientHeight;
  if (viewportSize <= 0) {
    return;
  }
  const rect = row.getBoundingClientRect();
  const itemStart = axis === 'x' ? rect.left : rect.top;
  const itemEnd = axis === 'x' ? rect.right : rect.bottom;
  if (itemStart < viewportStart) {
    addScrollOffset(parent, axis, itemStart - viewportStart);
  } else if (itemEnd > viewportStart + viewportSize) {
    addScrollOffset(parent, axis, itemEnd - viewportStart - viewportSize);
  }
};

const itemTemplate = (vm: ItemViewModel): TemplateResult => html`
  <div class=${vm.className} data-uid=${vm.uid} title=${vm.title} style=${vm.style ?? ''}>
    ${vm.picture ? html`<img class="inv-item-picture" src=${vm.picture} alt="" draggable="false" />` : nothing}
    <span class="inv-item-name">${vm.name}</span>
    ${vm.count ? html`<span class="inv-item-count">${vm.count}</span>` : nothing}
  </div>
`;

const storageTemplate = (vm: StorageViewModel): TemplateResult => {
  let style = '';
  if (!vm.list) {
    style = vm.packed ? `--inv-grid-max-width: ${vm.width}rem` : `width: ${vm.width}rem; height: ${vm.height}rem`;
  }
  return html`
    <div
      class=${`inv-grid${vm.list ? ' inv-list' : ''}${vm.packed ? ' inv-grid-packed' : ''}`}
      data-target=${vm.target}
      style=${style}
    >
      ${vm.items.map(itemTemplate)}
    </div>
  `;
};

const pocketTemplate = (vm: PocketViewModel): TemplateResult => html`
  <div class="inv-pocket">
    <span class="inv-pocket-label">${vm.label}</span>
    ${storageTemplate(vm.grid)}
  </div>
`;

const bagTemplate = (bag: BagViewModel, chooseTarget: (key: string) => void): TemplateResult => {
  const key = `item:${bag.uid}`;
  return html`
    <div class="inv-around-section inv-around-container${bag.selected ? ' inv-container-selected' : ''}" data-around-section="container" data-put-container=${key}>
      <label class="inv-pile-label"><input type="checkbox" data-put-target=${key} ?data-navigation-selected=${bag.selected} .checked=${bag.chosen} @change=${() => chooseTarget(key)} @keydown=${(
        event: KeyboardEvent,
      ) => {
        if (bag.selected && event.key === 'Enter') {
          event.preventDefault();
          chooseTarget(key);
        }
      }}>${bag.label}</label>
      <div class="inv-pockets">${bag.pockets.map(pocketTemplate)}</div>
    </div>
  `;
};

const optionTemplate = (
  option: OptionViewModel,
  item: Item,
  queue: (item: Item, target?: Target, operation?: WorkOperation) => void,
): TemplateResult =>
  option.button
    ? html`
        <button class="inv-option" type="button" data-work-operation=${option.operation ?? ''} @click=${() => queue(item, option.target, option.operation)}>
          <span>${option.label}</span><span class="inv-time">${option.time}</span>
        </button>
      `
    : html`
        <div class="inv-option inv-option-no" data-work-operation=${option.operation ?? ''}>
          <span>${option.label}</span><span class="inv-reason">${option.reason}</span>
        </div>
      `;

const vehicleOptionTemplate = (
  option: VehicleOptionViewModel,
  dispatch: (payload: ReplayActionPayload) => void,
): TemplateResult =>
  option.reason === undefined
    ? html`
        <button class="inv-option" type="button" data-vehicle-work=${option.work ?? nothing} data-item-uid=${option.itemUid ?? nothing} @click=${() => dispatch(option.payload)}>
          <span>${option.label}</span><span class="inv-time">${option.span ?? nothing}</span>
        </button>
      `
    : html`
        <div class="inv-option inv-option-no" data-vehicle-work=${option.work ?? nothing} data-item-uid=${option.itemUid ?? nothing}>
          <span>${option.label}</span><span class="inv-reason">${option.reason}</span>
        </div>
      `;

const powerControlTemplate = (
  uid: number,
  panel: PowerControlPanel,
  dispatch: (payload: ReplayActionPayload) => void,
): TemplateResult => html`<div class="inv-power-control" data-power-control=${uid}>
  ${panel.status === undefined ? nothing : html`<div>${panel.status}</div>`}
  <button type="button" class="inv-option" @click=${() => dispatch(panel.payload)}>${panel.label}</button>
</div>`;

const cableActionTemplate = (action: CableAction, dispatch: (payload: ReplayActionPayload) => void): TemplateResult =>
  action.reason === undefined
    ? html`<button type="button" class="inv-option" data-cable-action=${action.payload.kind} @click=${() => dispatch(action.payload)}>${action.label}</button>`
    : html`<div class="inv-option inv-option-no" data-cable-action=${action.payload.kind}><span>${action.label}</span><span class="inv-reason">${action.reason}</span></div>`;

const cableTemplate = (
  uid: number,
  panel: CablePanel,
  dispatch: (payload: ReplayActionPayload) => void,
): TemplateResult => html`<div class="inv-cable" data-cable=${uid}>
  ${panel.lines.map((line) => html`<div data-cable-line>${line.label} ${cableActionTemplate(line.takeUp, dispatch)}</div>`)}
  ${panel.actions.map((action) => cableActionTemplate(action, dispatch))}
</div>`;

/** A piece's switch, cables and charger, each worked on its entry. */
const furniturePowerTemplate = (
  furniture: FurnitureViewModel,
  dispatch: (payload: ReplayActionPayload) => void,
): TemplateResult => html`
  ${furniture.powerControl ? powerControlTemplate(furniture.uid, furniture.powerControl, dispatch) : nothing}
  ${furniture.cable ? cableTemplate(furniture.uid, furniture.cable, dispatch) : nothing}
  ${
    furniture.charger
      ? html`<div class="inv-charger" data-charger=${furniture.uid}>
    <div data-charger-status>${furniture.charger.status}</div>
    <div>${furniture.charger.remaining}</div>
    ${furniture.charger.actions.map((action) => html`<button type="button" class="inv-option" data-charger-action=${action.payload.kind} @click=${() => dispatch(action.payload)}>${action.label}</button>`)}
  </div>`
      : nothing
  }`;

const vehicleTemplate = (
  vehicle: VehicleViewModel,
  dispatch: (payload: ReplayActionPayload) => void,
): TemplateResult => html`
  <div class="inv-around-section inv-around-vehicle" data-around-section="vehicle" data-vehicle-id=${vehicle.vehicleId}>
    <div class="inv-pile-label">${vehicle.label}</div>
    ${vehicle.sites.map(
      (site) => html`
        <div class="inv-vehicle-site" data-vehicle-site=${site.id} data-occupied=${site.item !== undefined}>
          ${site.item ? itemTemplate(site.item) : html`<span class="inv-muted">${site.label}</span>`}
          ${site.site ? html`<span class="inv-muted">${site.site}</span>` : nothing}
          ${site.condition ? html`<span class="inv-condition">${conditionMark(site.condition)}</span>` : nothing}
          ${site.progress ? html`<span class="inv-muted" data-vehicle-progress>${site.progress}</span>` : nothing}
          ${site.options.map((option) => vehicleOptionTemplate(option, dispatch))}
          ${site.noPart ? html`<span class="inv-muted">${site.noPart}</span>` : nothing}
        </div>
      `,
    )}
  </div>
`;

const attachmentSlotTemplate = (
  firearm: Item,
  slot: AttachmentSlotViewModel,
  attachmentAction: (payload: ReplayActionPayload) => void,
  text: InventoryText,
): TemplateResult => html`
  <div class="inv-line" data-attachment-slot=${slot.id} data-occupied=${slot.attachmentUid !== undefined}>
    <span>${fillText(text.slot, { slot: slot.label, item: slot.occupied ?? text.open })}</span>
    ${
      slot.attachmentUid === undefined
        ? slot.candidates.map((candidate) =>
            candidate.reason === undefined
              ? html`<button class="inv-option" type="button" @click=${() => attachmentAction({ kind: 'firearm.attachment.fit', firearmUid: firearm.uid, slotId: slot.id, attachmentUid: candidate.uid })}>${fillText(text.fit, { item: candidate.name })}</button>`
              : html`<div class="inv-option inv-option-no" data-refused><span>${fillText(text.fit, { item: candidate.name })}</span><span class="inv-reason">${candidate.reason}</span></div>`,
          )
        : html`<button class="inv-option" type="button" @click=${() => attachmentAction({ kind: 'firearm.attachment.remove', firearmUid: firearm.uid, slotId: slot.id })}>${text.remove}</button>`
    }
  </div>
  ${slot.consumable === undefined ? nothing : consumableSlotTemplate(slot.consumable, text)}
`;

const recoveryTemplate = (
  recovery: RecoveryProjection,
  change: (choices: RecoveryChoices) => void,
  text: InventoryText,
): TemplateResult =>
  html`<div class="inv-recovery">${recovery.liquids.map((amount) => {
    const receiver = recovery.choices.receivers?.find(({ liquid }) => liquid === amount.liquid)?.uid;
    const vessels = recovery.vessels.filter(({ liquid }) => liquid === amount.liquid);
    return html`<div class="inv-line" data-recovery-liquid=${amount.liquid}>
    <span>${fillText(text.recoveryAmount, { liquid: amount.name, volume: volumeText(amount.volumeMicrolitres / 1000) })}</span>
    ${comboBox({
      label: fillText(text.recoveryReceiver, { liquid: amount.name }),
      emptyLabel: text.recoveryNoMatches,
      options: [
        { value: '', label: text.recoverySpillAll },
        ...vessels.map(({ uid, name }) => ({ value: String(uid), label: name })),
        ...(receiver !== undefined && !vessels.some(({ uid }) => uid === receiver)
          ? [{ value: String(receiver), label: text.recoveryUnavailable }]
          : []),
      ],
      value: receiver === undefined ? '' : String(receiver),
      choose: (value) =>
        change({
          ...recovery.choices,
          receivers: [
            ...(recovery.choices.receivers ?? []).filter(({ liquid }) => liquid !== amount.liquid),
            ...(value ? [{ liquid: amount.liquid, uid: Number(value) }] : []),
          ],
        }),
    })}
  </div>`;
  })}</div>`;

const detailsTemplate = (
  vm: DetailsViewModel,
  {
    queue,
    attachmentAction,
    changeRecovery,
  }: {
    queue: (item: Item, target?: Target, operation?: WorkOperation) => void;
    attachmentAction: (payload: ReplayActionPayload) => void;
    changeRecovery: (choices: RecoveryChoices) => void;
  },
  text: InventoryText,
): TemplateResult => {
  if (vm.empty) {
    return html`<aside class="inv-details" data-pane="details" data-selected-uid=""><p class="inv-muted">${text.noSelection}</p></aside>`;
  }
  const item = vm.item!;
  return html`
    <aside class="inv-details" data-pane="details" data-selected-uid=${item.uid}>
      <div class="inv-kicker">${vm.category}</div>
      <h3>${vm.name}</h3>
      <div class="inv-condition">${vm.condition ? conditionMark(vm.condition, vm.condition.word) : nothing}</div>
      ${vm.description ? html`<p class="inv-muted">${vm.description}</p>` : nothing}
      <div class="inv-kicker">${text.inspect}</div>
      ${vm.lines.map((line) => html`<div class="inv-line">${line}</div>`)}
      ${vm.consumable ? consumableSlotTemplate(vm.consumable, text) : nothing}
      ${vm.reservoir ? html`<div class="inv-line inv-service-target" data-target=${`reservoir:${item.uid}`}>${vm.reservoir}</div>` : nothing}
      ${vm.pour ? html`<button class="inv-pour" ?disabled=${vm.pour.reason !== undefined || vm.pour.receiverUid === undefined} title=${vm.pour.reason ?? ''} @click=${() => attachmentAction({ kind: 'liquid.pour', sourceUid: item.uid, receiverUid: vm.pour!.receiverUid! })}>${vm.pour.label}</button>` : nothing}
      ${vm.recovery ? recoveryTemplate(vm.recovery, changeRecovery, text) : nothing}
      <div class="inv-kicker">${text.whereItCanGo}</div>
      ${
        vm.vehicleOptions
          ? vm.vehicleOptions.map((option) => vehicleOptionTemplate(option, attachmentAction))
          : vm.options.map((option) => optionTemplate(option, item, queue))
      }
      ${
        vm.attachmentSlots?.length
          ? html`<div class="inv-kicker">${text.firearmSlots}</div>${vm.attachmentSlots.map((slot) => attachmentSlotTemplate(item, slot, attachmentAction, text))}`
          : nothing
      }
    </aside>
  `;
};

/** Steps through "when rested" (undefined) and the 24 hours of the day, wrapping both ways. */
const stepWakeGameHour = (gameHour: number | undefined, step: 1 | -1): number | undefined => {
  const next = ((gameHour === undefined ? 0 : gameHour + 1) + step + 25) % 25;
  return next === 0 ? undefined : next - 1;
};

const wakeLabel = (gameHour: number | undefined, text: InventoryText): string =>
  gameHour === undefined ? text.whenRested : `${countText(gameHour).padStart(2, '0')}:00`;

interface InventoryStatusViewModel {
  readonly needs: string;
  readonly wakeAt?: string | undefined;
}

const wakeTemplate = (
  wakeAt: string | undefined,
  text: InventoryText,
  stepWake: (step: 1 | -1) => void,
): TemplateResult | typeof nothing =>
  wakeAt === undefined
    ? nothing
    : html`
      <div class="inv-option" role="group" aria-label=${text.wakeAt}>
        <span>${text.wakeAt}</span>
        <span class="inv-wake-step">
          <button class="inv-option" type="button" data-action="wake-earlier" aria-label=${text.earlier} @click=${() => stepWake(-1)}>−</button>
          <span class="inv-time" data-wake-at>${wakeAt}</span>
          <button class="inv-option" type="button" data-action="wake-later" aria-label=${text.later} @click=${() => stepWake(1)}>+</button>
        </span>
      </div>
    `;

const furnitureBodyTemplate = (
  furniture: FurnitureViewModel,
  search: (uid: number) => void,
  text: InventoryText,
  keys: KeyLabels,
): TemplateResult | TemplateResult[] => {
  if (furniture.searching) {
    return html`<p class="inv-muted">${text.searching}</p>`;
  }
  if (furniture.searchLabel) {
    return html`<button class="inv-option" type="button" data-action="furniture.search" @click=${() => search(furniture.uid)}><span>${fillHint(text.searchIt, { key: keyCap(keys, 'inventory.search') })}</span><span class="inv-time">${furniture.searchLabel}</span></button>`;
  }
  return furniture.grids.map(
    (pocket) => html`
      ${pocket.label ? html`<span class="inv-pocket-label">${pocket.label}</span>` : nothing}
      ${storageTemplate(pocket.grid)}
    `,
  );
};

const inventoryTemplate = (
  vm: InventoryScreenViewModel,
  {
    tab,
    worldOperation,
    splitRatio,
    text,
    keys,
  }: {
    tab: InventoryTab;
    worldOperation: WorldOperation | undefined;
    splitRatio: number;
    text: InventoryText;
    keys: BindingRegistry;
  },
  selectTab: (tab: InventoryTab) => void,
  {
    find,
    queue,
    search,
    chooseTarget,
    attachmentAction,
    changeRecovery,
    wait,
  }: {
    find: { query: string; change: (query: string) => void; field: (field: HTMLInputElement | undefined) => void };
    queue: (item: Item, target?: Target, operation?: WorkOperation) => void;
    search: (uid: number) => void;
    chooseTarget: (key: string) => void;
    attachmentAction: (payload: ReplayActionPayload) => void;
    changeRecovery: (choices: RecoveryChoices) => void;
    wait: () => void;
  },
): TemplateResult => html`
  <header class="inv-head">
    <div class="inv-title"><h2>${factDetail(text.heading, text.headingFact)}</h2><span class="inv-weight">${fillText(text.carrying, { weight: vm.weight })}</span></div>
    <nav class="inv-tabs" aria-label=${text.tabsLabel}>
      ${(['items', 'skills', 'crafting', 'actions', ...(worldOperation ? ['repair' as const] : [])] as const).map(
        (name) => html`
        <button type="button" class="inv-tab" data-tab=${name} aria-selected=${tab === name} @click=${() => selectTab(name)}>
          ${({ items: text.tabItems, skills: text.tabSkills, crafting: text.tabCrafting, actions: text.tabActions, repair: worldOperation === 'take_apart' ? text.tabTakeApart : text.tabRepair } satisfies Record<InventoryTab, string>)[name]}
        </button>
      `,
      )}
    </nav>
    <div class="inv-needs" aria-label=${text.needsLabel}></div>
    <details class="inv-help">
      <summary>${text.controls}</summary>
      <span>${['inventory.control-previous', 'inventory.control-next', 'inventory.control-activate', 'inventory.find', 'inventory.hands', 'inventory.wear', 'inventory.drop', 'inventory.best-pocket', 'inventory.rotate', 'inventory.view-item', 'inventory.search', 'inventory.take', 'inventory.activate', 'inventory.put-target', 'handling.stop', 'ui.inventory-toggle'].map((id) => fillHint(text.controlLine, { key: keyCap(keys, id), action: keys.binding(id)!.description })).flatMap((line, i) => (i === 0 ? [line] : [' · ', line]))} · ${fillHint(text.assignQuickbar, { keys: html`${Array.from({ length: 5 }, (_, i) => keyCap(keys, `quickbar.assign.${i + 1}`)).flatMap((cap, i) => (i === 0 ? [cap] : [' / ', cap]))}` })}</span>
    </details>
  </header>
  <div
    class="inv-body"
    data-tab-panel="items"
    style=${[
      `--inv-you-fr: ${splitFactors(splitRatio).you}`,
      `--inv-around-fr: ${splitFactors(splitRatio).around}`,
      vm.containerMaxWidthCells === undefined
        ? ''
        : `--inv-around-container-width-cap: ${vm.containerMaxWidthCells * CELL_REM}rem`,
    ]
      .filter(Boolean)
      .join('; ')}
    ?hidden=${tab !== 'items'}
  >
    <section class="inv-pane" data-pane="you">
      ${findField({
        query: find.query,
        change: find.change,
        label: text.findLabel,
        placeholder: text.find,
        list: true,
        field: find.field,
        className: 'inv-find',
      })}
      <h3>${text.you}</h3>
      <div class="inv-hands">
        ${vm.hands.map(
          (slot) => html`
          <div class="inv-slot" data-target=${slot.target}>
            <span class="inv-slot-label">${slot.label}</span>${handContents(slot, text)}
          </div>
        `,
        )}
      </div>
      ${vm.worn.map(
        (slot) => html`
        <div class="inv-worn">
          <div class="inv-slot inv-slot-worn" data-target=${slot.target}>
            <span class="inv-slot-label">${slot.label}</span>${slot.item ? itemTemplate(slot.item) : nothing}
          </div>
          ${slot.pockets?.length ? html`<div class="inv-pockets">${slot.pockets.map(pocketTemplate)}</div>` : nothing}
        </div>
      `,
      )}
    </section>
    <div
      class="inv-splitter"
      data-inventory-splitter
      role="separator"
      aria-label=${text.splitterLabel}
      aria-orientation="vertical"
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow=${countText(splitRatio * 100)}
    ></div>
    <section class="inv-pane" data-pane="around">
      <h3>${text.around}</h3>
      <div class="inv-around-sections">
        ${vm.piles.map(
          (pile) => html`
          <div class="inv-around-section inv-around-floor" data-around-section="floor">
            <div class="inv-pile-label">${pile.label}</div>
            ${pile.grids.map(storageTemplate)}
          </div>
          ${pile.bags.map((bag) => bagTemplate(bag, chooseTarget))}
        `,
        )}
        ${
          vm.hasFeetPile
            ? nothing
            : html`
          <div class="inv-around-section inv-around-floor" data-around-section="floor">
            <div class="inv-pile-label">${text.atFeet}</div>${storageTemplate({ target: `pile:${vm.feetTarget}`, width: EMPTY_DROP_GRID.w * CELL_REM, height: EMPTY_DROP_GRID.h * CELL_REM, items: [] })}
          </div>
        `
        }
        ${vm.furniture.map(
          (furniture) => html`
          <div class="inv-around-section inv-around-container inv-pile${furniture.targeted ? ' inv-target' : ''}${furniture.selected ? ' inv-container-selected' : ''}" data-around-section="container" data-put-container=${furniture.storage ? `furniture:${furniture.uid}` : nothing} data-entity-uid=${furniture.uid} data-target=${furniture.targeted ? 'true' : 'false'}>
            <label class="inv-pile-label">${
              furniture.storage
                ? html`<input type="checkbox" data-put-target=${`furniture:${furniture.uid}`}  ?data-navigation-selected=${furniture.selected} .checked=${furniture.chosen} @change=${() => chooseTarget(`furniture:${furniture.uid}`)} @keydown=${(
                    event: KeyboardEvent,
                  ) => {
                    if (furniture.selected && event.key === 'Enter') {
                      event.preventDefault();
                      chooseTarget(`furniture:${furniture.uid}`);
                    }
                  }}>`
                : nothing
            }${conditionMark(furniture.condition)}${furniture.label}</label>
            ${furnitureBodyTemplate(furniture, search, text, keys)}
            ${furniture.housingFaults.map((fault) => html`<div data-housing-fault=${fault.slot}><span>${fault.name}</span> ${fault.detail ? factDetail(fault.label, fault.detail) : fault.label}</div>`)}
            ${furniturePowerTemplate(furniture, attachmentAction)}
          </div>
        `,
        )}
        ${vm.vehicleContainers.map((bag) => bagTemplate(bag, chooseTarget))}
        ${vm.vehicle ? vehicleTemplate(vm.vehicle, attachmentAction) : nothing}
      </div>
    </section>
    ${detailsTemplate(vm.details, { queue, attachmentAction, changeRecovery }, text)}
  </div>
  <div class="inv-body inv-skills" data-tab-panel="skills" ?hidden=${tab !== 'skills'}>
    <section class="inv-pane inv-body-panel" data-pane="body">
      <h3>${text.body}</h3>
      <div class="inv-body-vitals">${fillText(text.vitals, { health: vm.body.health, blood: vm.body.blood, shock: vm.body.shock })}</div>
      ${vm.body.regions.map(
        (region) => html`
        <div class="inv-body-region" data-body-region=${region.region}>
          <span class="inv-body-region-name">${bodyRegionLabel(region.region)}</span>
          <span>${fillText(text.regionDamage, { damage: region.damage })}</span>
          ${bleedingTemplate(region.bleeding)}
          ${region.infection !== 'none' && region.infection !== 'resolved' ? html`<span class="inv-body-warning">${fillText(text.infection, { infection: region.infection })}</span>` : nothing}
        </div>
      `,
      )}
    </section>
    <section class="inv-pane inv-skill-list" aria-label=${text.skillsHeading}>
      <h3>${text.skillsHeading}</h3>
      ${vm.skills.map(
        (skill) => html`
        <div class="inv-skill" data-skill=${skill.id} data-level=${skill.level}>
          <div class="inv-skill-heading"><strong>${skill.detail ? factDetail(skill.name, skill.detail) : skill.name}</strong><span>${fillText(text.level, { level: countText(skill.level) })}</span></div>
          <div class="inv-skill-practice">${
            Number.isFinite(skill.nextLevelPractice)
              ? fillText(text.practice, {
                  practice: decimalText(skill.practice),
                  next: countText(skill.nextLevelPractice),
                })
              : fillText(text.practiceMax, { practice: decimalText(skill.practice) })
          }</div>
          ${
            Number.isFinite(skill.nextLevelPractice)
              ? html`
            <div class="inv-skill-progress" role="progressbar" aria-label=${fillText(text.skillProgress, { skill: skill.name })} aria-valuemin="0" aria-valuemax=${countText(skill.nextLevelPractice)} aria-valuenow=${decimalText(skill.practice)}>
              <span style=${`width:${skill.progress}%`}></span>
            </div>
          `
              : nothing
          }
        </div>
      `,
      )}
    </section>
  </div>
  <div class="inv-body inv-actions" data-tab-panel="actions" ?hidden=${tab !== 'actions'}>
    <section class="inv-pane inv-body-panel" aria-label=${text.actionsHeading}>
      <h3>${text.actionsHeading}</h3>
      <button class="inv-option" type="button" data-action="wait" @click=${wait}>${text.wait}</button>
      <div class="inv-wake"></div>
    </section>
  </div>
  <footer class="inv-queue"></footer>
  <div class="inv-gutter-probe" aria-hidden="true"></div>
  <div class="inv-viewer-host"></div>
`;

const queueTemplate = (
  queue: Pick<HandlingQueue, 'jobs' | 'busy' | 'remaining'>,
  text: InventoryText,
  keys: KeyLabels,
): TemplateResult => {
  const rows = queue.jobs.map((job, i) => ({
    n: countText(i + 1),
    label: job.label,
    percent: Math.round((job.elapsed / Math.max(job.duration, 1e-6)) * 100),
    duration: secs(text, job.duration),
  }));
  return html`
    <div class="inv-queue-title">
      <strong>${factDetail(text.doingNext, text.doingNextFact)}</strong>
      <span class="inv-muted">${queue.busy ? fillHint(text.queueLeft, { span: secs(text, queue.remaining), key: keyCap(keys, 'handling.stop') }) : text.nothingQueued}</span>
    </div>
    ${rows.map(
      (row) => html`
        <div class="inv-job">
          <span class="inv-job-n">${row.n}</span><span class="inv-job-label">${row.label}</span>
          <span class="inv-bar"><span class="inv-bar-fill" style=${`width: ${row.percent}%`}></span></span>
          <span class="inv-time">${row.duration}</span>
        </div>
      `,
    )}
  `;
};

/** The You-pane share the side-by-side Items columns allow, as fractions of the width they share. */
interface SplitBounds {
  readonly availableWidth: number;
  readonly min: number;
  readonly max: number;
}

/** Undefined while the Items columns stack or are hidden, when the split doesn't apply. */
const splitBounds = (body: HTMLElement): SplitBounds | undefined => {
  const splitter = body.querySelector<HTMLElement>('[data-inventory-splitter]');
  const you = body.querySelector<HTMLElement>('[data-pane="you"]');
  const details = body.querySelector<HTMLElement>('[data-pane="details"]');
  const around = body.querySelector<HTMLElement>('[data-pane="around"]');
  if (!(splitter && you && details && around && splitter.offsetWidth > 0)) {
    return;
  }
  const availableWidth = Math.max(1, body.clientWidth - splitter.offsetWidth - details.offsetWidth);
  // Each side pane's min-width is its grid column's floor, so the clamp and the CSS can't disagree.
  const floor = (pane: HTMLElement): number => Number.parseFloat(getComputedStyle(pane).minWidth) || 0;
  const min = Math.min(1, floor(you) / availableWidth);
  return { availableWidth, min, max: Math.max(min, 1 - floor(around) / availableWidth) };
};

const clampSplit = (ratio: number, bounds: SplitBounds): number => Math.max(bounds.min, Math.min(bounds.max, ratio));

/**
 * The side tracks' fr factors for a split, scaled so the smaller is 1. When one side sits at its floor, CSS Grid
 * gives the other track only its factor times the rest (a factor sum below 1 counts as 1), so a factor below 1
 * would leave an empty band and pull the split away from where the player put it.
 */
const splitFactors = (ratio: number): { readonly you: string; readonly around: string } => {
  const smaller = Math.max(Math.min(ratio, 1 - ratio), 0.01);
  return { you: `${ratio / smaller}fr`, around: `${(1 - ratio) / smaller}fr` };
};

/**
 * The width a stable scroll gutter takes here (0 for overlay scrollbars), which no CSS value reports, so the
 * layout floors can reserve exactly one per gutter. The probe has a stable gutter like the panes, not
 * `overflow: scroll`: a browser can hide scrollbars yet still reserve a stable gutter. Undefined while hidden.
 */
/** What the opened vehicle section draws from; refusals change with reach and tools, not only with the build. */
const openedVehicleKey = (opened: ReturnType<NonNullable<ScreenHooks['openedVehicle']>>): string =>
  opened
    ? `${opened.view.vehicleId}@${opened.distanceMetres.toFixed(1)}:${opened.view.sites
        .map(
          (site) =>
            `${site.id}=${site.item?.uid ?? ''}/${site.condition?.word ?? ''}/${site.actions
              .map((action) => `${JSON.stringify(action.payload)}${action.refusal ?? ''}`)
              .join(',')}`,
        )
        .join(';')}`
    : '';

const vehicleOptionViewModel = (action: VehicleServiceAction, text: InventoryText): VehicleOptionViewModel => {
  const { label, payload, work, itemUid, refusal, durationSimSeconds } = action;
  const shared = { label, payload, ...(work ? { work } : {}), ...(itemUid === undefined ? {} : { itemUid }) };
  if (refusal !== undefined) {
    return { ...shared, reason: refusal.toLowerCase() };
  }
  return { ...shared, ...(durationSimSeconds === undefined ? {} : { span: secs(text, durationSimSeconds) }) };
};

const scrollbarWidth = (root: HTMLElement): number | undefined => {
  const probe = root.querySelector<HTMLElement>('.inv-gutter-probe');
  return probe && probe.offsetWidth > 0 ? probe.offsetWidth - probe.clientWidth : undefined;
};

export class InventoryScreen {
  selected: Item | undefined;
  /** The container keyboard puts go to; not kept across a reload of the screen. */
  private targetKey: string | undefined;
  private currentContainer: string | undefined;
  /** The container Q/E selected, which shares its Put-target checkbox's native activation. */
  private selectedContainer: string | undefined;
  private readonly gestures: PressHoldInput<string>;
  private readonly pressedItems = new Map<string, Item | undefined>();
  private actionUsesPressedItem = false;
  private pressedItem: Item | undefined;
  private readonly root: HTMLElement;
  private readonly dragRoot: HTMLElement;
  private readonly inv: Pick<
    Inventory,
    | 'canReachCell'
    | 'cellRepair'
    | 'rubble'
    | 'canReachEntity'
    | 'carried'
    | 'carriedWeight'
    | 'character'
    | 'dropCount'
    | 'entities'
    | 'hands'
    | 'itemByUid'
    | 'landing'
    | 'locate'
    | 'name'
    | 'plan'
    | 'planAdd'
    | 'planBatch'
    | 'registry'
    | 'scaleHandlingTime'
    | 'targetState'
    | 'vehicles'
    | 'version'
    | 'worn'
  >;
  /** The controlled character's queue, read when drawn: a new character after death brings its own. */
  private readonly queue: () => Pick<HandlingQueue, 'jobs' | 'busy' | 'remaining'>;
  private readonly hooks: ScreenHooks;
  private readonly bindings: BindingRegistry;
  private readonly tabs = new InventoryTabState();
  /** The pinned world-work target: Repair, Take apart or Continue of one chosen piece; Continue also pins its job. */
  private world: { uid: number; operation: WorldOperation; workUid?: number; site?: string | undefined } | undefined;
  private cellWorld: import('./cellWork.ts').CellWorldWork | undefined;

  get cellWork(): import('./cellWork.ts').CellWorldWork | undefined {
    return this.cellWorld;
  }

  openCellWork(cell: [number, number, number], operation: 'repair' | 'take_apart'): void {
    const identity = operation === 'repair' ? this.inv.cellRepair?.state(cell) : this.inv.rubble?.review(cell);
    if (!identity) {
      return;
    }
    this.world = undefined;
    this.cellWorld = { cell: [...cell], block: identity.block, epoch: identity.epoch, operation };
    this.drawn = '';
    this.openOnTab('repair');
  }
  private readonly byUid = new Map<number, Item>();
  private readonly entityByUid = new Map<number, BlockEntity>();
  /** The opened vehicle's service options for each fitted part, for that part's details. */
  private readonly vehicleOptionsByUid = new Map<number, readonly VehicleOptionViewModel[]>();
  private recoveryUid: number | undefined;
  private recoveryChoices: Pick<RecoveryChoices, 'receivers' | 'recoveryOperation'> = {};
  /** Q/E visits items and each container, but not a container's checkbox separately. */
  private order: Item[] = [];
  private drawn = '';
  private needsDrawn = '';
  private wakeDrawn = '';
  private revealedSelectionUid: number | undefined;
  private inspectedUid: number | undefined;
  /** The player's chosen split; a narrow window clamps only what it applies, so widening restores the choice. */
  private splitRatio = 0.5;
  private splitDrag: { startX: number; startRatio: number; bounds: SplitBounds } | undefined;
  private drag: Drag | undefined;
  /** What the player typed into the find field; items it doesn't match are dimmed, not hidden. */
  private findQuery = '';
  private matchSelectionToFind = false;
  private readonly viewer: ItemViewer;
  private readonly itemFind: FindActions;
  private itemFindField: HTMLInputElement | undefined;

  constructor(
    root: HTMLElement,
    inv: Pick<
      Inventory,
      | 'canReachCell'
      | 'cellRepair'
      | 'rubble'
      | 'canReachEntity'
      | 'carried'
      | 'carriedWeight'
      | 'character'
      | 'dropCount'
      | 'entities'
      | 'hands'
      | 'itemByUid'
      | 'landing'
      | 'locate'
      | 'name'
      | 'plan'
      | 'planAdd'
      | 'planBatch'
      | 'registry'
      | 'scaleHandlingTime'
      | 'targetState'
      | 'vehicles'
      | 'version'
      | 'worn'
    >,
    queue: () => Pick<HandlingQueue, 'jobs' | 'busy' | 'remaining'>,
    hooks: ScreenHooks,
  ) {
    const { bindings } = hooks;
    this.root = root;
    this.dragRoot = root.ownerDocument.querySelector<HTMLElement>('#inventory-drag-root')!;
    this.inv = inv;
    this.queue = queue;
    this.hooks = hooks;
    this.bindings = bindings;
    this.itemFind = {
      focus: () => this.itemFindField?.focus(),
      clear: () => {
        this.findQuery = '';
        this.drawn = '';
        this.update();
      },
    };
    this.gestures = new PressHoldInput({
      holdRealMs: () => reachTuning(this.inv.registry).keyHoldRealSeconds * 1000,
      tap: (action) => this.runPressedAction(action, action),
      hold: (action) => {
        const command = bindings.binding(action)?.commands.find(({ kind }) => kind === 'hold');
        if (command) {
          this.runPressedAction(command.id, action);
        }
      },
    });
    this.viewer = new ItemViewer(
      () => root.querySelector<HTMLElement>('.inv-viewer-host'),
      () => this.hooks.itemView,
      () => claimed(inv.registry.graphics, 'graphics')!.itemViewer,
      { closeText: () => this.text().viewerClose, bindings },
    );
    root.addEventListener('pointerdown', (e) => this.pointerDown(e));
    root.addEventListener('dblclick', (e) => {
      if (e.button !== 0) {
        return;
      }
      const node = (e.target as Element).closest<HTMLElement>('[data-uid]');
      const item = node && this.byUid.get(Number(node.dataset.uid));
      if (item && this.viewer.viewedUid === undefined) {
        this.endDrag();
        this.report(
          this.hooks.actionRefusal?.() ??
            this.hooks.dispatch({
              kind: 'inventory.wield-or-pocket',
              itemUid: item.uid,
              feet: this.hooks.feet(),
            }),
        );
      }
    });
    // A middle press would otherwise start the browser's autoscroll while the pointer is free.
    root.addEventListener('mousedown', (e) => {
      if (e.button !== 0 && isViewItemPress(this.bindings, e)) {
        e.preventDefault();
      }
    });
    globalThis.addEventListener('resize', () => this.syncSplitterToLayout());
    globalThis.addEventListener('pointermove', (e) => this.pointerMove(e));
    globalThis.addEventListener('pointerup', (e) => this.pointerUp(e));
  }

  get isOpen(): boolean {
    return this.tabs.isOpen;
  }

  get activeTab(): InventoryTab {
    return this.tabs.active;
  }

  /** The listed items in keyboard selection order, for browser stages that pick a row to step to. */
  get listedItems(): readonly Item[] {
    return this.order;
  }

  /** The pinned world-work target and operation, while its piece, and for Continue the same job, still exists. */
  get worldWork(): { target: BlockEntity; operation: WorldOperation; site?: string | undefined } | undefined {
    const target = this.world && this.inv.entities.byUid(this.world.uid);
    if (!(target && this.world) || (this.world.operation === 'continue' && target.work?.uid !== this.world.workUid)) {
      return undefined;
    }
    return { target, operation: this.world.operation, site: this.world.site };
  }

  get repairTarget(): BlockEntity | undefined {
    return this.worldWork?.target;
  }

  /** Shows an item's ordinary details on the Items tab, whether or not a list there holds it. */
  showDetails(itemUid: number): void {
    const item = this.inv.itemByUid(itemUid);
    if (!item) {
      return;
    }
    this.selected = item;
    this.selectedContainer = undefined;
    this.selectTab('items');
  }

  /** Pins the Work on review to a piece, opened at the named one of its sites if there is one. */
  openWorldWork(uid: number, operation: WorldOperation, site?: string): void {
    const target = this.inv.entities.byUid(uid);
    const workUid = operation === 'continue' ? target?.work?.uid : undefined;
    if (!target || (operation === 'continue' && workUid === undefined)) {
      return;
    }
    this.cellWorld = undefined;
    this.world = { uid, operation, site, ...(workUid === undefined ? {} : { workUid }) };
    this.drawn = '';
    this.openOnTab('repair');
  }

  open(): void {
    this.tabs.open();
    this.root.hidden = false;
    this.root.dataset.tab = this.tabs.active;
    document.body.classList.add('inventory-open');
    this.syncTabClass();
    this.drawn = '';
    this.update();
  }

  close(): void {
    // A field left focused inside the hidden screen would still take the next keys as text, so play's keys would
    // be refused until the browser moved focus off it, if it ever does.
    const focused = document.activeElement;
    if (
      focused instanceof HTMLElement &&
      (this.root.contains(focused) || this.hooks.reviewControls?.().contains(focused))
    ) {
      focused.blur();
    }
    this.cancelInput();
    this.targetKey = undefined;
    this.currentContainer = undefined;
    this.selectedContainer = undefined;
    this.tabs.close();
    this.world = undefined;
    this.cellWorld = undefined;
    this.revealedSelectionUid = undefined;
    this.inspectedUid = undefined;
    this.findQuery = '';
    this.root.hidden = true;
    document.body.classList.remove('inventory-open', 'inventory-tab-crafting', 'inventory-tab-repair');
    this.splitDrag = undefined;
    this.endDrag();
    this.viewer.close();
  }

  /** The item the viewer shows, or undefined while it is closed. */
  get viewedUid(): number | undefined {
    return this.viewer.viewedUid;
  }

  private viewItem(item: Item): void {
    this.endDrag();
    this.viewer.open(item, workName(this.inv.registry, item));
  }

  openOnTab(tab: InventoryTab): void {
    if (!this.isOpen) {
      this.open();
    }
    this.selectTab(tab);
  }

  selectTab(tab: InventoryTab): void {
    if (tab === 'repair' && !this.repairTarget && !this.cellWorld) {
      return;
    }
    this.cancelInput();
    this.tabs.select(tab);
    this.root.dataset.tab = tab;
    this.syncTabClass();
    this.drawn = '';
    this.update();
  }

  private syncTabClass(): void {
    document.body.classList.toggle('inventory-tab-crafting', this.tabs.active === 'crafting');
    document.body.classList.toggle('inventory-tab-repair', this.tabs.active === 'repair');
  }

  /** What a piece's switch, supply and cable lines show, so a change to any redraws the screen. */
  private powerControlSignature(
    entity: BlockEntity,
    cablePanel: ((entity: BlockEntity) => CablePanel | undefined) | undefined,
  ): string {
    const panel = this.hooks.powerControl?.(entity);
    const cable = cablePanel?.(entity);
    const cables = cable
      ? [
          ...cable.lines.map(({ label, takeUp }) => `${label}:${takeUp.reason ?? ''}`),
          ...cable.actions.map(({ label, reason }) => `${label}:${reason ?? ''}`),
        ]
      : [];
    return `${panel ? `${panel.label}|${panel.status ?? ''}` : ''}|${cables.join('|')}`;
  }

  private cellTargetLost(): boolean {
    const cell = this.cellWorld;
    const identity =
      cell &&
      (cell.operation === 'repair' ? this.inv.cellRepair?.state(cell.cell) : this.inv.rubble?.review(cell.cell));
    return (
      cell !== undefined &&
      (!identity || identity.block !== cell.block || identity.epoch !== cell.epoch || !this.inv.canReachCell(cell.cell))
    );
  }

  /** Redraws when something changed; call every frame while open. */
  update(at = performance.now()): void {
    if (!this.isOpen) {
      return;
    }
    const { repairTarget } = this;
    if (
      this.cellTargetLost() ||
      (this.world !== undefined && !(repairTarget && this.inv.canReachEntity(repairTarget)))
    ) {
      this.world = undefined;
      this.cellWorld = undefined;
      if (this.tabs.active === 'repair') {
        this.tabs.select('items');
        this.root.dataset.tab = this.tabs.active;
        this.syncTabClass();
      }
      this.drawn = '';
    }
    if (this.hooks.actionRefusal?.()) {
      this.cancelInput();
    } else {
      this.gestures.update(at);
    }
    const piles = this.hooks
      .nearby()
      .map((p) => p.pos.join(','))
      .join(';');
    const cablePanel = this.hooks.cablePanels?.();
    const containers = this.hooks
      .containers()
      .map(
        (entity) =>
          `${entity.uid}:${entity.searched ? 1 : 0}:${this.hooks.searching(entity) ? 1 : 0}:${conditionBand(this.inv.registry, this.inv.entities.conditionOf(entity)).from}:${this.powerControlSignature(entity, cablePanel)}`,
      )
      .join(',');
    const view = this.hooks.reach();
    const vehicleContainers = `${this.inv.vehicles.revision}:${view.vehicleContainers.map(({ item }) => item.uid).join(',')}`;
    const bodyKey = JSON.stringify(this.bodyViewModel());
    const character = this.hooks.character();
    const characterKey = JSON.stringify({ skills: character.skills, practice: character.practice });
    const key = `${openedVehicleKey(this.hooks.openedVehicle?.())}|${this.hooks.chargerRevision?.()}|${this.hooks.pictures?.version}|${this.findQuery}|${this.bindings.revision}|${this.inv.version}|${this.inv.entities.version}|${this.selected?.uid}|${this.drag ? `card${this.drag.card?.uid}` : ''}|${this.targetKey}|${piles}|${containers}|${vehicleContainers}|${view.origin.join(',')}|${bodyKey}|${characterKey}`;
    if (key !== this.drawn) {
      this.drawn = key;
      this.render();
    }
    this.renderStatus();
    this.renderQueue();
  }

  private refuseUnconsciousAction(action: string): boolean {
    const refusal = this.hooks.actionRefusal?.();
    if (
      !(
        refusal &&
        ((action.startsWith('inventory.') && action !== 'inventory.find') ||
          action.startsWith('quickbar.assign.') ||
          action === 'handling.stop')
      )
    ) {
      return false;
    }
    this.refuse(refusal);
    return true;
  }

  private rotateDraggedItem(action: string): boolean {
    if (!this.drag?.moved || action !== 'inventory.rotate') {
      return false;
    }
    this.drag.rotated = !this.drag.rotated;
    const halfCell = cellPx(this.root) / 2;
    this.drag.grab = [halfCell, halfCell];
    this.renderDrag();
    return true;
  }

  private quickbarDigit(action: string): number | undefined {
    return action.startsWith('quickbar.assign.') ? Number(action.slice('quickbar.assign.'.length)) - 1 : undefined;
  }

  /** The viewer covers the items, so their keys wait until it closes; its own binding closes it. */
  private viewerHoldsAction(action: string): boolean {
    if (
      this.viewer.viewedUid === undefined ||
      !(action.startsWith('inventory.') || this.quickbarDigit(action) !== undefined)
    ) {
      return false;
    }
    if (action === 'inventory.view-item') {
      this.viewer.close();
    }
    return true;
  }

  cancelInput(): void {
    this.gestures.cancel();
    this.pressedItems.clear();
  }

  private runPressedAction(action: string, pressedAction: string): void {
    this.actionUsesPressedItem = true;
    this.pressedItem = this.pressedItems.get(pressedAction);
    try {
      this.onAction(action);
    } finally {
      this.actionUsesPressedItem = false;
      this.pressedItem = undefined;
    }
  }

  onInputCommand({ action, phase, at }: InputCommand): boolean {
    if (
      !(
        this.isOpen &&
        action.startsWith('inventory.') &&
        this.bindings.binding(action)?.commands.some(({ kind }) => kind === 'tap-or-hold')
      )
    ) {
      return false;
    }
    if (phase === 'down') {
      if (!this.pressedItems.has(action)) {
        this.pressedItems.set(action, this.actionItem());
      }
      this.gestures.keyDown(action, at);
    } else {
      this.gestures.keyUp(action, at);
      this.pressedItems.delete(action);
    }
    return true;
  }

  /** The shared input owner has already selected an inventory command. */
  onAction(action: string): boolean {
    if (this.refuseUnconsciousAction(action) || this.rotateDraggedItem(action) || this.viewerHoldsAction(action)) {
      return true;
    }
    if (this.controlAction(action) || this.navigationAction(action)) {
      return true;
    }
    const digit = this.quickbarDigit(action);
    const item = this.actionUsesPressedItem ? this.pressedItem : this.actionItem();
    if (action === 'inventory.select-target') {
      this.toggleCurrentTarget(item);
      return true;
    }
    if (!item) {
      return action.startsWith('inventory.') || digit !== undefined;
    }
    if (digit !== undefined) {
      this.report(this.hooks.dispatch({ kind: 'inventory.assign', slot: digit, itemUid: item.uid }));
      return true;
    }
    return this.selectedAction(action, item);
  }

  private controlAction(action: string): boolean {
    if (!['inventory.control-previous', 'inventory.control-next', 'inventory.control-activate'].includes(action)) {
      return false;
    }
    if (!this.isOpen) {
      return true;
    }
    const roots = [this.root];
    if (this.tabs.active === 'crafting' || this.tabs.active === 'repair') {
      const review = this.hooks.reviewControls?.();
      if (review) {
        roots.push(review);
      }
    }
    const controls = roots.flatMap((root) =>
      [...root.querySelectorAll<HTMLElement>('button,input,textarea,select,summary,a[href],[tabindex]')].filter(
        inventoryControlVisible,
      ),
    );
    const active = this.root.ownerDocument.activeElement as HTMLElement | null;
    const index = active ? controls.indexOf(active) : -1;
    if (action === 'inventory.control-activate') {
      if (index >= 0) {
        activateInventoryControl(active!);
      }
      return true;
    }
    const step = action === 'inventory.control-next' ? 1 : -1;
    const initial = step === 1 ? 0 : controls.length - 1;
    const next = controls[index < 0 ? initial : (index + step + controls.length) % controls.length];
    next?.focus();
    next?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    return true;
  }

  private navigationAction(action: string): boolean {
    if (action === 'handling.stop') {
      this.cancelInput();
      this.report(this.hooks.dispatch({ kind: 'inventory.cancel-handling' }));
      return true;
    }
    if (action === 'inventory.previous' || action === 'inventory.next') {
      this.step(action === 'inventory.next' ? 1 : -1);
      return true;
    }
    if (action === 'inventory.find' || action === 'inventory.clear-find') {
      const find = this.activeFind();
      if (action === 'inventory.find') {
        find?.focus();
      } else {
        find?.clear();
      }
      return true;
    }
    if (action === 'inventory.search') {
      const next = this.hooks
        .containers()
        .find((c) => c.pockets !== undefined && !(c.searched || this.hooks.searching(c)));
      this.report(
        next ? this.hooks.dispatch({ kind: 'inventory.search', entityUid: next.uid }) : this.text().nothingToSearch,
      );
      return true;
    }
    return false;
  }

  private activeFind(): FindActions | undefined {
    return this.tabs.active === 'items' ? this.itemFind : this.hooks.activeFind?.();
  }

  private currentTargetKey(item: Item | undefined): string | undefined {
    if (this.selectedContainer ?? this.currentContainer) {
      return this.selectedContainer ?? this.currentContainer;
    }
    if (item?.pockets) {
      return `item:${item.uid}`;
    }
    const at = item && this.inv.locate(item);
    if (at?.kind === 'furniture') {
      return `furniture:${at.entity.uid}`;
    }
    return at?.kind === 'pocket' ? `item:${at.owner.uid}` : undefined;
  }

  private toggleCurrentTarget(item: Item | undefined): void {
    const key = this.currentTargetKey(item);
    if (key) {
      this.chooseTarget(key);
    } else {
      this.refuse(this.text().noPutTarget);
    }
  }

  private actionItem(): Item | undefined {
    return this.selected && this.byUid.has(this.selected.uid) ? this.selected : undefined;
  }

  private selectedAction(action: string, item: Item): boolean {
    switch (action) {
      case 'inventory.hands':
        this.report(this.hooks.dispatch({ kind: 'inventory.to-hands', itemUid: item.uid, feet: this.hooks.feet() }));
        return true;
      case 'inventory.offhand':
        this.report(this.tryQueue(item, { kind: 'hand', side: offSide(this.inv.character) }));
        return true;
      case 'inventory.take': {
        const target = inventoryPocket(this.hooks.reach().player.inventory, item);
        this.report(target ? this.tryQueue(item, target) : this.text().noRoom);
        return true;
      }
      case 'inventory.activate':
        this.report(this.hooks.dispatch({ kind: 'inventory.activate', itemUid: item.uid }));
        return true;
      case 'inventory.wear':
        this.wearOrTakeOff(item);
        return true;
      case 'inventory.drop': {
        const drop = dropTarget(this.inv, item, this.hooks.feet());
        this.report(drop.plan.ok ? this.tryQueue(item, drop.target) : drop.plan.reason);
        return true;
      }
      case 'inventory.rotate':
        this.rotateInPlace(item);
        return true;
      case 'inventory.best-pocket': {
        const best = bestPocket(this.inv, item);
        this.report(best ? this.tryQueue(item, best.target) : this.text().noRoom);
        return true;
      }
      case 'inventory.put-target':
        this.putInTarget(item);
        return true;
      case 'inventory.take-all-like':
        this.takeAllLike(item);
        return true;
      case 'inventory.view-item':
        this.viewItem(item);
        return true;
      default:
        return false;
    }
  }

  // ---- actions ----

  /** Every move onto the ground is a drop and takes what one drop takes; other moves take the whole stack. */
  private tryQueue(
    item: Item,
    target: Target,
    count = target.kind === 'pile' ? this.inv.dropCount(item) : item.count,
  ): ActionRefusal | undefined {
    const refusal = this.hooks.actionRefusal?.();
    if (refusal) {
      return refusal;
    }
    return this.hooks.dispatch({
      kind: 'inventory.move',
      itemUid: item.uid,
      target: this.inv.targetState(target),
      count,
    });
  }

  private loadConsumable(device: Item, consumable: Item): ActionRefusal | undefined {
    return (
      this.hooks.actionRefusal?.() ??
      this.hooks.dispatch({ kind: 'consumable.load', deviceUid: device.uid, consumableUid: consumable.uid })
    );
  }

  /** Takes the fitted consumable out of its device's card slot to where it was dropped, as an item leaves an inventory slot. */
  private unloadConsumable(device: Item, target: Target): ActionRefusal | undefined {
    return (
      this.hooks.actionRefusal?.() ??
      this.hooks.dispatch({ kind: 'consumable.unload', deviceUid: device.uid, target: this.inv.targetState(target) })
    );
  }

  /** The device whose consumable slot holds `item`, if it does. */
  private fittedConsumableHolder(item: Item): Item | undefined {
    const at = this.inv.locate(item);
    return at?.kind === 'slot' && at.slot === CONSUMABLE_SLOT ? at.owner : undefined;
  }

  private refuse(refusal: ActionRefusal): void {
    (this.hooks.refusal ?? this.hooks.notice)(refusalText(refusal));
  }

  private report(reason: ActionRefusal | undefined): void {
    if (reason) {
      this.refuse(reason);
    }
  }

  private wearOrTakeOff(item: Item): void {
    if (this.inv.locate(item)?.kind === 'worn') {
      this.report(this.hooks.dispatch({ kind: 'inventory.to-hands', itemUid: item.uid, feet: this.hooks.feet() }));
      return;
    }
    this.report(this.tryQueue(item, { kind: 'worn' }));
  }

  private rotateInPlace(item: Item): void {
    const at = this.inv.locate(item);
    const spot = at && spotOf(at);
    const target = spot && sameGrid(at, { ...spot, rotated: !spot.rotated });
    if (target) {
      this.report(this.tryQueue(item, target));
    }
  }

  private putTargets(): { key: string; distance: number; pockets: Target[] }[] {
    return [
      ...this.hooks
        .containers()
        .filter((entity) => entity.pockets !== undefined)
        .map((entity) => ({
          key: `furniture:${entity.uid}`,
          distance: this.hooks.entityDistance(entity),
          pockets: (this.inv.entities.defOf(entity).container?.pockets ?? []).map(
            (_, pocket): Target => ({ kind: 'furniture', entity, pocket }),
          ),
        })),
      ...this.hooks.nearby().flatMap((pile) =>
        pile.items
          .filter(({ item }) => item.pockets)
          .map(({ item }) => ({
            key: `item:${item.uid}`,
            distance: this.hooks.distance(pile),
            pockets: item.pockets!.map((_, pocket): Target => ({ kind: 'pocket', owner: item, pocket })),
          })),
      ),
      ...this.hooks.reach().vehicleContainers.map(({ vehicleId, item }) => ({
        key: `item:${item.uid}`,
        distance: this.hooks.vehicleDistance(vehicleId),
        pockets: item.pockets!.map((_, pocket): Target => ({ kind: 'pocket', owner: item, pocket })),
      })),
    ].sort((a, b) => a.distance - b.distance);
  }

  private chooseTarget(key: string): void {
    if (!this.putTargets().some((target) => target.key === key)) {
      this.refuse(this.text().noPutTarget);
      return;
    }
    this.targetKey = this.targetKey === key ? undefined : key;
    this.drawn = '';
    this.update();
  }

  private putTarget() {
    const targets = this.putTargets();
    return targets.find(({ key }) => key === this.targetKey) ?? targets[0];
  }

  /** The mouse path's move into a container pocket, with the whole stack going to the first pocket that takes it. */
  private putInTarget(item: Item): void {
    const chosen = this.putTarget();
    if (!chosen) {
      this.refuse(this.text().noPutTarget);
      return;
    }
    let refusal: ActionRefusal | undefined;
    for (const target of chosen.pockets) {
      const plan = this.inv.plan(item, target);
      if (plan.ok) {
        this.report(this.tryQueue(item, target));
        return;
      }
      refusal ??= plan.reason;
    }
    this.refuse(refusal ?? this.text().noRoom);
  }

  /** Takes every item of the same category from the piles within reach. */
  private takeAllLike(item: Item): void {
    const { category } = defOf(this.inv.registry, item.type);
    let queued = 0;
    const around = [
      ...this.hooks.nearby().map((p) => p.items),
      ...this.hooks
        .containers()
        .filter((c) => c.searched)
        .flatMap((c) => c.pockets ?? []),
      ...this.hooks.reach().vehicleContainers.flatMap(({ item: container }) => container.pockets ?? []),
    ];
    const like = around
      .flatMap((grid) => grid.map((p) => p.item))
      .filter((other) => defOf(this.inv.registry, other.type).category === category);
    const batch = this.inv.planBatch(
      like.map((other) => ({ item: other, targets: quickestPockets(this.inv, other).map((o) => o.target) })),
    );
    for (const { item: other, target } of batch) {
      if (this.tryQueue(other, target) === undefined) {
        queued += 1;
      }
    }
    if (queued > 0) {
      this.hooks.notice(fillText(this.text().taking, { count: countText(queued), category }));
    } else {
      this.refuse(fillText(this.text().noneToTake, { category }));
    }
  }

  private step(dir: number): void {
    this.currentContainer = undefined;
    const order = [...this.order, ...this.putTargets().map(({ key }) => key)];
    if (order.length === 0) {
      return;
    }
    const selected = this.selectedContainer ?? this.selected;
    const initialIndex = dir > 0 ? -1 : 0;
    const at = selected ? order.indexOf(selected) : initialIndex;
    const next = order[(at + dir + order.length) % order.length]!;
    const leavesContainer = this.selectedContainer !== undefined && typeof next !== 'string';
    this.selected = typeof next === 'string' ? undefined : next;
    this.selectedContainer = typeof next === 'string' ? next : undefined;
    if (leavesContainer) {
      this.root.querySelector<HTMLInputElement>('[data-put-target]:focus')?.blur();
    }
    this.drawn = '';
    this.render();
    this.root.querySelector<HTMLInputElement>('[data-navigation-selected]')?.focus();
  }

  // ---- view model ----

  private statusViewModel(): InventoryStatusViewModel {
    const alarm = this.hooks.wakeGameHour?.();
    return { needs: this.hooks.needs(), ...(alarm ? { wakeAt: wakeLabel(alarm.gameHour, this.text()) } : {}) };
  }

  private renderStatus(): void {
    const status = this.statusViewModel();
    if (status.needs !== this.needsDrawn) {
      this.needsDrawn = status.needs;
      render(status.needs, this.root.querySelector('.inv-needs')!);
    }
    const wakeAt = status.wakeAt ?? '';
    if (wakeAt !== this.wakeDrawn) {
      this.wakeDrawn = wakeAt;
      render(
        wakeTemplate(status.wakeAt, this.text(), (step) => this.stepWake(step)),
        this.root.querySelector('.inv-wake')!,
      );
    }
  }

  private stepWake(step: 1 | -1): void {
    const alarm = this.hooks.wakeGameHour?.();
    const refusal = this.hooks.actionRefusal?.();
    if (refusal) {
      this.refuse(refusal);
    } else if (alarm) {
      const gameHour = stepWakeGameHour(alarm.gameHour, step) ?? null;
      this.report(this.hooks.dispatch({ kind: 'action.wake-hour', gameHour }));
    }
  }

  private render(): void {
    this.byUid.clear();
    this.entityByUid.clear();
    this.vehicleOptionsByUid.clear();
    this.order = [];
    let vm = this.viewModel();
    if (this.selectFirstMatchingItem()) {
      this.byUid.clear();
      this.entityByUid.clear();
      this.vehicleOptionsByUid.clear();
      this.order = [];
      vm = this.viewModel();
    }
    render(
      inventoryTemplate(
        vm,
        {
          tab: this.tabs.active,
          worldOperation: this.worldWork?.operation ?? this.cellWorld?.operation,
          splitRatio: this.splitRatio,
          text: this.text(),
          keys: this.bindings,
        },
        (tab) => this.selectTab(tab),
        {
          find: {
            query: this.findQuery,
            change: (query) => {
              this.findQuery = query;
              this.matchSelectionToFind = true;
              this.drawn = '';
              this.update();
            },
            field: (field) => {
              this.itemFindField = field;
            },
          },
          queue: (item, target, operation) => {
            const refusal = this.hooks.actionRefusal?.();
            if (refusal) {
              this.refuse(refusal);
            } else if (operation) {
              this.report(
                this.hooks.dispatch({
                  kind: 'inventory.work',
                  itemUid: item.uid,
                  operation,
                  // A fresh projection here could approve room lost since the button was drawn.
                  ...(operation === 'apart' ? {} : (vm.details.recovery?.choices ?? this.recoveryChoices)),
                }),
              );
            } else if (target) {
              this.report(this.tryQueue(item, target));
            }
          },
          changeRecovery: (choices) => {
            this.recoveryChoices = {
              receivers: choices.receivers ?? [],
              ...(choices.recoveryOperation ? { recoveryOperation: choices.recoveryOperation } : {}),
            };
            this.drawn = '';
            this.update();
          },
          chooseTarget: (key) => this.chooseTarget(key),
          search: (uid) => {
            const refusal = this.hooks.actionRefusal?.();
            const entity = this.entityByUid.get(uid);
            if (refusal) {
              this.refuse(refusal);
            } else if (entity) {
              this.report(this.hooks.dispatch({ kind: 'inventory.search', entityUid: entity.uid }));
            }
          },
          attachmentAction: (payload) => {
            const refusal = this.hooks.actionRefusal?.();
            if (refusal) {
              this.refuse(refusal);
            } else {
              this.report(this.hooks.dispatch(payload));
            }
          },
          wait: () => {
            const refusal = this.hooks.actionRefusal?.();
            if (refusal) {
              this.refuse(refusal);
            } else {
              this.report(this.hooks.dispatch({ kind: 'action.wait' }));
            }
          },
        },
      ),
      this.root,
    );
    this.needsDrawn = '';
    this.wakeDrawn = '';
    this.renderStatus();
    this.renderQueue();
    const selectedUid = this.selected?.uid;
    if (selectedUid === undefined) {
      this.revealedSelectionUid = undefined;
    } else if (selectedUid !== this.revealedSelectionUid && this.scrollSelectedItemIntoView()) {
      this.revealedSelectionUid = selectedUid;
    }
    this.syncSplitterToLayout();
    this.viewer.sync(
      (uid) => this.byUid.get(uid),
      (item) => workName(this.inv.registry, item),
    );
  }

  private syncSplitterToLayout(): void {
    const scrollbar = scrollbarWidth(this.root);
    if (scrollbar !== undefined) {
      this.root.style.setProperty('--inv-scrollbar-width', `${scrollbar}px`);
    }
    // The head wraps with width and density, and the crafting panel stands below it, so the panel reads its bottom.
    const head = this.root.querySelector<HTMLElement>('.inv-head');
    if (head && !this.root.hidden) {
      document.body.style.setProperty('--inventory-head-bottom', `${head.getBoundingClientRect().bottom}px`);
    }
    const body = this.root.querySelector<HTMLElement>('.inv-body[data-tab-panel="items"]');
    const bounds = body ? splitBounds(body) : undefined;
    if (body && bounds) {
      this.applySplit(body, bounds);
    }
  }

  private applySplit(body: HTMLElement, bounds: SplitBounds): void {
    const applied = clampSplit(this.splitRatio, bounds);
    const factors = splitFactors(applied);
    body.style.setProperty('--inv-you-fr', factors.you);
    body.style.setProperty('--inv-around-fr', factors.around);
    const splitter = body.querySelector<HTMLElement>('[data-inventory-splitter]');
    splitter?.setAttribute('aria-valuemin', countText(bounds.min * 100));
    splitter?.setAttribute('aria-valuemax', countText(bounds.max * 100));
    splitter?.setAttribute('aria-valuenow', countText(applied * 100));
  }

  private scrollSelectedItemIntoView(): boolean {
    if (!this.selected) {
      return false;
    }
    const selectedUid = String(this.selected.uid);
    const row = [...this.root.querySelectorAll<HTMLElement>('.inv-item[data-uid]')].find(
      (candidate) => candidate.dataset.uid === selectedUid,
    );
    if (!row?.getClientRects().length) {
      return false;
    }
    for (let parent = row.parentElement; parent; parent = parent.parentElement) {
      scrollItemWithinAncestor(row, parent, 'x');
      scrollItemWithinAncestor(row, parent, 'y');
    }
    return true;
  }

  private bodyViewModel(): InventoryScreenViewModel['body'] {
    const body = this.hooks.body();
    return {
      health: percentText(body.health),
      blood: percentText(body.blood),
      shock: percentText(body.shock),
      regions: BODY_REGIONS.map((region) => ({
        region,
        damage: percentText(body.regionDamage[region]),
        bleeding: body.bleedingTier(region),
        infection: body.wounds[region]?.infection ?? 'none',
      })),
    };
  }

  private viewModel(): InventoryScreenViewModel {
    const text = this.text();
    const character = this.hooks.character();
    const bodyView = this.bodyViewModel();
    const hands = (['right', 'left'] as const).map(
      (side): SlotViewModel => ({
        target: `hand:${side}`,
        label: side === 'right' ? text.rightHand : text.leftHand,
        item: this.inv.hands[side] ? this.itemViewModel(this.inv.hands[side]!, 'inv-item inv-item-slot') : undefined,
        occupied: occupiedHand(this.inv, side),
      }),
    );
    const worn = [...this.inv.registry.wearSlots.values()]
      .sort((a, b) => a.inventory.order - b.inventory.order || compareCodeUnits(a.id, b.id))
      .flatMap((slot): SlotViewModel[] => {
        const item = Object.hasOwn(this.inv.worn, slot.id) ? this.inv.worn[slot.id] : undefined;
        if (slot.inventory.visibility === 'occupied' && !item) {
          return [];
        }
        return [
          {
            target: `worn:${slot.id}`,
            label: slot.label,
            item: item ? this.itemViewModel(item, 'inv-item inv-item-slot') : undefined,
            pockets: item ? this.pocketsViewModel(item) : [],
          },
        ];
      });

    const piles = this.hooks.nearby().map(
      (pile): PileViewModel => ({
        label: fillText(text.onFloor, { distance: decimalText(this.hooks.distance(pile)) }),
        grids: [this.storageViewModel(PILE_GRID, pile.items, `pile:${pile.pos.join(',')}`, true)],
        bags: pile.items
          .filter(({ item }) => item.pockets)
          .map(({ item }) => this.bagViewModel(item, fillText(text.bagOnFloor, { bag: this.inv.name(item) }))),
      }),
    );
    for (const { actor } of this.hooks.reach().downedActors) {
      piles.push(this.kitViewModel(actor.type.name, actor));
    }
    for (const body of this.hooks.reach().deadBodies) {
      const name =
        'actor' in body.look
          ? this.inv.registry.actors.get(body.look.actor)!.name
          : this.inv.registry.furniture.get(body.look.type)!.name;
      piles.push(body.searched ? this.kitViewModel(name, body) : { label: name, grids: [], bags: [] });
    }
    const vehicleContainers = this.hooks.reach().vehicleContainers.map(({ vehicleId, item }) =>
      this.bagViewModel(
        item,
        fillText(text.onVehicle, {
          container: this.inv.name(item),
          vehicle: vehicleName(this.inv.registry, this.inv.vehicles.get(vehicleId)!),
          distance: decimalText(this.hooks.vehicleDistance(vehicleId)),
        }),
      ),
    );
    const feet = this.hooks.feet();
    const hasFeetPile = this.hooks.nearby().some((pile) => pile.pos.join(',') === feet.join(','));
    const cablePanel = this.hooks.cablePanels?.();
    const furniture = this.hooks.containers().map((entity): FurnitureViewModel => {
      this.entityByUid.set(entity.uid, entity);
      const key = `furniture:${entity.uid}`;
      const def = this.inv.entities.defOf(entity);
      const searchedGrids = entity.searched
        ? (def.container?.pockets ?? []).map((spec, i) => ({
            label:
              def.container!.pockets.length > 1 || spec.name
                ? fillText(text.pocketReach, {
                    pocket: spec.name ?? fillText(text.pocket, { number: countText(i + 1) }),
                    span: secs(text, spec.handlingSimSeconds),
                  })
                : undefined,
            grid: this.storageViewModel(
              spec.grid && { w: spec.grid[0], h: spec.grid[1] },
              entity.pockets?.[i] ?? [],
              `furniture:${entity.uid}:${i}`,
            ),
          }))
        : [];
      return {
        uid: entity.uid,
        charger: this.hooks.charger?.(entity),
        powerControl: this.hooks.powerControl?.(entity),
        cable: cablePanel?.(entity),
        housingFaults: this.hooks.housingFaults?.(entity) ?? [],
        storage: def.container !== undefined,
        label: fillText(text.furniture, { name: def.name, distance: decimalText(this.hooks.entityDistance(entity)) }),
        condition: conditionBand(this.inv.registry, this.inv.entities.conditionOf(entity)),
        searching: !entity.searched && this.hooks.searching(entity),
        targeted: this.putTarget()?.key === key,
        chosen: this.targetKey === key,
        selected: this.selectedContainer === key,
        searchLabel:
          !def.container || entity.searched || this.hooks.searching(entity)
            ? undefined
            : secs(text, this.inv.scaleHandlingTime(searchTime(def, reachTuning(this.inv.registry)))),
        grids: searchedGrids,
      };
    });
    const vehicle = this.vehicleViewModel();
    const skills = [...this.inv.registry.skills.values()]
      // biome-ignore lint/plugin: display-only order for the player's language; it never feeds identity or simulation.
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((definition): SkillViewModel => {
        const level = character.skills[definition.id] ?? 0;
        const practice = character.practice[definition.id] ?? 0;
        const nextLevelPractice = practiceForNextLevel(this.inv.registry, level);
        return {
          id: definition.id,
          name: definition.name,
          detail: definition.detail,
          level,
          practice,
          nextLevelPractice,
          progress: Number.isFinite(nextLevelPractice) ? (practice / nextLevelPractice) * 100 : 100,
        };
      });
    return {
      body: bodyView,
      skills,
      containerMaxWidthCells: claimed(this.inv.registry.inventory, 'player')?.containerMaxWidthCells,
      weight: kg(text, this.inv.carriedWeight()),
      hands,
      worn,
      piles,
      hasFeetPile,
      feetTarget: feet.join(','),
      furniture,
      vehicleContainers,
      vehicle,
      details: this.detailsViewModel(),
    };
  }

  /** A searched body's or downed actor's worn and carried things, drawn as one grid beside their bags. */
  private kitViewModel(
    label: string,
    kit: { readonly worn: Readonly<Partial<Record<string, Item>>>; readonly carry: readonly Item[] },
  ): PileViewModel {
    const items = [...Object.values(kit.worn).filter((item): item is Item => item !== undefined), ...kit.carry];
    return {
      label,
      grids: [
        this.storageViewModel(
          undefined,
          items.map((item) => ({ item })),
          '',
        ),
      ],
      bags: items.filter((item) => item.pockets).map((item) => this.bagViewModel(item, this.inv.name(item))),
    };
  }

  private bagViewModel(item: Item, label: string): BagViewModel {
    const key = `item:${item.uid}`;
    // A fitted container is never drawn as an item, so its pockets' drop targets need it registered here.
    this.byUid.set(item.uid, item);
    return {
      uid: item.uid,
      chosen: this.targetKey === key,
      selected: this.selectedContainer === key,
      label,
      pockets: this.pocketsViewModel(item),
    };
  }

  private vehicleViewModel(): VehicleViewModel | undefined {
    const opened = this.hooks.openedVehicle?.();
    if (!opened) {
      return undefined;
    }
    const text = this.text();
    const { view } = opened;
    return {
      vehicleId: view.vehicleId,
      label: fillText(claimed(this.inv.registry.ui, 'interface')!.screenText.vehicle.heading, {
        vehicle: view.name,
        distance: decimalText(opened.distanceMetres),
      }),
      sites: view.sites.map((site): VehicleSiteViewModel => {
        const siteOptions = site.actions.map((action) => vehicleOptionViewModel(action, text));
        if (site.item) {
          this.vehicleOptionsByUid.set(site.item.uid, siteOptions);
        }
        return {
          id: site.id,
          item: site.item && this.itemViewModel(site.item, 'inv-item inv-item-slot'),
          label: site.label,
          site: site.site,
          condition: site.condition,
          options: siteOptions,
          progress:
            site.progress &&
            fillText(craftingText(this.inv.registry).workDone, {
              done: secs(text, site.progress.doneSimSeconds),
              total: secs(text, site.progress.totalSimSeconds),
            }),
          noPart: site.noPart,
        };
      }),
    };
  }

  private pocketsViewModel(owner: Item): PocketViewModel[] {
    const specs = defOf(this.inv.registry, owner.type).container?.pockets ?? [];
    const text = this.text();
    return specs.map((spec, i) => ({
      label: fillText(text.pocketReach, {
        pocket: spec.name ?? text.pocketName,
        span: secs(text, spec.handlingSimSeconds),
      }),
      grid: this.storageViewModel(
        spec.grid && { w: spec.grid[0], h: spec.grid[1] },
        owner.pockets?.[i] ?? [],
        `pocket:${owner.uid}:${i}`,
      ),
    }));
  }

  private storageViewModel(
    size: GridSize | undefined,
    placed: readonly Placed[],
    target: string,
    packed = false,
  ): StorageViewModel {
    if (!size) {
      return {
        target,
        width: 0,
        height: 0,
        list: true,
        items: placed.map(({ item }) => this.itemViewModel(item, 'inv-item inv-item-slot')),
      };
    }
    return {
      target,
      width: size.w * CELL_REM,
      height: size.h * CELL_REM,
      packed,
      items: placed.map(({ item, x, y, rotated }) => {
        const [w, h] = footprint(defOf(this.inv.registry, item.type), rotated!);
        return this.itemViewModel(
          item,
          h > w ? 'inv-item inv-item-tall' : 'inv-item',
          packed
            ? { 'grid-column': `span ${w}`, 'grid-row': `span ${h}` }
            : {
                left: `calc(${x! * CELL_REM}rem + 1px)`,
                top: `calc(${y! * CELL_REM}rem + 1px)`,
                width: `calc(${w * CELL_REM}rem - 2px)`,
                height: `calc(${h * CELL_REM}rem - 2px)`,
              },
          { w, h },
        );
      }),
    };
  }

  private selectFirstMatchingItem(): boolean {
    if (!this.matchSelectionToFind) {
      return false;
    }
    this.matchSelectionToFind = false;
    if (!this.selected || this.order.includes(this.selected)) {
      return false;
    }
    this.selected = this.order[0];
    this.selectedContainer = undefined;
    return true;
  }

  private itemViewModel(
    item: Item,
    className: string,
    style?: Record<string, string>,
    pictureSize?: GridSize,
  ): ItemViewModel {
    const def = defOf(this.inv.registry, item.type);
    const text = this.text();
    const itemStyle = style ?? {};
    this.byUid.set(item.uid, item);
    const words = queryWords(this.findQuery);
    const name = workName(this.inv.registry, item);
    const unmatched = !matchesFind(words, [name, def.name, ...(def.keywords ?? [])]);
    if (!unmatched) {
      this.order.push(item);
    }
    const plain = this.inv.name(item);
    return {
      item,
      uid: String(item.uid),
      className: `${className} cat-${def.category}${item === this.selected ? ' selected' : ''}${unmatched ? ' inv-item-unmatched' : ''}`,
      title: fillText(text.itemTitle, {
        item: item.count > 1 ? fillText(text.count, { item: plain, count: countText(item.count) }) : plain,
      }),
      name,
      picture: this.hooks.pictures?.picture(item, pictureSize),
      count: item.count > 1 ? fillText(text.countBadge, { count: countText(item.count) }) : undefined,
      style:
        Object.keys(itemStyle).length > 0
          ? Object.entries(itemStyle)
              .map(([key, value]) => `${key}: ${value}`)
              .join('; ')
          : undefined,
    };
  }

  private detailsViewModel(): DetailsViewModel {
    const shown = this.drag ? this.drag.card : this.selected;
    const item = shown && this.inv.locate(shown) ? shown : undefined;
    if (item?.uid !== this.inspectedUid) {
      this.inspectedUid = item?.uid;
      // Inspection belongs to selection, not passive repaints of the same details.
      if (item) {
        this.hooks.dispatch({ kind: 'inventory.inspect', itemUid: item.uid });
      }
    }
    if (!item) {
      return { empty: true, lines: [], options: [] };
    }
    const def = defOf(this.inv.registry, item.type);
    const slotIds = def.firearm ? firearmSlotIds(this.inv.registry, def) : [];
    const slotLabels = attachmentSlotLabels(this.inv.registry, def, this.screenText().attachmentSlot);
    const attachmentSlots = slotIds.map((slotId): AttachmentSlotViewModel => {
      const fitted = item.slots?.[slotId];
      const consumable = fitted && this.consumableSlot(fitted);
      return {
        id: slotId,
        label: slotLabels(slotId),
        ...(fitted ? { occupied: workName(this.inv.registry, fitted), attachmentUid: fitted.uid } : {}),
        ...(consumable ? { consumable } : {}),
        candidates: fitted
          ? []
          : (this.hooks.attachmentCandidates?.(item.uid, slotId) ?? []).map(({ item: candidate, reason }) => ({
              uid: candidate.uid,
              name: workName(this.inv.registry, candidate),
              ...(reason ? { reason } : {}),
            })),
      };
    });
    const text = this.text();
    const name = workName(this.inv.registry, item);
    const consumable = this.consumableSlot(item);
    if (this.recoveryUid !== item.uid) {
      this.recoveryUid = item.uid;
      this.recoveryChoices = {};
    }
    const recovery = this.hooks.recovery?.(item.uid, this.recoveryChoices);
    return {
      ...(recovery ? { recovery } : {}),
      ...this.reservoirViewModel(item),
      item,
      empty: false,
      ...(consumable ? { consumable } : {}),
      category: def.category,
      name: item.count > 1 ? fillText(text.count, { item: name, count: countText(item.count) }) : name,
      condition: conditionBand(this.inv.registry, item.condition),
      description: def.description,
      lines: this.inspect(item),
      ...(attachmentSlots.length > 0 ? { attachmentSlots } : {}),
      ...(this.inv.locate(item)?.kind === 'vehicle'
        ? { vehicleOptions: this.vehicleOptionsByUid.get(item.uid) ?? [] }
        : {}),
      options: [
        ...options(item, this.hooks.reach()).filter((option) => option.kind !== 'use'),
        ...this.hooks.workOptions(item.uid),
      ].map((option): OptionViewModel => {
        const label =
          'operation' in option && option.operation !== 'apart' && recovery?.spillLabel
            ? fillText(text.recoveryAction, { action: option.label, spill: recovery.spillLabel })
            : option.label;
        return option.plan.ok && !('operation' in option && option.operation !== 'apart' && recovery?.refusal)
          ? {
              label,
              button: true,
              time:
                'duration' in option && option.duration !== undefined
                  ? craftTime(option.duration, craftingText(this.inv.registry))
                  : secs(text, option.plan.durationSimSeconds),
              ...optionAction(option),
            }
          : {
              label,
              button: false,
              reason: (option.plan.ok ? recovery!.refusal! : option.plan.reason).toLowerCase(),
            };
      }),
    };
  }

  private reservoirViewModel(item: Item): Pick<DetailsViewModel, 'reservoir' | 'pour'> {
    const { vessel } = defOf(this.inv.registry, item.type);
    if (!vessel) {
      return {};
    }
    const option = otherHandPour(item, this.hooks.reach());
    const contents = item.liquidContents;
    const amounts = {
      volume: volumeText((contents?.kind === 'filled' ? contents.volumeMicrolitres : 0) / 1000),
      capacity: volumeText(vessel.capacityMicrolitres / 1000),
    };
    return {
      // What it holds is named, as two cans of one look differ only by it.
      reservoir:
        contents?.kind === 'filled'
          ? coreLabel(this.inv.registry, 'reservoirHolding', {
              liquid: this.inv.registry.liquids.get(contents.liquid)!.name,
              ...amounts,
            })
          : coreLabel(this.inv.registry, 'reservoir', amounts),
      ...(vessel.pour
        ? {
            pour: {
              label: option.receiver
                ? coreLabel(this.inv.registry, 'pourInto', { item: this.inv.name(option.receiver) })
                : option.label,
              ...(option.receiver ? { receiverUid: option.receiver.uid } : {}),
              ...(option.plan.ok ? {} : { reason: option.plan.reason }),
            },
          }
        : {}),
    };
  }

  private consumableSlot(device: Item): ConsumableSlotViewModel | undefined {
    const { registry } = this.inv;
    if (!defOf(registry, device.type).consumableSlot) {
      return undefined;
    }
    const fitted = device.slots?.[CONSUMABLE_SLOT];
    return {
      deviceUid: device.uid,
      label: defOf(registry, wantedConsumable(registry, device.type)).name,
      item: fitted && this.itemViewModel(fitted, 'inv-item inv-item-slot'),
    };
  }

  private workLine(work: NonNullable<Item['work']>): string {
    const text = this.text();
    switch (work.kind) {
      case 'craft':
        return fillText(text.recipe, { recipe: work.recipe });
      case 'disassembly':
        return fillText(text.takingApart, { item: defOf(this.inv.registry, work.source).name });
      case 'pieceDisassembly':
        return fillText(text.takingApart, {
          item:
            work.boarding === undefined
              ? this.inv.registry.furniture.get(work.furniture)!.name
              : this.inv.registry.boardings.get(work.boarding)!.name,
        });
      case 'cellDisassembly':
        return fillText(text.takingApart, {
          item: this.inv.registry.blocks[this.inv.registry.blockIds.get(work.block)!]!.name,
        });
      case 'partService':
        return jobName(this.inv.registry, work);
      default:
        throw new Error('Unknown work kind');
    }
  }

  private inspect(item: Item): string[] {
    const def = defOf(this.inv.registry, item.type);
    const text = this.text();
    const lines = [
      fillText(text.weightSize, {
        weight: kg(text, weightOf(this.inv.registry, item)),
        width: countText(def.size[0]),
        height: countText(def.size[1]),
        condition: countText(item.condition * 100),
      }),
    ];
    if (item.work) {
      lines.push(
        this.workLine(item.work),
        fillText(text.progress, {
          done: decimalText(item.work.elapsed),
          total: decimalText(item.work.duration),
        }),
      );
    }
    if (def.stack) {
      lines.push(fillText(text.stacks, { count: countText(def.stack) }));
    }
    if (def.twoHanded) {
      lines.push(text.twoHanded);
    }
    if (def.food) {
      lines.push(fillText(text.food, { calories: statText(def.food.calories), water: statText(def.food.water) }));
    }
    if (def.tool) {
      lines.push(
        Object.entries(def.tool.qualities)
          .map(([quality, level]) => fillText(text.quality, { quality, level: countText(level) }))
          .join(' · '),
      );
    }
    if (def.weapon) {
      const m = def.weapon.melee;
      lines.push(
        fillText(text.melee, {
          damage: statText(m.damage),
          type: m.type,
          reach: statText(m.reach),
          recovery: decimalText(m.cooldownSimSeconds),
        }),
      );
    }
    if (def.light) {
      lines.push(fillText(text.light, { radius: statText(def.light.radius), seenFrom: statText(def.light.seenFrom) }));
    }
    if (def.wearable) {
      lines.push(
        fillText(text.worn, {
          slot: this.inv.registry.wearSlots.get(def.wearable.slot)!.label,
          encumbrance: statText(def.wearable.encumbrance),
        }),
      );
    }
    lines.push(...this.hooks.describe(item));
    if (def.container) {
      const sizes = def.container.pockets.flatMap((p) =>
        p.grid ? [fillText(text.pocketSize, { width: countText(p.grid[0]), height: countText(p.grid[1]) })] : [],
      );
      if (sizes.length > 0) {
        lines.push(fillText(text.pockets, { sizes: sizes.join(', ') }));
      }
    }
    const contents = contentsLine(this.inv.registry, item);
    if (contents) {
      lines.push(contents);
    }
    return lines;
  }

  private screenText(): ScreenText {
    return claimed(this.inv.registry.ui, 'interface')!.screenText;
  }

  private text(): InventoryText {
    return this.screenText().inventory;
  }

  private renderQueue(): void {
    const queueRoot = this.root.querySelector<HTMLElement>('.inv-queue');
    if (queueRoot) {
      render(queueTemplate(this.queue(), this.text(), this.bindings), queueRoot);
    }
  }

  // ---- drag and drop ----

  private startSplitterDrag(e: PointerEvent): boolean {
    const splitter = (e.target as HTMLElement).closest<HTMLElement>('[data-inventory-splitter]');
    if (!(splitter && e.button === 0 && (!e.pointerType || e.pointerType === 'mouse'))) {
      return false;
    }
    const body = splitter.closest<HTMLElement>('.inv-body');
    const bounds = body ? splitBounds(body) : undefined;
    if (!bounds) {
      return true;
    }
    e.preventDefault();
    this.splitDrag = { startX: e.clientX, startRatio: clampSplit(this.splitRatio, bounds), bounds };
    return true;
  }

  private pointerDown(e: PointerEvent): void {
    if (this.startSplitterDrag(e)) {
      return;
    }
    const refusal = this.hooks.actionRefusal?.();
    if (refusal) {
      this.refuse(refusal);
      return;
    }
    const element = e.target as HTMLElement;
    const container = element.closest<HTMLElement>('[data-put-container]');
    this.currentContainer = container?.dataset.putContainer;
    if (element.closest('input,button,label')) {
      return;
    }
    const node = element.closest<HTMLElement>('[data-uid]');
    const item = node ? this.byUid.get(Number(node.dataset.uid)) : undefined;
    if (node && item && isViewItemPress(this.bindings, e)) {
      e.preventDefault();
      this.viewItem(item);
      return;
    }
    if (!(node && item) || e.button !== 0) {
      return;
    }
    e.preventDefault();
    const card = this.selected;
    this.selected = item;
    this.selectedContainer = undefined;
    const rect = node.getBoundingClientRect();
    const at = this.inv.locate(item);
    const rotated = (at && spotOf(at)?.rotated) ?? false;
    const halfCell = cellPx(node) / 2;
    this.drag = {
      item,
      grab: [Math.min(e.clientX - rect.left, halfCell), Math.min(e.clientY - rect.top, halfCell)],
      rotated,
      start: [e.clientX, e.clientY],
      moved: false,
      card,
    };
    this.drawn = '';
    this.update();
  }

  private pointerMove(e: PointerEvent): void {
    if (this.splitDrag) {
      const { startX, startRatio, bounds } = this.splitDrag;
      this.splitRatio = clampSplit(startRatio + (e.clientX - startX) / bounds.availableWidth, bounds);
      const body = this.root.querySelector<HTMLElement>('.inv-body[data-tab-panel="items"]');
      if (body) {
        this.applySplit(body, bounds);
      }
      return;
    }
    const { drag } = this;
    if (!drag) {
      return;
    }
    if (!drag.moved && Math.hypot(e.clientX - drag.start[0], e.clientY - drag.start[1]) < 5) {
      return;
    }
    drag.moved = true;
    const left = e.clientX - drag.grab[0];
    const top = e.clientY - drag.grab[1];
    drag.position = [left, top];
    this.renderDrag();
    this.hover(e.clientX, e.clientY, left, top);
  }

  private pointerUp(e: PointerEvent): void {
    if (this.splitDrag) {
      this.splitDrag = undefined;
      return;
    }
    const { drag } = this;
    if (!drag) {
      return;
    }
    if (drag.moved) {
      this.hover(e.clientX, e.clientY, e.clientX - drag.grab[0], e.clientY - drag.grab[1]);
      const { hover } = drag;
      if (hover && (!('target' in hover) || this.fittedConsumableHolder(drag.item))) {
        this.selected = drag.card;
      }
      if (hover?.ok) {
        this.report(this.commitDrop(drag.item, hover));
      } else if (hover) {
        this.refuse(hover.reason);
      }
    }
    this.endDrag();
    this.update();
  }

  private commitDrop(item: Item, hover: NonNullable<Drag['hover']>): ActionRefusal | undefined {
    if ('receiver' in hover) {
      return this.hooks.dispatch({ kind: 'liquid.pour', sourceUid: item.uid, receiverUid: hover.receiver.uid });
    }
    if ('device' in hover) {
      return this.loadConsumable(hover.device, item);
    }
    const holder = this.fittedConsumableHolder(item);
    return holder ? this.unloadConsumable(holder, hover.target) : this.tryQueue(item, hover.target);
  }

  private endDrag(): void {
    this.drag = undefined;
    render(nothing, this.dragRoot);
    this.clearPreview();
  }

  private renderDrag(): void {
    const { drag } = this;
    if (!(drag?.moved && drag.position)) {
      render(nothing, this.dragRoot);
      return;
    }
    const def = defOf(this.inv.registry, drag.item.type);
    const [w, h] = footprint(def, drag.rotated);
    render(
      html`<div
        class=${`inv-ghost${h > w ? ' inv-item-tall' : ''} cat-${def.category}`}
        style=${`left: ${drag.position[0]}px; top: ${drag.position[1]}px; width: calc(${w * CELL_REM}rem - 2px); height: calc(${h * CELL_REM}rem - 2px)`}
      ><span class="inv-item-name">${workName(this.inv.registry, drag.item)}</span></div>`,
      this.dragRoot,
    );
  }

  private clearPreview(): void {
    for (const node of this.root.querySelectorAll<HTMLElement>('.drop-ok, .drop-no')) {
      node.classList.remove('drop-ok', 'drop-no');
      delete node.dataset.dropShape;
      delete node.dataset.dropMark;
      for (const property of ['--preview-left', '--preview-top', '--preview-width', '--preview-height']) {
        node.style.removeProperty(property);
      }
    }
  }

  /** Whether the dragged item can go to a target, and why not. */
  private dropCheck(
    item: Item,
    spec: string,
    target: Target,
  ): { ok: boolean; reason: string; at?: { x: number; y: number; rotated: boolean } } {
    if (spec.startsWith('worn:') && wornSlotOf(this.inv.registry, item) !== spec.slice(5)) {
      return { ok: false, reason: this.text().notWornThere };
    }
    const holder = this.fittedConsumableHolder(item);
    const plan = holder ? this.inv.planAdd(item, target) : this.inv.plan(item, target);
    return plan.ok ? { ok: true, reason: '', ...(plan.at ? { at: plan.at } : {}) } : { ok: false, reason: plan.reason };
  }

  /** Works out the drop target under the pointer and previews it. */
  private hover(px: number, py: number, left: number, top: number): void {
    const drag = this.drag!;
    this.clearPreview();
    drag.hover = undefined;
    const hits = document.elementsFromPoint(px, py).map((node) => node as HTMLElement);
    const zone = hits
      .map((node) => node.closest<HTMLElement>('[data-target]'))
      .find((node) => node !== null && this.root.contains(node));
    if (!zone) {
      return;
    }
    const spec = zone.dataset.target!;
    if (this.hoverServiceTarget(drag, zone, spec)) {
      return;
    }
    const rect = zone.getBoundingClientRect();
    const cell = cellPx(zone);
    const spot = {
      x: Math.round((left - rect.left) / cell),
      y: Math.round((top - rect.top) / cell),
      rotated: drag.rotated,
    };
    const packedFloor = spec.startsWith('pile:') && zone.classList.contains('inv-grid-packed');
    const list = zone.classList.contains('inv-list');
    const target = this.pointerTarget(zone, hits, spot);
    if (!target) {
      return;
    }
    const { ok, reason, at: landingSpot } = this.dropCheck(drag.item, spec, target);
    const previewSpot = landingSpot ?? spot;
    drag.hover = { target, ok, reason };
    zone.classList.add(ok ? 'drop-ok' : 'drop-no');
    zone.dataset.dropShape = ok ? 'will-land' : 'blocked';
    zone.dataset.dropMark = ok ? '✓' : '×';
    if (packedFloor || list) {
      zone.style.setProperty('--preview-left', '0px');
      zone.style.setProperty('--preview-top', '0px');
      zone.style.setProperty('--preview-width', `${zone.clientWidth}px`);
      zone.style.setProperty('--preview-height', `${zone.clientHeight}px`);
    } else if (spec.startsWith('pocket:') || spec.startsWith('pile:') || spec.startsWith('furniture:')) {
      const [w, h] = footprint(defOf(this.inv.registry, drag.item.type), drag.rotated);
      zone.style.setProperty('--preview-left', `${previewSpot.x * CELL_REM}rem`);
      zone.style.setProperty('--preview-top', `${previewSpot.y * CELL_REM}rem`);
      zone.style.setProperty('--preview-width', `${w * CELL_REM}rem`);
      zone.style.setProperty('--preview-height', `${h * CELL_REM}rem`);
    }
  }

  private pointerTarget(
    zone: HTMLElement,
    hits: readonly HTMLElement[],
    spot: { x: number; y: number; rotated: boolean },
  ): Target | undefined {
    const spec = zone.dataset.target!;
    const row = hits
      .map((node) => node.closest<HTMLElement>('.inv-item[data-uid]'))
      .find((node) => node !== null && zone.contains(node));
    if (zone.classList.contains('inv-list')) {
      const target = this.targetFrom(spec);
      return target && target.kind !== 'hand' && target.kind !== 'worn' && target.kind !== 'face' && row
        ? { ...target, ontoUid: Number(row.dataset.uid) }
        : target;
    }
    if (spec.startsWith('pile:') && zone.classList.contains('inv-grid-packed')) {
      const pos = spec.slice('pile:'.length).split(',').map(Number) as Vec3;
      const underPointer = row ? this.byUid.get(Number(row.dataset.uid)) : undefined;
      return targetForPackedFloorDrop(this.inv, this.drag!.item, pos, underPointer);
    }
    return this.targetFrom(spec, spot);
  }

  private hoverServiceTarget(drag: Drag, zone: HTMLElement, spec: string): boolean {
    if (spec.startsWith('reservoir:')) {
      this.hoverReservoir(drag, zone, Number(spec.slice('reservoir:'.length)));
      return true;
    }
    if (spec.startsWith('consumable:')) {
      this.hoverConsumableSlot(drag, zone, Number(spec.slice('consumable:'.length)));
      return true;
    }
    return false;
  }

  private hoverReservoir(drag: Drag, zone: HTMLElement, receiverUid: number): void {
    const view = this.hooks.reach();
    const receiver = view.player.inventory.itemByUid(receiverUid);
    if (!receiver) {
      return;
    }
    const reason = this.hooks.actionRefusal?.() ?? pourRefusal(view, drag.item.uid, receiver.uid);
    drag.hover = { receiver, ok: reason === undefined, reason: reason ?? '' };
    zone.classList.add(reason ? 'drop-no' : 'drop-ok');
    zone.dataset.dropShape = reason ? 'blocked' : 'will-land';
    zone.dataset.dropMark = reason ? '×' : '✓';
  }

  private hoverConsumableSlot(drag: Drag, zone: HTMLElement, deviceUid: number): void {
    const view = this.hooks.reach();
    const device = view.player.inventory.itemByUid(deviceUid);
    if (!device) {
      return;
    }
    if (this.fittedConsumableHolder(drag.item) === device) {
      return;
    }
    const reason = consumableSlotRefusal(view, device, drag.item);
    drag.hover = { device, ok: reason === undefined, reason: reason ?? '' };
    zone.classList.add(reason ? 'drop-no' : 'drop-ok');
    zone.dataset.dropShape = reason ? 'blocked' : 'will-land';
    zone.dataset.dropMark = reason ? '×' : '✓';
  }

  private targetFrom(spec: string, at?: { x: number; y: number; rotated: boolean }): Target | undefined {
    const [kind, a, b] = spec.split(':');
    switch (kind) {
      case 'hand':
        return { kind: 'hand', side: a === 'left' ? 'left' : 'right' };
      case 'worn':
        return { kind: 'worn' };
      case 'pocket': {
        const owner = this.byUid.get(Number(a));
        return owner ? { kind: 'pocket', owner, pocket: Number(b), ...(at ? { at } : {}) } : undefined;
      }
      case 'pile': {
        const pos = a!.split(',').map(Number) as Vec3;
        return { kind: 'pile', pos, ...(at ? { at } : {}) };
      }
      case 'furniture': {
        const entity = this.entityByUid.get(Number(a));
        return entity ? { kind: 'furniture', entity, pocket: Number(b), ...(at ? { at } : {}) } : undefined;
      }
      default:
        return undefined;
    }
  }
}
