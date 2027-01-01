import { buildRegistry } from '@skelly/engine/content';
import { BindingRegistry, inventoryTabForAction, type ReplayActionPayload } from '@skelly/engine/input';
import { swapConsumable } from '@skelly/engine/internal/core/consumableSlot.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { toHands, wieldOrPocket } from '@skelly/engine/internal/core/options.ts';
import { worldRubbleClearing } from '@skelly/engine/internal/core/rubble.ts';
import { SKILL_LEVEL_LEGENDARY } from '@skelly/engine/internal/core/skillLevels.ts';
import { simTimestamp } from '@skelly/engine/internal/core/time.ts';
import {
  attachmentWorkSkill,
  FirearmAttachmentHandling,
} from '@skelly/engine/internal/game/firearmAttachmentHandling.ts';
import { routeModalCommand } from '@skelly/engine/internal/game/modalCommand.ts';
import { createPourJobs } from '@skelly/engine/internal/game/pourJobs.ts';
import {
  applyReplayActionPayload,
  isReplayActionPayload,
  type ReplayCommandOwners,
} from '@skelly/engine/internal/game/replayCommands.ts';
import { createScreenCommandDispatcher } from '@skelly/engine/internal/game/screenCommandDispatcher.ts';
import {
  CONSUMABLE_SLOT,
  claimed,
  conditionBand,
  firearmSlotIds,
  HandlingQueue,
  Inventory,
  planCraft,
  Quickbar,
  type WorkOperation,
  type WorkOption,
} from '@skelly/engine/inventory';
import { Body, bindReach, Character, PlayerTickActions, practiceForNextLevel, Survival } from '@skelly/engine/sim';
import { coreLabel, countText, decimalText, fillText } from '@skelly/engine/text';
import { World } from '@skelly/engine/world';
import { KeyboardInput } from '@skelly/presentation/internal/presentation/inputBindings.ts';
import { ItemPictures } from '@skelly/presentation/internal/render/itemPictures.ts';
import { mountMenuPointer } from '@skelly/presentation/internal/ui/menuPointer.ts';
import { Window } from 'happy-dom';
import { Group } from 'three';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { baseRegistry, baseRegistryWith } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { fixtureSources } from './economyFixtures.ts';
import {
  firearmCertifying,
  firearmCertifyingItem,
  firearmWithDefaults,
  withDefaultMountedLight,
} from './firearmAttachmentFixture.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { noTerrain } from './fixtures/noTerrain.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { BODY_TUNING_FIXTURE, Simulation } from './simulationFixture.ts';
import { wearSlotsLookRegistry } from './wearSlotsLookFixture.ts';

const registry = baseRegistry();
const FOREGRIP_RIFLE = firearmCertifyingItem(registry, 'foregrip');
const inputBindings = new BindingRegistry(INPUT_BINDINGS);
const WORD_BREAK = /\W+/;

/** Matches text filled from a content template, each placeholder replaced by its pattern. */
const templatePattern = (template: string, placeholders: Readonly<Record<string, string>>): RegExp =>
  new RegExp(
    `^${template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{(\w+)\\\}/g, (_, name: string) => placeholders[name] ?? '')}$`,
  );

const dom = new Window();
for (const key of [
  'document',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'PointerEvent',
  'KeyboardEvent',
  'Document',
  'DocumentFragment',
  'MutationObserver',
] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom[key] });
}
Object.defineProperty(globalThis, 'window', { configurable: true, value: dom });
Object.defineProperty(globalThis, 'addEventListener', {
  configurable: true,
  value: dom.addEventListener.bind(dom),
});
Object.defineProperty(globalThis, 'removeEventListener', {
  configurable: true,
  value: dom.removeEventListener.bind(dom),
});
Object.defineProperty(globalThis, 'dispatchEvent', {
  configurable: true,
  value: dom.dispatchEvent.bind(dom),
});
// Happy DOM has no layout and omits this API; a moved cursor in these controls hits no drop zone.
Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [] });
const { InventoryScreen, targetForPackedFloorDrop } = await import(
  '@skelly/presentation/internal/ui/inventoryScreen.ts'
);
// Its imports load Lit, which takes the document it finds, so it waits for the one above.
const { coldSession, DRY_AT_MS, runPastDry } = await import('./coldStorageFixture.ts');

afterAll(() => dom.happyDOM.abort());

describe('inventory bound control navigation', () => {
  it('steps visible controls in DOM order and keeps refused review controls reachable', () => {
    const { root, screen, hooks, lastPayload } = setup();
    const review = document.createElement('section');
    review.innerHTML =
      '<input aria-label="Query"><button aria-disabled="true">Start</button><details><summary>Sources</summary><button>Hidden source</button></details><button disabled>Unavailable</button><div hidden><button>Hidden</button></div>';
    document.body.append(review);
    Object.assign(hooks, { reviewControls: () => review });
    screen.selectTab('crafting');
    const field = review.querySelector('input')!;
    const refused = review.querySelector('button')!;
    const summary = review.querySelector('summary')!;
    const click = vi.fn();
    refused.addEventListener('click', click);
    try {
      field.focus();
      screen.onAction('inventory.control-activate');
      expect(document.activeElement).not.toBe(field);
      expect(lastPayload()).toBeUndefined();
      field.focus();
      screen.onAction('inventory.control-next');
      expect(document.activeElement).toBe(refused);
      screen.onAction('inventory.control-activate');
      expect(click).toHaveBeenCalledOnce();
      expect(lastPayload()).toBeUndefined();
      screen.onAction('inventory.control-next');
      expect(document.activeElement).toBe(summary);
      screen.onAction('inventory.control-next');
      expect(root.contains(document.activeElement)).toBe(true);
      screen.onAction('inventory.control-previous');
      expect(document.activeElement).toBe(summary);
      screen.selectTab('items');
      screen.onAction('inventory.control-next');
      expect(root.contains(document.activeElement)).toBe(true);
    } finally {
      review.remove();
    }
  });

  it('closing the screen from a crafting query field leaves the next world key to play', () => {
    const { screen, hooks } = setup();
    const review = document.createElement('section');
    review.innerHTML = '<input aria-label="Query">';
    document.body.append(review);
    Object.assign(hooks, { reviewControls: () => review });
    const bindings = new BindingRegistry(INPUT_BINDINGS);
    const [toggle, interact] = ['ui.inventory-toggle', 'world.interact'].map((id) => bindings.chords(id)[0]!.code);
    const input = new KeyboardInput(bindings);
    input.context = () => ({ context: screen.isOpen ? 'inventory' : 'play', debug: false });
    input.command = ({ action, phase }) => {
      if (action === 'ui.inventory-toggle' && phase === 'down') {
        screen.close();
      }
    };
    const remove = input.install();
    const key = (code: string, phase: 'keydown' | 'keyup') =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent(phase, { code, key: code, bubbles: true, cancelable: true }),
      );
    try {
      screen.selectTab('crafting');
      review.querySelector('input')!.focus();
      key(toggle!, 'keydown');
      key(toggle!, 'keyup');
      expect(screen.isOpen).toBe(false);
      key(interact!, 'keydown');
      expect(input.held('world.interact')).toBe(true);
      key(interact!, 'keyup');
    } finally {
      remove();
      review.remove();
    }
  });

  it('leaves Crafting query arrows to the native field', () => {
    const { screen, hooks } = setup();
    const review = document.createElement('section');
    review.innerHTML = '<input data-inventory-find aria-label="Find">';
    document.body.append(review);
    Object.assign(hooks, { reviewControls: () => review });
    const input = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS));
    const command = vi.fn();
    input.context = () => ({ context: 'inventory', debug: false });
    input.command = command;
    const remove = input.install();
    try {
      screen.selectTab('crafting');
      const field = review.querySelector<HTMLInputElement>('input')!;
      field.focus();
      const event = new KeyboardEvent('keydown', {
        code: 'ArrowDown',
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true,
      });
      field.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(command).not.toHaveBeenCalled();
    } finally {
      remove();
      review.remove();
    }
  });

  it('clears only the active panel’s Find', () => {
    const { root, screen, hooks } = setup();
    const itemFind = root.querySelector<HTMLInputElement>('[data-inventory-find]')!;
    itemFind.value = 'beans';
    itemFind.dispatchEvent(new Event('input', { bubbles: true }));
    let craftQuery = 'recipe';
    const focus = vi.fn();
    Object.assign(hooks, {
      activeFind: () => ({
        focus,
        clear: () => {
          craftQuery = '';
        },
      }),
    });
    screen.selectTab('crafting');
    screen.onAction('inventory.find');
    screen.onAction('inventory.clear-find');
    expect(focus).toHaveBeenCalledOnce();
    expect(craftQuery).toBe('');
    screen.selectTab('items');
    expect(itemFind.value).toBe('beans');
  });

  it('uses rebound navigation from a query field and leaves native caret keys alone', () => {
    const { root, screen, lastPayload } = setup();
    const bindings = new BindingRegistry(INPUT_BINDINGS);
    expect(bindings.rebind('inventory.control-next', [{ code: 'Insert' }])).toBeUndefined();
    const input = new KeyboardInput(bindings);
    input.context = () => ({ context: 'inventory', debug: false });
    input.command = ({ action, phase }) => {
      if (phase === 'down') {
        screen.onAction(action);
      }
    };
    const remove = input.install();
    const field = root.querySelector<HTMLInputElement>('[data-inventory-find]')!;
    const key = (code: string, shiftKey = false) => {
      const down = new KeyboardEvent('keydown', { code, key: code, shiftKey, bubbles: true, cancelable: true });
      document.activeElement!.dispatchEvent(down);
      document.activeElement!.dispatchEvent(new KeyboardEvent('keyup', { code, shiftKey, bubbles: true }));
      return down;
    };
    try {
      field.focus();
      expect(key('Home').defaultPrevented).toBe(false);
      expect(key('End').defaultPrevented).toBe(false);
      expect(key('PageDown').defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(field);
      expect(key('Insert').defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(root.querySelector('[data-put-target]'));
      field.focus();
      expect(key('Enter', true).defaultPrevented).toBe(true);
      expect(document.activeElement).not.toBe(field);
      expect(lastPayload()).toBeUndefined();
    } finally {
      remove();
    }
  });
});

/** A light and a tool, each with what its consumable slot takes: one card slot serves both. */
const DEVICES = [
  { device: 'flashlight', consumable: 'aa_battery' },
  { device: 'blowtorch', consumable: 'gas_canister' },
] as const;

/** Lays the device on the ground with a consumable fitted, fitting one when it comes empty. */
const groundDevice = (inv: Inventory, device: string, consumable: string) => {
  const item = inv.create(device);
  if (!inv.add(item, { kind: 'pile', pos: [0, 0, 0] })) {
    throw new Error(`Fixture could not place the ${device} on the ground`);
  }
  if (!item.slots?.consumable) {
    inv.fitSlot(item, CONSUMABLE_SLOT, inv.create(consumable));
  }
  return { item, fitted: item.slots!.consumable! };
};

function setup(
  contentRegistry = registry,
  handedness: 'left' | 'right' = 'right',
  character = new Character(contentRegistry, { handedness }),
  inv = new Inventory(contentRegistry, undefined, undefined, character),
) {
  document.body.innerHTML = '<div id="inventory" hidden></div><div id="inventory-drag-root"></div>';
  const queue = new HandlingQueue(inv);
  const quickbar = new Quickbar();
  const jeans = inv.create('jeans');
  const hoodie = inv.create('hoodie');
  const beans = inv.create('canned_beans');
  if (
    !(
      inv.add(jeans, { kind: 'worn' }) &&
      inv.add(hoodie, { kind: 'worn' }) &&
      inv.add(beans, { kind: 'hand', side: 'right' })
    )
  ) {
    throw new Error('Inventory UI fixture cannot place its worn and held items');
  }
  const furnitureDef = [...registry.furniture.values()].find((def) => def.container && !def.container.accepts);
  if (!furnitureDef) {
    throw new Error('expected shipped searchable furniture');
  }
  const entity = inv.entities.add({ type: furnitureDef.id, pos: [1, 0, 0], size: [1, 1, 1], facing: 'n' });
  if (!entity) {
    throw new Error('expected the shipped container to be added');
  }
  const searching = new Set<typeof entity>();
  const body = new Body(BODY_TUNING_FIXTURE);
  queue.registerAction('furniture.search', () => {
    searching.delete(entity);
    inv.entities.markSearched(entity);
  });
  const notices: string[] = [];
  const refusals: string[] = [];
  let needs = 'health 100% · stamina 100% · food 100% · water 100% · fatigue 0';
  let lastPayload: ReplayActionPayload | undefined;
  let workHandler = (_uid: number, _operation: WorkOperation): string | undefined => undefined;
  let loadHandler = (_deviceUid: number, _consumableUid: number): string | undefined => undefined;
  let alarm: { gameHour: number | undefined } | undefined;
  const commandOwners: ReplayCommandOwners = {
    inventory: inv,
    queue,
    quickbar,
    operateVehiclePart: () => undefined,
    enterSeat: () => undefined,
    moveSeat: () => undefined,
    seatDoorway: () => undefined,
    craftTakeApartCell: () => undefined,
    cutCell: () => undefined,
    search: (uid) => {
      if (uid !== entity.uid || entity.searched || searching.has(entity)) {
        return;
      }
      searching.add(entity);
      queue.enqueueAction('furniture.search', 'Search furniture', 5);
    },
    work: (uid, operation) => workHandler(uid, operation),
    loadConsumable: (deviceUid, consumableUid) => loadHandler(deviceUid, consumableUid),
    unloadConsumable: () => undefined,
    toHands: (uid, feet) => toHands(inv, queue, inv.itemByUid(uid)!, feet),
    wieldOrPocket: (uid, feet) => wieldOrPocket(inv, queue, inv.itemByUid(uid)!, feet),
    pickup: () => undefined,
    interact: () => undefined,
    lift: () => undefined,
    useFurniture: () => undefined,
    fire: () => undefined,
    process: () => undefined,
    slide: () => undefined,
    place: () => undefined,
    turn: () => undefined,
    tip: () => undefined,
    clearDownedBody: () => undefined,
    craftStart: () => undefined,
    craftRepairEntity: () => undefined,
    craftRepairCell: () => undefined,
    craftTakeApartEntity: () => undefined,
    craftServicePart: () => undefined,
    craftContinue: () => undefined,
    craftStop: () => undefined,
    wait: () => undefined,
    setWakeGameHour: (gameHour) => {
      alarm = alarm && { gameHour };
    },
    cancelItemThrow: () => undefined,
    throwItem: () => undefined,
    cancelCast: () => undefined,
    commitCast: () => undefined,
  };
  const hooks = {
    bindings: inputBindings,
    reach: bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: inv,
      position: [0, 0, 0],
      blockSize: 1,
      clock: BASE_CLOCK,
    }),
    feet: () => [0, 0, 0] as [number, number, number],
    nearby: () => [...inv.piles.values()],
    distance: () => 0,
    containers: () => [entity],
    entityDistance: (_entity: typeof entity) => 1,
    vehicleDistance: () => 1,
    dispatch: (payload: ReplayActionPayload) => {
      lastPayload = payload;
      return applyReplayActionPayload(payload, commandOwners);
    },
    searching: (target: typeof entity) => searching.has(target),
    notice: (text: string) => notices.push(text),
    refusal: (text: import('@skelly/engine/text').ActionRefusal) =>
      refusals.push(typeof text === 'string' ? text : text.reason),
    describe: (_item: typeof beans) => ['test description'],
    workOptions: (_uid: number): WorkOption[] => [],
    character: () => character,
    body: () => body,
    needs: () => needs,
    wakeGameHour: () => alarm,
    actionRefusal: () => body.actionRefusal,
    attachmentCandidates: (_firearmUid: number, _slotId: string) => [{ item: beans }],
  };
  const root = document.querySelector<HTMLElement>('#inventory')!;
  const screen = new InventoryScreen(root, inv, () => queue, hooks);
  screen.open();
  return {
    root,
    screen,
    inv,
    queue,
    quickbar,
    entity,
    searching,
    beans,
    notices,
    refusals,
    hooks,
    commandOwners,
    body,
    character,
    lastPayload: () => lastPayload,
    setWorkHandler: (handler: typeof workHandler) => {
      workHandler = handler;
    },
    setLoadHandler: (handler: typeof loadHandler) => {
      loadHandler = handler;
    },
    setNeeds: (value: string) => {
      needs = value;
    },
    carryAlarm: () => {
      alarm = { gameHour: undefined };
    },
  };
}

it.each(['craft', 'repair'])('names the product of inspected paused %s work, never the recipe id', (kind) => {
  const id = 'fixture_paused_recipe';
  const product = 'fixture_paused_product';
  const stock = 'fixture_paused_stock';
  const content = baseRegistryWith(
    fixtureSources([
      {
        source: 'paused-work',
        data: {
          items: [
            { id: product, name: 'Fixture thing', category: 'material', size: [1, 1], weight: 1 },
            { id: stock, name: 'Fixture stock', category: 'material', size: [1, 1], weight: 1 },
          ],
          recipes: [
            {
              id,
              ...(kind === 'repair' ? { kind, repair: { skill: 'crafting', amount: 0.2, perSkill: 0 } } : {}),
              result: { item: product, count: 1 },
              timeGameMinutes: 1,
              skills: {},
              qualities: {},
              components: [[{ item: stock, count: 1 }]],
            },
          ],
        },
      },
    ]),
  );
  const character = new Character(content);
  character.initializeProgression({}, [id]);
  const { screen, inv, root, hooks } = setup(content, 'right', character);
  // Starting work needs free hands.
  expect(inv.move(inv.hands.right!, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
  expect(inv.add(inv.create(stock), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
  const target = inv.create(product);
  target.condition = 0.5;
  expect(inv.add(target, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
  const result = planCraft(content.recipes.get(id)!, hooks.reach(), character);
  if (!('plan' in result)) {
    throw new Error(result.missing.reason);
  }
  // The inventory refuses work a save could not hold; with no action started, it is paused.
  const work = inv.beginWork(
    result.plan,
    kind === 'repair' ? { target: { kind: 'item', uid: target.uid }, amount: 0.2 } : undefined,
  )!;
  expect(work).toBeDefined();

  screen.selected = work;
  screen.update();

  const details = root.querySelector('.inv-details')!.textContent;
  const text = claimed(content.ui, 'interface')!.screenText;
  const name = kind === 'repair' ? fillText(text.crafting.repairName, { item: 'Fixture thing' }) : 'Fixture thing';
  expect(details).not.toContain(id);
  expect(details).toContain(fillText(text.inventory.recipe, { recipe: name }));
});

it('derives wear slot labels, visibility and code-unit tie order from registry metadata', () => {
  const slots = [
    { id: 'fixture_z', label: 'Fixture Z', visibility: 'always' as const, order: -20 },
    { id: 'fixture_a', label: 'Fixture A', visibility: 'always' as const, order: -20 },
    { id: 'constructor', label: 'Fixture constructor', visibility: 'occupied' as const, order: -30 },
    { id: '__proto__', label: 'Fixture prototype', visibility: 'occupied' as const, order: -30 },
    { id: 'fixture_first', label: 'Fixture first', visibility: 'always' as const, order: -40 },
  ];
  const content = wearSlotsLookRegistry([
    {
      source: 'fixture-wear-presentation',
      data: {
        wearSlots: slots.map(({ id, label, visibility, order }) => ({
          id,
          label,
          attachmentFrames: ['torso'],
          inventory: { visibility, order },
          selfView: 'frame',
        })),
        items: slots
          .filter(({ visibility }) => visibility === 'occupied')
          .map(({ id, label }) => ({
            id: `item_${id}`,
            name: label,
            category: 'clothing',
            size: [1, 1],
            weight: 1,
            workInProgress: false,
            wearable: { slot: id, encumbrance: 0 },
          })),
      },
    },
  ]);
  const authored = content.items.get('fixture_survey_pack')!;
  const authoredSlot = content.wearSlots.get(authored.wearable!.slot)!;
  const { root, inv, screen } = setup(content);
  const labels = () =>
    [...root.querySelectorAll('.inv-slot-label')]
      .map((node) => node.textContent)
      .filter((label) => label === authoredSlot.label || slots.some((slot) => slot.label === label));
  expect(labels()).toEqual(['Fixture first', 'Fixture A', 'Fixture Z']);
  const occupiedItems = [
    authored,
    ...slots.filter(({ visibility }) => visibility === 'occupied').map(({ id }) => content.items.get(`item_${id}`)!),
  ];
  for (const definition of occupiedItems) {
    const slot = content.wearSlots.get(definition.wearable!.slot)!;
    const item = inv.create(definition.id);
    expect(inv.add(item, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    expect(inv.move(item, { kind: 'worn' }).ok).toBe(true);
    screen.selected = item;
    screen.update();
    expect(root.querySelector('[data-pane="details"]')!.textContent).toContain(
      fillText(claimed(content.ui, 'interface')!.screenText.inventory.worn, {
        slot: slot.label,
        encumbrance: String(definition.wearable!.encumbrance),
      }),
    );
    expect(labels()).toEqual(['Fixture first', slot.label, 'Fixture A', 'Fixture Z']);
    expect(inv.move(item, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    screen.update();
    expect(labels()).not.toContain(slot.label);
  }
  for (const id of ['constructor', '__proto__']) {
    const item = inv.create(`item_${id}`);
    expect(inv.add(item, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    expect(inv.move(item, { kind: 'worn' }).ok).toBe(true);
  }
  screen.update();
  expect(labels()).toEqual(['Fixture first', 'Fixture prototype', 'Fixture constructor', 'Fixture A', 'Fixture Z']);
});

it('keeps a model-less item as a text tile when pictures are enabled', () => {
  const fixture = buildRegistry([
    {
      source: 'text-tile',
      data: {
        items: [
          {
            id: 'text_tile',
            workInProgress: false,
            name: 'Text tile',
            category: 'misc',
            weight: 1,
            size: [1, 1],
          },
        ],
      },
    },
  ]);
  expect(fixture.issues).toEqual([]);
  const merged = { ...registry, items: new Map([...registry.items, ...fixture.registry.items]) };
  const test = setup(merged);
  const item = test.inv.create('text_tile');
  expect(test.inv.add(item, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
  Object.assign(test.hooks, {
    pictures: new ItemPictures(
      merged,
      {
        has: () => true,
        groundLook: () => new Group(),
      },
      2,
      { painter: { paint: () => 'still', view: vi.fn(), dispose: vi.fn() } },
    ),
  });
  test.screen.update();
  const tile = test.root.querySelector(`[data-uid="${item.uid}"]`)!;
  expect(tile.querySelector('.inv-item-name')!.textContent).toBe('Text tile');
  expect(tile.querySelector('img')).toBeNull();
});

it.each([
  ['inventory.hands', 'inventory.offhand'],
  ['inventory.find', 'inventory.clear-find'],
  ['inventory.put-target', 'inventory.select-target'],
  ['inventory.take', 'inventory.take-all-like'],
])('classifies %s as tap on release or hold without running both verbs', (tap, hold) => {
  const { screen, inv } = setup();
  const action = vi.spyOn(screen, 'onAction').mockReturnValue(true);
  const start = performance.now();
  const threshold = inv.registry.inventory.get(fixtureIds.player)!.keyHoldRealSeconds * 1000;
  screen.onInputCommand({ action: tap, phase: 'down', at: start });
  screen.update(start + threshold / 2);
  expect(action).not.toHaveBeenCalled();
  screen.onInputCommand({ action: tap, phase: 'up', at: start + threshold / 2 });
  expect(action.mock.calls).toEqual([[tap]]);
  action.mockClear();
  screen.onInputCommand({ action: tap, phase: 'down', at: start });
  screen.update(start + threshold);
  screen.update(start + threshold * 2);
  screen.onInputCommand({ action: tap, phase: 'up', at: start + threshold * 2 });
  expect(action.mock.calls).toEqual([[hold]]);
  action.mockClear();
  screen.onInputCommand({ action: tap, phase: 'down', at: start });
  screen.cancelInput();
  screen.onInputCommand({ action: tap, phase: 'up', at: start + threshold / 2 });
  expect(action).not.toHaveBeenCalled();
  screen.close();
});

describe('inventory screen Lit rendering', () => {
  it.each(['right', 'left'] as const)(
    'holds an item in the %s-dominant character’s offhand through ordinary handling',
    (handedness) => {
      const t = setup(registry, handedness);
      const item = t.inv.create('chocolate_bar');
      expect(t.inv.add(item, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
      t.screen.update();
      t.screen.selected = item;
      t.screen.onAction('inventory.offhand');
      expect(t.lastPayload()).toMatchObject({
        kind: 'inventory.move',
        target: { kind: 'hand', side: handedness === 'right' ? 'left' : 'right' },
      });
      expect(t.inv.locate(item)?.kind).toBe('pile');
      t.queue.tick(t.queue.remaining);
      expect(t.inv.locate(item)).toMatchObject({ kind: 'hand', side: handedness === 'right' ? 'left' : 'right' });
    },
  );

  it('double-clicks an item through the locked pointer adapter without also taking it on a single click', () => {
    const t = setup();
    const item = t.inv.create('chocolate_bar');
    expect(t.inv.add(item, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    t.screen.update();
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const input = { locked: true, menuPointer: true, cursorX: 100, cursorY: 100, moveMenuCursor: () => undefined };
    const adapter = mountMenuPointer({ input, canvas, cursor: document.createElement('div') });
    const node = t.root.querySelector(`[data-uid="${item.uid}"]`)!;
    const hit = vi.spyOn(document, 'elementFromPoint').mockReturnValue(node);
    try {
      canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, detail: 1 }));
      expect(t.queue.jobs).toEqual([]);
      canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, button: 0, detail: 2 }));
      expect(t.lastPayload()).toMatchObject({ kind: 'inventory.wield-or-pocket', itemUid: item.uid });
      t.queue.tick(t.queue.remaining);
      expect(t.inv.locate(item)).toMatchObject({ kind: 'hand', side: 'right' });
    } finally {
      input.locked = false;
      adapter.releaseCaptures();
      hit.mockRestore();
      t.screen.close();
    }
  });

  it('drops a packed floor stack onto the visible stack at its stored spot', () => {
    const items = new Map(registry.items);
    items.set('fixture_floor_stack', {
      id: 'fixture_floor_stack',
      workInProgress: false,
      name: 'Fixture floor stack',
      category: 'material',
      weight: 1,
      size: [1, 1],
      stack: 4,
    });
    const inventory = new Inventory({ ...registry, items });
    const pos: [number, number, number] = [0, 0, 0];
    const hiddenFirst = inventory.create('fixture_floor_stack');
    const visibleStack = inventory.create('fixture_floor_stack', 2);
    if (
      !(
        inventory.add(hiddenFirst, { kind: 'pile', pos, at: { x: 0, y: 0, rotated: false } }) &&
        inventory.add(visibleStack, { kind: 'pile', pos, at: { x: 1, y: 0, rotated: false } })
      )
    ) {
      throw new Error('Could not create packed floor drop fixture');
    }
    inventory.consume(hiddenFirst);
    const dragged = inventory.create('fixture_floor_stack');
    if (!inventory.add(dragged, { kind: 'hand', side: 'left' })) {
      throw new Error('Could not hold packed floor drop fixture');
    }

    const target = targetForPackedFloorDrop(inventory, dragged, pos, visibleStack);
    expect(target).toEqual({ kind: 'pile', pos, at: { x: 1, y: 0, rotated: false } });
    const plan = inventory.plan(dragged, target);
    if (!plan.ok) {
      throw new Error(`Visible floor stack refused its matching drop: ${plan.reason}`);
    }
    expect(plan.merge).toBe(visibleStack);
  });

  it('drops onto the visible packed floor item at its stored spot to swap', () => {
    const items = new Map(registry.items);
    items.set('fixture_floor_dragged', {
      id: 'fixture_floor_dragged',
      workInProgress: false,
      name: 'Fixture dragged item',
      category: 'material',
      weight: 1,
      size: [1, 1],
    });
    items.set('fixture_floor_target', {
      id: 'fixture_floor_target',
      workInProgress: false,
      name: 'Fixture target item',
      category: 'material',
      weight: 1,
      size: [1, 1],
    });
    const inventory = new Inventory({ ...registry, items });
    const pos: [number, number, number] = [0, 0, 0];
    const hiddenFirst = inventory.create('fixture_floor_dragged');
    const visibleTarget = inventory.create('fixture_floor_target');
    if (
      !(
        inventory.add(hiddenFirst, { kind: 'pile', pos, at: { x: 0, y: 0, rotated: false } }) &&
        inventory.add(visibleTarget, { kind: 'pile', pos, at: { x: 1, y: 0, rotated: false } })
      )
    ) {
      throw new Error('Could not create packed floor swap fixture');
    }
    inventory.consume(hiddenFirst);
    const dragged = inventory.create('fixture_floor_dragged');
    if (!inventory.add(dragged, { kind: 'hand', side: 'left' })) {
      throw new Error('Could not hold packed floor swap fixture');
    }

    const target = targetForPackedFloorDrop(inventory, dragged, pos, visibleTarget);
    expect(target).toEqual({ kind: 'pile', pos, at: { x: 1, y: 0, rotated: false } });
    expect(inventory.plan(dragged, target)).toMatchObject({ ok: true, swap: visibleTarget, at: { x: 1, y: 0 } });
  });

  it('shows distinct item names in grid cells and uses the same name in the drag ghost', () => {
    const items = new Map(registry.items);
    const alphaName = 'Can of beans';
    const betaName = 'Box of matches';
    items.set('fixture_inventory_alpha', {
      id: 'fixture_inventory_alpha',
      workInProgress: false,
      name: alphaName,
      category: 'medical',
      weight: 1,
      size: [1, 1],
    });
    items.set('fixture_inventory_beta', {
      id: 'fixture_inventory_beta',
      workInProgress: false,
      name: betaName,
      category: 'medical',
      weight: 1,
      size: [1, 1],
    });
    const { root, screen, inv } = setup({ ...registry, items });
    const alpha = inv.create('fixture_inventory_alpha');
    const beta = inv.create('fixture_inventory_beta');
    const handItem = inv.create('fixture_inventory_alpha');
    const pos: [number, number, number] = [1, 0, 0];
    if (
      !(
        inv.add(alpha, { kind: 'pile', pos, at: { x: 0, y: 0, rotated: false } }) &&
        inv.add(beta, { kind: 'pile', pos, at: { x: 1, y: 0, rotated: false } }) &&
        inv.add(handItem, { kind: 'hand', side: 'left' })
      )
    ) {
      throw new Error('Could not place inventory display fixtures');
    }
    screen.update();

    const cells = [alpha, beta].map((item) => root.querySelector<HTMLElement>(`.inv-item[data-uid="${item.uid}"]`)!);
    const names = cells.map((cell) => cell.querySelector('.inv-item-name')?.textContent?.trim() ?? '');
    const handNode = root.querySelector<HTMLElement>(`.inv-item-slot[data-uid="${handItem.uid}"]`);
    expect(names[0]).not.toBe(names[1]);
    expect(cells[0]!.title.startsWith(alphaName)).toBe(true);
    expect(cells[1]!.title.startsWith(betaName)).toBe(true);
    expect(handNode?.querySelector('.inv-item-name')?.textContent).toBe(inv.name(handItem));

    cells[0]!.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 }),
    );
    globalThis.window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 30, clientY: 10 }),
    );
    const ghost = document.querySelector<HTMLElement>('.inv-ghost');
    expect(ghost?.textContent?.trim()).toBe(names[0]);
    globalThis.window.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1, clientX: 30, clientY: 10 }),
    );
    screen.close();
  });

  it('opens the view-only item viewer on the view press over a card and closes it with state unchanged', () => {
    const test = setup();
    const { root, screen, inv, queue, beans } = test;
    const model = vi.fn(() => new Group());
    const disposeModel = vi.fn();
    const pictures = { version: 0, picture: () => undefined };
    Object.assign(test.hooks, { pictures, itemView: { model, view: vi.fn(), disposeModel } });
    // Selected, so a drop that leaked past the viewer would move it.
    screen.selected = beans;
    screen.update();
    const viewPress = inputBindings.chords('inventory.view-item')[0]!;
    const button = Number(viewPress.code.replace('Mouse', ''));
    const before = { state: inv.snapshotState(), selected: screen.selected, jobs: queue.jobs.length };
    const covered = root.querySelector<HTMLButtonElement>('button.inv-option')!;
    covered.focus();
    expect(document.activeElement).toBe(covered);

    root.querySelector<HTMLElement>(`[data-uid="${beans.uid}"]`)!.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        button,
        pointerId: 1,
        shiftKey: viewPress.modifier === 'shift',
      }),
    );
    expect(screen.viewedUid).toBe(beans.uid);
    expect(model).toHaveBeenLastCalledWith(beans);
    const viewer = root.querySelector(`.inv-viewer[data-item-viewer="${beans.uid}"]`);
    expect(viewer).not.toBeNull();
    // Focus leaves the covered button, which stays out of reach through a redraw.
    expect(document.activeElement).toBe(viewer);
    pictures.version += 1;
    screen.update();
    expect(covered.closest('[inert]')).not.toBeNull();
    expect(viewer!.closest('[inert]')).toBeNull();

    // The viewer swallows item keys while open.
    expect(screen.onAction('inventory.drop')).toBe(true);
    screen.update();
    expect(screen.viewedUid).toBe(beans.uid);

    root.querySelector<HTMLButtonElement>('[data-action="viewer.close"]')!.click();
    expect(screen.viewedUid).toBeUndefined();
    expect(root.querySelector('.inv-viewer')).toBeNull();
    expect(root.querySelector('[inert]')).toBeNull();
    expect(document.activeElement).toBe(covered);
    expect({ state: inv.snapshotState(), selected: screen.selected, jobs: queue.jobs.length }).toEqual(before);
    expect(model.mock.results.length).toBeGreaterThan(1);
    expect(disposeModel.mock.calls.map(([disposed]) => disposed)).toEqual(model.mock.results.map(({ value }) => value));
    screen.close();
  });

  it('turns the model on a left drag', () => {
    const test = setup();
    const { root, screen, beans } = test;
    const view = vi.fn();
    Object.assign(test.hooks, { itemView: { model: () => new Group(), view, disposeModel: vi.fn() } });
    screen.update();
    root
      .querySelector<HTMLElement>(`[data-uid="${beans.uid}"]`)!
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 1, pointerId: 1 }));
    expect(screen.viewedUid).toBe(beans.uid);
    const yaw = () => view.mock.lastCall![1].yaw;
    const opened = yaw();
    root
      .querySelector('.inv-viewer-canvas')!
      .dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 }),
      );
    globalThis.window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 40, clientY: 10 }),
    );
    expect(screen.viewedUid).toBe(beans.uid);
    expect(yaw()).not.toBe(opened);
    screen.close();
  });

  // The browser breaks and clips a grid name (style.css, `.inv-item-name`), so the screen hands it the whole name.
  it('renders whole grid names and runs tall items along the long edge', () => {
    const items = new Map(registry.items);
    const fixtures = [
      { id: 'fixture_tall_name', name: 'Fixture baseball bat', size: [1, 4] as [number, number] },
      {
        id: 'fixture_long_word_name',
        name: 'Fixture extraordinarilylongword',
        size: [1, 1] as [number, number],
      },
    ];
    for (const fixture of fixtures) {
      items.set(fixture.id, {
        id: fixture.id,
        workInProgress: false,
        name: fixture.name,
        category: 'misc',
        weight: 1,
        size: fixture.size,
      });
    }
    const { root, screen, inv } = setup({ ...registry, items });
    const position: [number, number, number] = [1, 0, 0];
    const placed = fixtures.map((fixture, x) => {
      const item = inv.create(fixture.id);
      if (!inv.add(item, { kind: 'pile', pos: position, at: { x, y: 0, rotated: false } })) {
        throw new Error(`Could not place ${fixture.id} display fixture`);
      }
      return { fixture, item };
    });
    screen.update();

    for (const { fixture, item } of placed) {
      const node = root.querySelector<HTMLElement>(`.inv-item[data-uid="${item.uid}"]`)!;
      expect(node.querySelector('.inv-item-name')?.textContent).toBe(fixture.name);
      expect(node.classList.contains('inv-item-tall')).toBe(fixture.size[1] > fixture.size[0]);
    }
    screen.close();
  });

  it('marks successful and refused drop previews with distinct shapes', () => {
    const { root, screen, beans } = setup();
    const beansSlot = root.querySelector<HTMLElement>(`.inv-item-slot[data-uid="${beans.uid}"]`)!;
    const floorGrid = root.querySelector<HTMLElement>('.inv-grid[data-target^="pile:"]')!;
    const wornSlot = root.querySelector<HTMLElement>('.inv-slot-worn[data-target]')!;
    let hitTarget: HTMLElement = floorGrid;
    const hitTest = vi.spyOn(document, 'elementsFromPoint').mockImplementation(() => [hitTarget]);

    beansSlot.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 }),
    );
    globalThis.window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 30, clientY: 10 }),
    );
    expect(floorGrid.dataset.dropShape).toBe('will-land');
    const acceptedMark = floorGrid.dataset.dropMark ?? '';
    expect(acceptedMark).not.toBe('');

    hitTarget = wornSlot;
    globalThis.window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 30, clientY: 10 }),
    );
    expect(wornSlot.dataset.dropShape).toBe('blocked');
    const refusedMark = wornSlot.dataset.dropMark ?? '';
    expect(refusedMark).not.toBe('');
    expect(refusedMark).not.toBe(acceptedMark);
    globalThis.window.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1, clientX: 30, clientY: 10 }),
    );
    hitTest.mockRestore();
    screen.close();
  });

  it('opens directly on a requested tab and remembers it across toggles', () => {
    const { screen, root } = setup();
    screen.close();
    screen.openOnTab('skills');
    expect(screen.isOpen).toBe(true);
    screen.close();
    screen.open();

    expect(screen.activeTab).toBe('skills');
    expect(root.querySelector<HTMLElement>('[data-tab-panel="skills"]')?.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>('[data-tab-panel="items"]')?.hidden).toBe(true);
  });

  it('opens Repair only for a pinned target and forgets it when the screen closes', () => {
    const { screen, root, entity } = setup();
    expect(root.querySelector('[data-tab="repair"]')).toBeNull();
    screen.selectTab('crafting');
    screen.openWorldWork(entity.uid, 'repair');
    expect(screen.repairTarget).toBe(entity);
    expect(screen.activeTab).toBe('repair');
    expect(root.querySelector('[data-tab="repair"][aria-selected="true"]')).not.toBeNull();
    expect(document.body.classList.contains('inventory-tab-repair')).toBe(true);
    screen.close();
    expect(screen.repairTarget).toBeUndefined();
    screen.open();
    expect(screen.activeTab).toBe('crafting');
    expect(root.querySelector('[data-tab="repair"]')).toBeNull();
    screen.close();
  });

  it('drops the ephemeral view when its target disappears', () => {
    const { screen, root, inv, entity } = setup();
    screen.openWorldWork(entity.uid, 'repair');
    inv.entities.remove(entity);
    screen.update();
    expect(screen.repairTarget).toBeUndefined();
    expect(screen.activeTab).toBe('items');
    expect(root.querySelector('[data-tab="repair"]')).toBeNull();
    expect(document.body.classList.contains('inventory-tab-repair')).toBe(false);
    screen.close();
  });

  it('discards a cell review when replacement puts the same rubble kind back there', () => {
    const { screen, inv } = setup();
    const world = new World();
    const cell: [number, number, number] = [0, 1, 0];
    const material = [...registry.blockMaterials.values()].find(
      (row) => 'block' in row.fallsTo && registry.blocks[registry.blockIds.get(row.fallsTo.block)!]?.solid,
    )!;
    if (!('block' in material.fallsTo)) {
      throw new Error('Fixture needs a block fall result');
    }
    const rubble = registry.blockIds.get(material.fallsTo.block)!;
    world.setBlock(...cell, rubble);
    inv.rubble = worldRubbleClearing(world, registry);
    screen.openCellWork(cell, 'take_apart');
    expect(screen.activeTab).toBe('repair');
    const review = screen.cellWork;
    expect(review).toBeDefined();
    expect(screen.repairTarget).toBeUndefined();
    screen.update();
    expect(screen.cellWork).toBe(review);
    world.setBlock(...cell, 0);
    world.setBlock(...cell, rubble);
    screen.update();
    expect(screen.cellWork).toBeUndefined();
    expect(screen.activeTab).toBe('items');
    screen.close();
  });

  it('keeps a find filter while blurred and routes inventory keys to its items', () => {
    const { screen, root, beans, lastPayload } = setup();
    const keyboard = new KeyboardInput(inputBindings);
    keyboard.context = () => ({ context: 'inventory', debug: false });
    keyboard.command = (command) => {
      if (!screen.onInputCommand(command) && command.phase === 'down') {
        screen.onAction(command.action);
      }
    };
    const remove = keyboard.install();
    try {
      screen.onAction('inventory.find');
      const field = root.querySelector<HTMLInputElement>('[data-inventory-find]')!;
      const query = root.querySelector<HTMLElement>(`.inv-item[data-uid="${beans.uid}"] .inv-item-name`)!.textContent!;
      const press = (code: string, key = code) => {
        const event = new KeyboardEvent('keydown', { code, key, bubbles: true, cancelable: true });
        field.dispatchEvent(event);
        field.dispatchEvent(new KeyboardEvent('keyup', { code, key, bubbles: true }));
        return event;
      };
      // A KeyQ code types "q"; named keys carry their code as their key.
      const keyOf = (code: string) => (code.startsWith('Key') ? code.slice('Key'.length).toLowerCase() : code);
      /** Presses an action's first bound chord outside the field. */
      const pressBound = (action: string) => {
        const { code } = inputBindings.chords(action)[0]!;
        const event = new KeyboardEvent('keydown', { code, key: keyOf(code), bubbles: true, cancelable: true });
        globalThis.dispatchEvent(event);
        globalThis.dispatchEvent(new KeyboardEvent('keyup', { code, key: keyOf(code), bubbles: true }));
        return event;
      };
      // The item-list actions' bound keys that type a character into the field.
      const typedCodes = ['inventory.previous', 'inventory.next', 'inventory.hands'].flatMap((action) =>
        inputBindings
          .chords(action)
          .filter(({ code, modifier }) => !modifier && keyOf(code).length === 1)
          .map(({ code }) => code),
      );
      expect(typedCodes.length).toBeGreaterThan(0);
      expect(press('ArrowDown').defaultPrevented).toBe(true);
      expect(screen.selected).toBe(beans);
      expect(press('ArrowDown').defaultPrevented).toBe(true);
      expect(screen.selected).not.toBe(beans);
      expect(press('ArrowUp').defaultPrevented).toBe(true);
      expect(screen.selected).toBe(beans);
      for (const [code, key] of [
        ['ArrowLeft', 'ArrowLeft'],
        ['ArrowRight', 'ArrowRight'],
        ['Home', 'Home'],
        ['End', 'End'],
      ]) {
        expect(press(code!, key!).defaultPrevented).toBe(false);
        expect(screen.selected).toBe(beans);
      }
      const beforeEnter = lastPayload();
      expect(press('Enter', 'Enter').defaultPrevented).toBe(true);
      expect(lastPayload()).toBe(beforeEnter);
      expect(document.activeElement).not.toBe(field);
      pressBound('inventory.best-pocket');
      expect(lastPayload()).toMatchObject({ kind: 'inventory.move', itemUid: beans.uid });
      field.focus();
      expect(press('ArrowDown').defaultPrevented).toBe(true);
      expect(screen.selected).not.toBe(beans);

      field.value = query;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      expect(screen.selected).toBe(beans);
      const payloadBeforeTypingKey = lastPayload();
      for (const code of typedCodes) {
        expect(press(code, keyOf(code)).defaultPrevented, code).toBe(false);
        expect(lastPayload()).toBe(payloadBeforeTypingKey);
      }
      expect(press('Escape', 'Escape').defaultPrevented).toBe(true);
      expect(field.value).toBe(query);
      expect(document.activeElement).not.toBe(field);
      screen.onAction('inventory.find');
      field.value = '';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      expect(press('Escape', 'Escape').defaultPrevented).toBe(true);

      expect(pressBound('inventory.previous').defaultPrevented).toBe(true);
      expect(screen.selected).not.toBe(beans);
      expect(pressBound('inventory.next').defaultPrevented).toBe(true);
      expect(screen.selected).toBe(beans);
      field.value = query;
      field.dispatchEvent(new Event('input', { bubbles: true }));

      expect(pressBound('inventory.hands').defaultPrevented).toBe(true);
      expect(lastPayload()).toMatchObject({ kind: 'inventory.to-hands', itemUid: beans.uid });

      const dimmed = [...root.querySelectorAll<HTMLElement>('.inv-item-unmatched')][0]!;
      const dimmedUid = Number(dimmed.dataset.uid);
      dimmed.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 }));
      globalThis.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1 }));
      expect(screen.selected?.uid).toBe(dimmedUid);

      expect(pressBound('inventory.hands').defaultPrevented).toBe(true);
      expect(lastPayload()).toMatchObject({ kind: 'inventory.to-hands', itemUid: dimmedUid });
      screen.onAction('inventory.clear-find');
      expect(field.value).toBe('');
      expect(root.querySelector('.inv-item-unmatched')).toBeNull();
    } finally {
      remove();
      screen.close();
    }
  });

  it('does not act on an unselected inventory item', () => {
    const { screen, lastPayload } = setup();
    expect(screen.selected).toBeUndefined();
    expect(screen.onAction('inventory.hands')).toBe(true);
    expect(lastPayload()).toBeUndefined();
  });

  it('keys body redraws by displayed values, not live recovery state', () => {
    const { screen, hooks, body, beans } = setup();
    body.impact(0.1, 'torso', { kind: 'blunt' });
    screen.selected = beans;
    const description = vi.spyOn(hooks, 'describe');
    screen.update();
    description.mockClear();
    body.advance(0.000_01);
    screen.update();
    expect(description).not.toHaveBeenCalled();
  });

  it('records selection inspection for the next tick but never records a passive repaint', () => {
    const { screen, hooks, beans, inv, commandOwners } = setup();
    const pendingPlayerTickActions = new PlayerTickActions();
    const recorder = { queueAction: vi.fn() };
    const inspect = vi.fn();
    const owners = { ...commandOwners, inspect };
    hooks.dispatch = createScreenCommandDispatcher({
      isReplaying: () => false,
      inputRecorder: () => recorder,
      inputContext: () => 'inventory',
      pendingPlayerTickActions,
      apply: (command) => applyReplayActionPayload(command, owners),
      inventory: inv,
      notice: hooks.notice,
      refusal: hooks.refusal,
    });
    screen.selected = beans;
    screen.update();
    const payload = { kind: 'inventory.inspect', itemUid: beans.uid };
    expect(isReplayActionPayload(payload)).toBe(true);
    expect(recorder.queueAction).toHaveBeenCalledExactlyOnceWith('inventory.inspect', 'down', 'inventory', { payload });
    expect(inspect).not.toHaveBeenCalled();
    pendingPlayerTickActions.applyAtNextTick();
    expect(inspect).toHaveBeenCalledExactlyOnceWith(beans.uid);
    recorder.queueAction.mockClear();
    inspect.mockClear();
    screen.selectTab('items');
    pendingPlayerTickActions.applyAtNextTick();
    expect(recorder.queueAction).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
    screen.selected = inv.worn.torso;
    screen.update();
    pendingPlayerTickActions.applyAtNextTick();
    expect(inspect).toHaveBeenCalledExactlyOnceWith(inv.worn.torso!.uid);
  });

  it('dims the listed items a typed query misses, and Escape leaves the filter applied', () => {
    const { screen, root, beans } = setup();
    const field = root.querySelector<HTMLInputElement>('[data-inventory-find]')!;
    const tiles = () => [...root.querySelectorAll<HTMLElement>('.inv-item[data-uid]')];
    const dimmed = (tile: HTMLElement) => tile.classList.contains('inv-item-unmatched');
    expect(tiles().length).toBeGreaterThan(1);
    expect(tiles().some(dimmed)).toBe(false);

    expect(screen.onAction('inventory.find')).toBe(true);
    expect(document.activeElement).toBe(field);

    const held = tiles().find((tile) => tile.dataset.uid === String(beans.uid))!;
    field.value = held.querySelector('.inv-item-name')!.textContent!.toUpperCase();
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(dimmed(tiles().find((tile) => tile.dataset.uid === String(beans.uid))!)).toBe(false);
    expect(tiles().some(dimmed)).toBe(true);

    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(field.value).not.toBe('');
    expect(tiles().some(dimmed)).toBe(true);
    expect(document.activeElement).not.toBe(field);
  });

  it('shows Wait on the Actions tab and dispatches it through the screen owner', () => {
    const { screen, root, lastPayload } = setup();
    screen.selectTab('actions');
    expect(root.querySelector<HTMLElement>('[data-tab-panel="actions"]')?.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>('[data-tab-panel="items"]')?.hidden).toBe(true);
    const panel = root.querySelector<HTMLElement>('[data-tab-panel="actions"]')!;
    const button = panel.querySelector<HTMLButtonElement>('button[data-action="wait"]');
    expect(button).not.toBeNull();
    button!.click();
    expect(lastPayload()).toEqual({ kind: 'action.wait' });
  });
  it('offers a wake hour only while an alarm is carried, stepping it through the replay owner', () => {
    const { screen, root, lastPayload, carryAlarm } = setup();
    screen.selectTab('actions');
    const panel = root.querySelector<HTMLElement>('[data-tab-panel="actions"]')!;
    expect(panel.querySelector('[data-wake-at]')).toBeNull();
    carryAlarm();
    screen.update();
    const shown = () => panel.querySelector('[data-wake-at]')?.textContent;
    const step = (action: 'wake-earlier' | 'wake-later') => {
      panel.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)!.click();
      screen.update();
    };
    const whenRested = shown();
    expect(whenRested).toBeTruthy();
    step('wake-earlier');
    expect(lastPayload()).toEqual({ kind: 'action.wake-hour', gameHour: 23 });
    expect(shown()).not.toBe(whenRested);
    step('wake-later');
    expect(lastPayload()).toEqual({ kind: 'action.wake-hour', gameHour: null });
    expect(shown()).toBe(whenRested);
    step('wake-later');
    expect(lastPayload()).toEqual({ kind: 'action.wake-hour', gameHour: 0 });
  });
  it('routes a hotkey to an open screen before its generic action handler', () => {
    const { screen } = setup();
    const handled = routeModalCommand('ui.inventory-tab-skills', {
      toggleMainMenu: () => undefined,
      readingOpen: false,
      readingAction: () => undefined,
      toggleInventory: () => undefined,
      inventoryTabAction: (action) => {
        const tab = inventoryTabForAction(action);
        if (!tab) {
          return false;
        }
        screen.openOnTab(tab);
        return true;
      },
      screenOpen: screen.isOpen,
      screenAction: (action) => {
        screen.onAction(action);
      },
      mainMenuOpen: false,
      interruptionCommand: () => false,
    });

    expect(handled).toBe(true);
    expect(screen.activeTab).toBe('skills');
  });

  it('lets movement leave a book page after its close callback stops reading', () => {
    let pageClosed = false;
    const handled = routeModalCommand('movement.forward', {
      toggleMainMenu: () => undefined,
      readingOpen: true,
      readingAction: () => {
        throw new Error('Movement should leave the book page');
      },
      readingMovementAction: () => {
        pageClosed = true;
        return true;
      },
      toggleInventory: () => undefined,
      inventoryTabAction: () => false,
      screenOpen: false,
      screenAction: () => undefined,
      mainMenuOpen: false,
      interruptionCommand: () => false,
    });

    expect(pageClosed).toBe(true);
    expect(handled).toBe(false);
  });

  it('keeps live needs in the character-screen header on every tab', () => {
    const { screen, root, setNeeds } = setup();
    const needs = () => root.querySelector<HTMLElement>('.inv-needs')?.textContent;
    expect(needs()).toContain('stamina 100%');

    screen.selectTab('skills');
    expect(needs()).toContain('water 100%');
    screen.selectTab('crafting');
    expect(needs()).toContain('food 100%');

    setNeeds('health 80% · stamina 60% · food 40% · water 20% · fatigue 130');
    screen.update();
    expect(needs()).toContain('fatigue 130');
  });

  it('lists skills by name whatever order they load in', () => {
    const skill = { id: 'fixture_skill_first', name: '!Fixture sorts first' };
    const content = baseRegistryWith([{ source: 'fixture-order', data: { skills: [skill] } }]);
    const panelOrder = (stack: typeof content) => {
      const { screen, root } = setup(stack);
      screen.selectTab('skills');
      return [...root.querySelectorAll<HTMLElement>('[data-skill]')].map(({ dataset }) => dataset.skill!);
    };
    const loaded = [...content.skills.keys()];
    const shown = panelOrder(content);
    expect(shown).not.toEqual(loaded);
    expect(shown.length).toBeGreaterThan(1);
    expect(shown[0]).toBe(skill.id);
    const reversed = { ...content, skills: new Map([...content.skills].reverse()) };
    expect(panelOrder(reversed)).toEqual(shown);
  });

  it('exposes authored skill effects on a focusable label and its tooltip', () => {
    const skill = { id: 'fixture_skill_detail', name: 'Fixture skill', detail: 'Fixture effect.' };
    const content = baseRegistryWith([{ source: 'fixture-detail', data: { skills: [skill] } }]);
    const { screen, root } = setup(content);
    screen.selectTab('skills');
    const label = root.querySelector<HTMLElement>(`[data-skill="${skill.id}"] .fact-detail`)!;
    expect(label.tabIndex).toBe(0);
    const tooltip = label.querySelector<HTMLElement>('[role="tooltip"]')!;
    expect(tooltip.getAttribute('role')).toBe('tooltip');
    expect(tooltip.textContent).toBe(skill.detail);
  });

  it('renders a skill level from the live character progression', () => {
    const { screen, root, character } = setup();
    const [skill] = registry.skills.values();
    if (!skill) {
      throw new Error('The skill screen needs a registry skill fixture');
    }
    screen.selectTab('skills');
    const initialLevel = character.skills[skill.id]!;
    const row = () => root.querySelector<HTMLElement>(`[data-skill="${skill.id}"]`);
    expect(row()?.dataset.level).toBe(String(initialLevel));

    character.awardPractice(skill.id, practiceForNextLevel(registry, initialLevel), SKILL_LEVEL_LEGENDARY);
    screen.update();

    expect(character.skills[skill.id]).toBeGreaterThan(initialLevel);
    expect(row()?.dataset.level).toBe(String(character.skills[skill.id]));
  });

  it('rounds the practice the skills panel shows, so accumulated float noise never reaches its text', () => {
    const { screen, root, character } = setup();
    const [skill] = registry.skills.values();
    if (!skill) {
      throw new Error('The skill screen needs a registry skill fixture');
    }
    // A block absorbing part of a hit awards practice as a product, which is where the tail enters.
    character.awardPractice(skill.id, 2.5 * 0.46);
    screen.selectTab('skills');

    const text = registry.ui.get(fixtureIds.ui)!.screenText.inventory;
    const practice = character.practice[skill.id]!;
    const next = practiceForNextLevel(registry, character.skills[skill.id]!);
    const expected = fillText(text.practice, { practice: decimalText(practice), next: countText(next) });
    const row = root.querySelector<HTMLElement>(`[data-skill="${skill.id}"]`);
    expect(row?.querySelector('.inv-skill-practice')?.textContent).toBe(expected);
    expect(row?.querySelector('.inv-skill-progress')?.getAttribute('aria-valuenow')).toBe(decimalText(practice));
  });
  it('shows the nested battery slot of a mounted light in firearm details', () => {
    const firearmType = firearmCertifying(registry, 'flashlight-mount');
    const mounted = withDefaultMountedLight(registry, firearmType, 'flashlight');
    const { screen, inv, root } = setup(mounted.registry);
    const firearm = inv.create(firearmType);
    if (!inv.add(firearm, { kind: 'pile', pos: [0, 0, 0] })) {
      throw new Error('Fixture firearm could not be placed on the ground');
    }

    screen.selected = firearm;
    screen.update();

    const light = firearm.slots![mounted.fitted.mountedAt]!;
    const battery = root.querySelector<HTMLElement>(`[data-target="consumable:${light.uid}"]`);
    expect(battery?.dataset.occupied).toBe('true');
  });

  it('pours once onto a fixed receiver card, refuses a full receiver, and reverses into the explicit other hand', () => {
    const built = buildRegistry([
      {
        source: 'card-vessels',
        data: {
          liquids: [{ id: 'card_liquid', name: 'Card liquid', densityGramsPerMillilitre: 1 }],
          items: ['source', 'receiver'].map((role) => ({
            id: `card_${role}`,
            name: role,
            category: 'tool',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
            ...(role === 'receiver'
              ? {
                  light: {
                    radius: 1,
                    seenFrom: 1,
                    color: '#ffffff',
                    intensity: 1,
                    liquidFuel: { accepts: ['card_liquid'], microlitresPerGameSecond: 1 },
                    burning: {
                      ignition: 'manual',
                      douse: true,
                      sprint: 'douse',
                      stow: 'douse',
                      drop: 'stay',
                      relight: true,
                    },
                  },
                }
              : {}),
            vessel: {
              capacityMicrolitres: role === 'source' ? 24 : 12,
              accepts: ['card_liquid'],
              initialContents:
                role === 'source'
                  ? { kind: 'filled', liquid: 'card_liquid', volumeMicrolitres: 24 }
                  : { kind: 'empty' },
              pour: { incrementMicrolitres: 2, microlitresPerSimSecond: 4 },
            },
          })),
        },
      },
    ]);
    expect(built.issues).toEqual([]);
    const t = setup({
      ...registry,
      items: new Map([...registry.items, ...built.registry.items]),
      liquids: built.registry.liquids,
    });
    const source = t.inv.create('card_source');
    const receiver = t.inv.create('card_receiver');
    expect(t.inv.consume(t.beans)).toBe(true);
    expect(t.inv.add(source, { kind: 'hand', side: 'left' })).toBe(true);
    expect(t.inv.add(receiver, { kind: 'hand', side: 'right' })).toBe(true);
    const jobs = createPourJobs({
      inventory: t.inv,
      power: undefined,
      reach: t.hooks.reach,
      now: () => simTimestamp(0),
      bodyRefusal: () => undefined,
      handRefusal: () => undefined,
      terrain: noTerrain,
    });
    jobs.bind(t.queue);
    const survival = new Survival(new Simulation({ seed: 1 }), t.inv, t.queue, {
      reach: t.hooks.reach,
      feet: () => ({ kind: 'pile', pos: [0, 0, 0] }),
      pour: jobs.pour,
      notice: () => undefined,
      read: () => undefined,
      readingLight: () => undefined,
    });
    const pours = vi.fn(jobs.pour);
    t.commandOwners.pour = pours;
    const owners = [t.inv.locate(source), t.inv.locate(receiver)];
    const finish = () => {
      for (let step = 0; t.queue.busy && step < 100; step++) {
        t.queue.tick(t.queue.jobs[0]!.duration);
      }
      expect(t.queue.busy).toBe(false);
      t.screen.update();
    };
    const drag = () => {
      t.screen.selected = receiver;
      t.screen.update();
      const slot = t.root.querySelector<HTMLElement>(`[data-target="reservoir:${receiver.uid}"]`)!;
      const hit = vi.spyOn(document, 'elementsFromPoint').mockImplementation(() => [slot]);
      t.root
        .querySelector<HTMLElement>(`.inv-item-slot[data-uid="${source.uid}"], .inv-item[data-uid="${source.uid}"]`)!
        .dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 }),
        );
      t.screen.update();
      expect(t.root.querySelector('.inv-details')?.getAttribute('data-selected-uid')).toBe(String(receiver.uid));
      globalThis.window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 30, clientY: 10 }));
      globalThis.window.dispatchEvent(
        new PointerEvent('pointerup', { button: 0, pointerId: 1, clientX: 30, clientY: 10 }),
      );
      hit.mockRestore();
    };
    t.screen.selected = receiver;
    t.screen.update();
    const readout = () => t.root.querySelector(`[data-target="reservoir:${receiver.uid}"]`)!.textContent;
    const before = readout();
    drag();
    expect(pours).toHaveBeenCalledExactlyOnceWith(source.uid, receiver.uid);
    finish();
    expect(source.liquidContents?.kind).toBe('filled');
    expect(receiver.liquidContents?.kind).toBe('filled');
    expect(readout()).not.toBe(before);
    const filled = t.inv.snapshotState();
    drag();
    expect(pours).toHaveBeenCalledTimes(1);
    expect(t.refusals).toEqual([coreMessage(t.inv.registry, 'liquidReceiverFull')]);
    expect(t.inv.snapshotState()).toEqual(filled);
    expect(survival.use(receiver)).toBeUndefined();
    drag();
    expect(pours).toHaveBeenCalledTimes(1);
    expect(t.refusals.at(-1)).toBe(coreMessage(t.inv.registry, 'stillLit'));
    expect(survival.use(receiver)).toBeUndefined();
    t.screen.update();
    expect(t.root.querySelector<HTMLButtonElement>('.inv-pour')!.disabled).toBe(false);
    t.root.querySelector<HTMLButtonElement>('.inv-pour')!.click();
    expect(pours).toHaveBeenLastCalledWith(receiver.uid, source.uid);
    expect(pours).toHaveBeenCalledTimes(2);
    finish();
    expect(receiver.liquidContents).toEqual({ kind: 'empty' });
    expect(source.liquidContents?.kind).toBe('filled');
    expect([t.inv.locate(source), t.inv.locate(receiver)]).toEqual(owners);
    expect(t.inv.move(source, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    drag();
    expect(pours).toHaveBeenCalledTimes(2);
    expect(t.refusals.at(-1)).toBe(
      coreMessage(t.inv.registry, 'notInHands', { item: t.inv.name(source).toLowerCase() }),
    );
    expect(t.inv.add(t.inv.create(t.beans.type), { kind: 'hand', side: 'left' })).toBe(true);
    t.screen.update();
    const unavailable = t.root.querySelector<HTMLButtonElement>('.inv-pour')!;
    expect(unavailable.disabled).toBe(true);
    expect(unavailable.textContent).toBe(coreLabel(t.inv.registry, 'pour'));
    t.screen.close();
  });

  it.each(DEVICES)('loads $consumable dragged onto the consumable slot of a $device card', ({ device, consumable }) => {
    const t = setup();
    const { item: owner, fitted } = groundDevice(t.inv, device, consumable);
    const spare = t.inv.create(consumable);
    if (!t.inv.add(spare, { kind: 'hand', side: 'left' })) {
      throw new Error(`Fixture could not place the ${consumable} in hand`);
    }
    t.setLoadHandler((deviceUid, consumableUid) =>
      swapConsumable(t.inv, t.inv.itemByUid(deviceUid)!, t.inv.itemByUid(consumableUid)!, () => ({
        kind: 'pile',
        pos: [0, 0, 0],
      })),
    );
    t.screen.selected = owner;
    t.screen.update();
    const slot = t.root.querySelector<HTMLElement>(`[data-target="consumable:${owner.uid}"]`)!;
    const hitTest = vi.spyOn(document, 'elementsFromPoint').mockImplementation(() => [slot]);

    t.root
      .querySelector<HTMLElement>(`.inv-item-slot[data-uid="${spare.uid}"]`)!
      .dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 }),
      );
    globalThis.window.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 30, clientY: 10 }),
    );
    globalThis.window.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1, clientX: 30, clientY: 10 }),
    );
    hitTest.mockRestore();

    expect(t.lastPayload()).toEqual({ kind: 'consumable.load', deviceUid: owner.uid, consumableUid: spare.uid });
    expect(owner.slots?.consumable).toBe(spare);
    expect(t.inv.locate(fitted)?.kind).toBe('pile');
    t.screen.close();
  });

  it.each(DEVICES)(
    'asks to take a fitted $consumable out of the $device card slot when it is dragged to a hand',
    ({ device, consumable }) => {
      const t = setup();
      const { item: owner, fitted } = groundDevice(t.inv, device, consumable);
      t.screen.selected = owner;
      t.screen.update();
      const hand = t.root.querySelector<HTMLElement>('[data-target="hand:left"]')!;
      const hitTest = vi.spyOn(document, 'elementsFromPoint').mockImplementation(() => [hand]);

      t.root
        .querySelector<HTMLElement>(`[data-target="consumable:${owner.uid}"] .inv-item[data-uid="${fitted.uid}"]`)!
        .dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 }),
        );
      globalThis.window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 30, clientY: 10 }),
      );
      globalThis.window.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1, clientX: 30, clientY: 10 }),
      );
      hitTest.mockRestore();

      expect(t.lastPayload()).toEqual({
        kind: 'consumable.unload',
        deviceUid: owner.uid,
        target: { kind: 'hand', side: 'left' },
      });
      t.screen.close();
    },
  );

  it('shows the battery slot of a light with no battery as an open slot that still takes a drop', () => {
    const t = setup();
    const light = t.inv.create('flashlight');
    if (!t.inv.add(light, { kind: 'pile', pos: [0, 0, 0] })) {
      throw new Error('Fixture could not place the light on the ground');
    }
    t.inv.fitSlot(light, CONSUMABLE_SLOT, undefined);
    t.screen.selected = light;
    t.screen.update();
    const slot = t.root.querySelector<HTMLElement>(`.inv-slot[data-target="consumable:${light.uid}"]`)!;
    expect(slot.dataset.occupied).toBe('false');
    expect(slot.querySelector('.inv-item')).toBeNull();
    t.screen.close();
  });

  it('fits a foregrip from an inventory pocket onto the held rifle through the inventory control', () => {
    const test = setup();
    const firearm = test.inv.create(FOREGRIP_RIFLE);
    const foregrip = test.inv.create('foregrip');
    const pocketOwner = test.inv.worn.legs;
    const model = registry.models.get(registry.items.get(FOREGRIP_RIFLE)!.model!)!;
    const slot = model.gun!.attachmentSlots!.find(
      (candidate) =>
        candidate.mount === 'rail-bottom' && model.gun!.compatibility?.[candidate.id]?.includes('foregrip'),
    );
    if (!(pocketOwner && slot && test.inv.consume(test.beans))) {
      throw new Error('Fixture could not prepare the foregrip and held-firearm path');
    }
    if (
      !(
        test.inv.add(firearm, { kind: 'hand', side: 'right' }) &&
        test.inv.add(foregrip, { kind: 'pocket', owner: pocketOwner, pocket: 0 })
      )
    ) {
      throw new Error('Fixture could not place the rifle in hand and foregrip in an inventory pocket');
    }
    const handling = new FirearmAttachmentHandling(test.inv, test.queue, () => [0, 0, 0]);
    test.hooks.attachmentCandidates = (firearmUid, slotId) => handling.offers(firearmUid, slotId);
    test.hooks.dispatch = (payload) =>
      applyReplayActionPayload(payload, {
        inventory: test.inv,
        queue: test.queue,
        quickbar: { assign: () => undefined },
        search: () => undefined,
        work: () => undefined,
        craftTakeApartCell: () => undefined,
        cutCell: () => undefined,
        fitAttachment: (uid, targetSlot, attachmentUid) => handling.fit(uid, targetSlot, attachmentUid),
        removeAttachment: (uid, targetSlot) => handling.remove(uid, targetSlot),
        operateVehiclePart: () => undefined,
        enterSeat: () => undefined,
        moveSeat: () => undefined,
        seatDoorway: () => undefined,
        loadConsumable: () => undefined,
        unloadConsumable: () => undefined,
        toHands: () => undefined,
        pickup: () => undefined,
        interact: () => undefined,
        lift: () => undefined,
        useFurniture: () => undefined,
        fire: () => undefined,
        process: () => undefined,
        slide: () => undefined,
        place: () => undefined,
        turn: () => undefined,
        tip: () => undefined,
        clearDownedBody: () => undefined,
        craftStart: () => undefined,
        craftRepairEntity: () => undefined,
        craftRepairCell: () => undefined,
        craftTakeApartEntity: () => undefined,
        craftServicePart: () => undefined,
        craftContinue: () => undefined,
        craftStop: () => undefined,
        wait: () => undefined,
        setWakeGameHour: () => undefined,
        cancelItemThrow: () => undefined,
        throwItem: () => undefined,
        cancelCast: () => undefined,
        commitCast: () => undefined,
      });
    const paint = vi.fn(() => `data:image/png;base64,${paint.mock.calls.length}`);
    const models = { loaded: false, has: () => models.loaded, groundLook: () => new Group() };
    const pictures = new ItemPictures(registry, models, registry.graphics.get('core')!.itemPictureCacheCapacity, {
      painter: { paint, view: vi.fn(), dispose: vi.fn() },
    });
    Object.assign(test.hooks, { pictures });
    test.screen.selected = firearm;
    test.screen.update();
    expect(test.root.querySelector(`[data-uid="${firearm.uid}"] .inv-item-picture`)).toBeNull();
    models.loaded = true;
    test.screen.update();
    const picture = () =>
      test.root.querySelector<HTMLImageElement>(`[data-uid="${firearm.uid}"] .inv-item-picture`)!.src;
    const before = picture();
    expect(pictures.picture(firearm)).toBe(before);
    const coldPaints = paint.mock.calls.length;
    expect(pictures.picture(firearm)).toBe(before);
    expect(paint).toHaveBeenCalledTimes(coldPaints);

    expect(test.inv.hands.right).toBe(firearm);
    expect(test.inv.locate(foregrip)?.kind).toBe('pocket');
    const fit = test.root.querySelector<HTMLButtonElement>(`[data-attachment-slot="${slot.id}"] button.inv-option`);
    expect(fit).not.toBeNull();
    fit!.click();

    expect(test.queue.jobs).toHaveLength(1);
    expect(firearm.slots?.[slot.id]).toBeUndefined();
    test.queue.tick(test.queue.remaining);
    expect(firearm.slots?.[slot.id]).toBe(foregrip);
    test.screen.update();
    expect(picture()).not.toBe(before);
    expect(handling.remove(firearm.uid, slot.id)).toBeUndefined();
    test.queue.tick(test.queue.remaining);
    test.screen.update();
    expect(picture()).toBe(before);
  });

  it('shows exported slots and dispatches fitting and removal for held and ground firearms', () => {
    const { screen, inv, root, lastPayload, beans } = setup();
    // The test needs both an open slot to fit and an occupied one to remove, so the rifle ships with a default.
    const defaulted = firearmWithDefaults(registry);
    const groundFirearm = inv.create(defaulted.id);
    inv.consume(beans);
    const heldFirearm = inv.create(defaulted.id);
    if (
      !(
        inv.add(groundFirearm, { kind: 'pile', pos: [0, 0, 0] }) &&
        inv.add(heldFirearm, { kind: 'hand', side: 'right' })
      )
    ) {
      throw new Error('Fixture firearms could not be placed');
    }

    const slotIds = registry.models.get(defaulted.model!)!.gun!.attachmentSlots!.map((slot) => slot.id);
    for (const firearm of [groundFirearm, heldFirearm]) {
      screen.selected = firearm;
      screen.update();
      const rows = slotIds.map((id) => root.querySelector<HTMLElement>(`[data-attachment-slot="${id}"]`));
      expect(rows.every(Boolean)).toBe(true);
      const openRow = rows.find((row) => row!.dataset.occupied === 'false')!;
      openRow.querySelector('button')!.click();
      expect(lastPayload()).toMatchObject({ kind: 'firearm.attachment.fit', firearmUid: firearm.uid });
      const occupiedRow = rows.find((row) => row!.dataset.occupied === 'true')!;
      occupiedRow.querySelector('button')!.click();
      expect(lastPayload()).toMatchObject({ kind: 'firearm.attachment.remove', firearmUid: firearm.uid });
    }
  });

  it('does not rebuild the view model for a needs-only change', () => {
    const test = setup();
    const firearm = test.inv.create(firearmWithDefaults(registry).id);
    if (!(test.inv.consume(test.beans) && test.inv.add(firearm, { kind: 'pile', pos: [0, 0, 0] }))) {
      throw new Error('Fixture could not place the firearm');
    }
    const candidates = vi.fn(() => []);
    test.hooks.attachmentCandidates = candidates;
    test.screen.selected = firearm;
    test.screen.update();
    expect(candidates).toHaveBeenCalled();

    candidates.mockClear();
    for (const health of [90, 80, 70]) {
      test.setNeeds(`health ${health}% · stamina 100% · food 100% · water 100% · fatigue 0`);
      test.screen.update();
    }

    expect(candidates).not.toHaveBeenCalled();
  });

  it('removes fit offers after the selected firearm loses reach to their pile', () => {
    const test = setup();
    const firearm = test.inv.create(FOREGRIP_RIFLE);
    const foregrip = test.inv.create('foregrip');
    const model = registry.models.get(registry.items.get(FOREGRIP_RIFLE)!.model!)!;
    const slot = model.gun!.attachmentSlots!.find(
      (candidate) =>
        candidate.mount === 'rail-bottom' && model.gun!.compatibility?.[candidate.id]?.includes('foregrip'),
    );
    if (
      !(
        slot &&
        test.inv.consume(test.beans) &&
        test.inv.add(firearm, { kind: 'hand', side: 'right' }) &&
        test.inv.add(foregrip, { kind: 'pile', pos: [0, 0, 0] })
      )
    ) {
      throw new Error('Fixture could not place the held rifle and pile foregrip');
    }
    const handling = new FirearmAttachmentHandling(test.inv, test.queue, () => [0, 0, 0]);
    test.hooks.attachmentCandidates = (firearmUid, slotId) => handling.offers(firearmUid, slotId);
    test.screen.selected = firearm;
    test.screen.update();
    const fitButton = () => test.root.querySelector(`[data-attachment-slot="${slot.id}"] button.inv-option`);
    expect(fitButton()).not.toBeNull();

    test.inv.canReach = () => false;
    test.hooks.nearby = () => [];
    test.screen.update();

    expect(fitButton()).toBeNull();
  });

  it('names every firearm slot from its mount kind in content, never by its raw id', () => {
    const { screen, inv, root, beans } = setup();
    inv.consume(beans);
    const { screenText } = registry.ui.get(fixtureIds.ui)!;
    const rowPattern = templatePattern(screenText.inventory.slot, { slot: '(.+)', item: '.*' });
    const firearms = [...registry.items.values()].filter(
      (def) => def.firearm && def.model && registry.models.get(def.model)?.gun?.attachmentSlots?.length,
    );
    expect(firearms.length).toBeGreaterThan(0);
    for (const def of firearms) {
      const firearm = inv.create(def.id);
      if (!inv.add(firearm, { kind: 'pile', pos: [0, 0, 0] })) {
        throw new Error(`Fixture could not place ${def.id}`);
      }
      screen.selected = firearm;
      screen.update();
      const mounts = new Map(registry.models.get(def.model!)!.gun!.attachmentSlots!.map((slot) => [slot.id, slot]));
      const labels = firearmSlotIds(registry, def).map((id) => {
        const row = root.querySelector(`[data-attachment-slot="${id}"] span`)?.textContent ?? '';
        const label = rowPattern.exec(row)?.[1];
        expect(label, `${def.id} ${id}`).toBeDefined();
        expect(label, `${def.id} ${id}`).not.toContain(id);
        const template = screenText.attachmentSlot?.[mounts.get(id)?.mount ?? (id as 'sling' | 'light-mount')];
        expect(template, `${def.id} ${id}`).toBeDefined();
        expect(label).toMatch(templatePattern(template!, { number: '\\d+' }));
        return label;
      });
      expect(new Set(labels).size, def.id).toBe(labels.length);
      inv.consume(firearm);
    }
  });

  it('shows the reason when a firearm fit is refused', () => {
    const test = setup();
    const firearm = test.inv.create('rifle_assault');
    if (!test.inv.add(firearm, { kind: 'pile', pos: [0, 0, 0] })) {
      throw new Error('Fixture firearm could not be placed');
    }
    const reason = 'Fit refused: the attachment no longer has a rail certificate';
    test.hooks.dispatch = (payload) => (payload.kind === 'firearm.attachment.fit' ? reason : undefined);
    test.screen.selected = firearm;
    test.screen.update();

    const fit = test.root.querySelector<HTMLButtonElement>(
      '.inv-details [data-attachment-slot][data-occupied="false"] button.inv-option',
    );
    if (!fit) {
      throw new Error('Fixture firearm did not render a fit action');
    }
    fit.click();

    expect(test.refusals).toEqual([reason]);
    expect(test.notices).toEqual([]);
    expect(test.queue.jobs).toHaveLength(0);
  });

  it('offers a suppressor below its fit level as a refused row with the reason, and as a button once trained', () => {
    const test = setup();
    const firearm = test.inv.create('rifle_assault');
    const suppressor = test.inv.create('real_suppressor');
    const gun = registry.models.get('rifle_assault')!.gun!;
    const suppressorId = registry.models.get('real_suppressor')!.gun!.attachment!.id;
    const slot = gun.attachmentSlots!.find((candidate) => gun.compatibility?.[candidate.id]?.includes(suppressorId));
    if (!(slot && test.inv.consume(test.beans))) {
      throw new Error('Fixture AR needs a suppressor mount and a free hand');
    }
    if (
      !(
        test.inv.add(firearm, { kind: 'hand', side: 'right' }) &&
        test.inv.add(suppressor, { kind: 'pile', pos: [0, 0, 0] })
      )
    ) {
      throw new Error('Fixture could not place the AR and suppressor');
    }
    const handling = new FirearmAttachmentHandling(test.inv, test.queue, () => [0, 0, 0]);
    test.hooks.attachmentCandidates = (firearmUid, slotId) => handling.offers(firearmUid, slotId);
    const effects = registry.items.get('real_suppressor')?.firearmAttachmentEffects;
    if (effects?.kind !== 'suppressor' || effects.fitSkillLevel < 1) {
      throw new Error('Fixture suppressor needs a readable fit level above the minimum');
    }
    test.character.skills[attachmentWorkSkill(test.inv.registry)] = effects.fitSkillLevel - 1;
    test.screen.selected = firearm;
    test.screen.update();

    const row = `[data-attachment-slot="${slot.id}"]`;
    expect(test.root.querySelector(`${row} button.inv-option`)).toBeNull();
    expect(test.root.querySelector(`${row} [data-refused] .inv-reason`)?.textContent).toBe(effects.fitRefusal);

    test.character.skills[attachmentWorkSkill(test.inv.registry)] = effects.fitSkillLevel;
    test.screen.update();
    expect(test.root.querySelector(`${row} [data-refused]`)).toBeNull();
    expect(test.root.querySelector(`${row} button.inv-option`)).not.toBeNull();
  });

  it('refuses inventory actions while unconscious and permits them after waking', () => {
    const { screen, queue, body, beans, refusals } = setup();
    screen.selected = beans;
    body.impact(1, 'torso', { shockDamage: 100 });

    expect(screen.onAction('inventory.drop')).toBe(true);
    expect(screen.onAction('inventory.search')).toBe(true);
    expect(queue.jobs).toHaveLength(0);
    expect(refusals).toHaveLength(2);

    body.advance(body.tuning.knockoutSimSeconds);
    expect(screen.onAction('inventory.drop')).toBe(true);
    expect(queue.jobs.length).toBeGreaterThan(0);
  });
  it('does not confirm a queued assignment if its item is consumed before the player tick', () => {
    const test = setup();
    const pendingPlayerTickActions = new PlayerTickActions();
    const recorder = { queueAction: vi.fn() };
    test.hooks.dispatch = createScreenCommandDispatcher({
      isReplaying: () => false,
      inputRecorder: () => recorder,
      inputContext: () => 'inventory',
      pendingPlayerTickActions,
      apply: (payload) => applyReplayActionPayload(payload, test.commandOwners),
      inventory: test.inv,
      notice: test.hooks.notice,
      refusal: test.hooks.refusal,
    });
    test.screen.selected = test.beans;
    pendingPlayerTickActions.enqueue(() => {
      expect(test.inv.consume(test.beans)).toBe(true);
    });

    expect(test.screen.onAction('quickbar.assign.3')).toBe(true);
    expect(test.quickbar.resolve(2, test.inv)).toBeUndefined();
    expect(test.notices).toEqual([]);

    pendingPlayerTickActions.applyAtNextTick();

    expect(test.quickbar.resolve(2, test.inv)).toBeUndefined();
    expect(test.refusals).toHaveLength(1);
    expect(test.notices).toEqual([]);
  });
  it('confirms a queued quickbar assignment after the player tick applies it', () => {
    const test = setup();
    const pendingPlayerTickActions = new PlayerTickActions();
    const recorder = { queueAction: vi.fn() };
    test.hooks.dispatch = createScreenCommandDispatcher({
      isReplaying: () => false,
      inputRecorder: () => recorder,
      inputContext: () => 'inventory',
      pendingPlayerTickActions,
      apply: (payload) => applyReplayActionPayload(payload, test.commandOwners),
      inventory: test.inv,
      notice: test.hooks.notice,
      refusal: test.hooks.refusal,
    });
    test.screen.selected = test.beans;

    expect(test.screen.onAction('quickbar.assign.3')).toBe(true);
    expect(test.quickbar.resolve(2, test.inv)).toBeUndefined();
    expect(test.notices).toEqual([]);

    pendingPlayerTickActions.applyAtNextTick();

    expect(test.quickbar.resolve(2, test.inv)).toBe(test.beans);
    expect(test.notices).toHaveLength(1);
    expect(test.refusals).toEqual([]);
  });
  it('keeps unselected-item commands owned by inventory rather than debug', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, undefined);
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: 'inventory', debug: true });
    const commands = INPUT_BINDINGS.filter(
      (binding) =>
        !binding.debug &&
        binding.commands.every(({ kind }) => kind === 'press') &&
        (binding.id.startsWith('inventory.') || binding.id.startsWith('quickbar.assign.')),
    );
    expect(commands.length).toBeGreaterThan(0);
    const received: string[] = [];
    for (const binding of commands) {
      const { screen } = setup();
      expect(screen.selected).toBeUndefined();
      keyboard.command = ({ action, phase }) => {
        if (phase === 'down') {
          expect(screen.onAction(action)).toBe(true);
          received.push(action);
        }
      };
      const chord = bindings.chords(binding.id)[0]!;
      const event = new KeyboardEvent('keydown', { ...chord, shiftKey: chord.modifier === 'shift' });
      expect(keyboard.press(event)).toBe(true);
      expect(received.at(-1)).toBe(binding.id);
      keyboard.release(event);
      screen.close();
    }
  });
  it('shows the derived occupied hand without a second item UID and routes work options by UID', () => {
    const material = { workInProgress: false, category: 'material', weight: 1, size: [1, 1] };
    const content = baseRegistryWith([
      {
        source: 'fixture-work',
        data: {
          recipeCategories: [{ id: 'fixture_work_category', label: 'Fixture work', order: 99 }],
          items: [
            { ...material, id: 'fixture_work_input', name: 'Work input' },
            { ...material, id: 'fixture_work_result', name: 'Work result' },
          ],
          recipes: [
            {
              id: 'fixture_work',
              category: 'fixture_work_category',
              tags: [],
              searchTerms: [],
              result: { item: 'fixture_work_result', count: 1 },
              timeGameMinutes: 1,
              skills: {},
              qualities: {},
              components: [[{ item: 'fixture_work_input', count: 1 }]],
            },
          ],
        },
      },
    ]);
    const { root, screen, inv, hooks, setWorkHandler } = setup(content);
    expect(inv.move(inv.hands.right!, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    const recipe = content.recipes.get('fixture_work')!;
    for (const [component] of recipe.components) {
      if (!(component && 'item' in component)) {
        throw new Error('Fixture recipe takes item components only');
      }
      inv.add(inv.create(component.item, component.count), { kind: 'pile', pos: [0, 0, 0] });
    }
    const character = new Character(content);
    character.initializeProgression({}, [recipe.id]);
    const result = planCraft(recipe, hooks.reach(), character);
    if (!('plan' in result)) {
      throw new Error(result.missing.reason);
    }
    const item = inv.beginWork(result.plan)!;
    const calls: [number, WorkOperation][] = [];
    hooks.workOptions = () => [
      { operation: 'continue', label: 'Continue: torch', plan: { ok: true, durationSimSeconds: 0 } },
      { operation: 'apart', label: 'Take apart', plan: { ok: true, durationSimSeconds: 0 } },
    ];
    setWorkHandler((uid, operation) => {
      calls.push([uid, operation]);
    });
    screen.selected = item;
    screen.update();
    expect(root.querySelectorAll(`.inv-hands [data-uid="${item.uid}"]`)).toHaveLength(1);
    expect(root.querySelector('[data-target="hand:left"] .inv-occupied-hand')).not.toBeNull();
    expect(inv.hands.left).toBeUndefined();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.inv-details button')];
    buttons.find((button) => button.textContent!.includes('Take apart'))!.click();
    expect(calls).toEqual([[item.uid, 'apart']]);
  });
  it('selects one put-target checkbox, toggles it with hold-P, and falls back to nearest in reach', () => {
    const t = setup();
    const second = t.inv.entities.add({ type: t.entity.type, pos: [0, 0, 1], size: [1, 1, 1], facing: 'n' })!;
    t.hooks.containers = () => [t.entity, second];
    t.hooks.entityDistance = (entity) => (entity === second ? 0.5 : 1.5);
    t.inv.entities.markSearched(t.entity);
    t.inv.entities.markSearched(second);
    const targeted = () =>
      [...t.root.querySelectorAll<HTMLElement>('[data-target="true"]')].map((node) => Number(node.dataset.entityUid));
    t.screen.update();
    t.screen.selected = t.beans;

    expect(targeted()).toEqual([second.uid]);
    const check = (uid: number) => t.root.querySelector<HTMLInputElement>(`[data-put-target="furniture:${uid}"]`)!;
    check(t.entity.uid).click();
    check(second.uid).click();
    expect(check(second.uid).checked).toBe(true);
    expect(check(t.entity.uid).checked).toBe(false);
    expect(targeted()).toEqual([second.uid]);

    expect(t.screen.onAction('inventory.put-target')).toBe(true);
    t.queue.tick(t.queue.remaining);
    expect(t.inv.locate(t.beans)).toMatchObject({ kind: 'furniture', entity: second });

    expect(t.screen.onAction('inventory.select-target')).toBe(true);
    t.screen.update();
    expect(check(second.uid).checked).toBe(false);
    expect(targeted()).toEqual([second.uid]);
    check(second.uid).click();
    t.hooks.containers = () => [t.entity];
    t.screen.update();
    expect(targeted()).toEqual([t.entity.uid]);
  });

  it('lists a fitted vehicle container in reach as a put target with its pockets', () => {
    const t = setup();
    const blueprint = [...registry.vehicleBlueprints.values()].find((candidate) =>
      candidate.fittings.some(({ part, behind }) => !behind && registry.items.get(part)?.container),
    )!;
    const vehicleId = t.inv.registerVehicle({
      blueprint: blueprint.id,
      placementKey: 'fixture.screen',
      origin: [0, 0, 0],
      facing: 'n',
    });
    const container = t.inv.vehicles.get(vehicleId)!.fittings.find(({ item, behind }) => item.pockets && !behind)!.item;
    t.screen.update();
    const check = () => t.root.querySelector<HTMLInputElement>(`[data-put-target="item:${container.uid}"]`);
    expect(check()).not.toBeNull();
    expect(t.root.querySelector(`[data-target="pocket:${container.uid}:0"]`)).not.toBeNull();
    check()!.click();
    expect(check()!.checked).toBe(true);
  });

  it('pins a vehicle as a vehicle, not as the piece with its number, and keeps the site details opened from', () => {
    const t = setup();
    const vehicleId = t.inv.registerVehicle({
      blueprint: 'hatchback',
      placementKey: 'fixture.screen',
      origin: [0, 0, 0],
      facing: 'n',
    });
    const fitted = t.inv.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === 'front_wheel_near')!.item;
    t.screen.openVehicleWork(vehicleId, 'fuel_tank');
    expect(t.screen.worldWork).toMatchObject({ target: { kind: 'vehicle', id: vehicleId }, site: 'fuel_tank' });
    expect(t.screen.repairTarget).toBeUndefined();

    t.screen.showDetails(fitted.uid, 'front_wheel_near');
    t.screen.openOnTab('repair');
    expect(t.screen.worldWork?.site).toBe('front_wheel_near');
  });

  it('lists the kit a fitted part holds only once nothing shuts it away, and opens its details', () => {
    const t = setup();
    const [blueprint, locker] = [...t.inv.registry.vehicleBlueprints.values()].flatMap((candidate) =>
      candidate.fittings.filter(({ stowed, behind }) => stowed && behind).map((def) => [candidate, def] as const),
    )[0]!;
    const vehicleId = t.inv.registerVehicle({
      blueprint: blueprint.id,
      placementKey: 'fixture.screen',
      origin: [0, 0, 0],
      facing: 'n',
    });
    const holder = t.inv.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === locker.id)!.item;
    const kit = holder.pockets!.flat()[0]!.item;
    const link = () => t.root.querySelector<HTMLButtonElement>(`.inv-details [data-holds="${kit.uid}"]`);
    t.screen.showDetails(holder.uid);
    t.screen.update();
    expect(link()).toBeNull();
    t.inv.vehicles.setOpen(t.inv.registry, vehicleId, locker.behind!, true);
    t.screen.update();
    link()!.click();
    expect(t.screen.selected).toBe(kit);
  });

  it("shows a fitted tank's litres with nothing to drop a can on and no way to move or fill it", () => {
    const t = setup();
    const vehicleId = t.inv.registerVehicle({
      blueprint: 'hatchback',
      placementKey: 'fixture.screen',
      origin: [0, 0, 0],
      facing: 'n',
    });
    const { item } = t.inv.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === 'fuel_tank')!;
    t.screen.showDetails(item.uid);
    t.screen.update();
    expect(t.root.querySelector('.inv-details')!.getAttribute('data-selected-uid')).toBe(String(item.uid));
    expect(t.root.querySelector(`[data-target="reservoir:${item.uid}"]`)).toBeNull();
    expect(t.root.querySelectorAll('.inv-details .inv-option, .inv-details .inv-pour')).toHaveLength(0);
  });

  it("shows a band word only in the selected item's card, and a container title's condition as its blip alone", () => {
    const t = setup();
    t.inv.entities.wear(t.entity, 0.5);
    t.hooks.containers = () => [t.entity];
    t.screen.selected = t.beans;
    t.screen.update();
    const band = conditionBand(t.inv.registry, t.inv.entities.conditionOf(t.entity));
    const title = t.root.querySelector(`[data-put-target="furniture:${t.entity.uid}"]`)!.closest('label')!;
    expect(title.querySelector<HTMLElement>('.condition-blip')?.style.getPropertyValue('--blip')).toBe(band.color);
    const cardMark = t.root.querySelector('.inv-details .condition-mark');
    const itemWord = conditionBand(t.inv.registry, t.beans.condition).word;
    expect(cardMark?.textContent).toBe(itemWord);
    // Outside the card, no condition mark carries a word: the band shows as the blip alone.
    const outside = [...t.root.querySelectorAll('.condition-mark')].filter((mark) => !mark.closest('.inv-details'));
    expect(outside.length).toBeGreaterThan(0);
    for (const mark of outside) {
      expect(mark.textContent).toBe('');
    }
    const tile = t.root.querySelector<HTMLElement>(`[data-uid="${t.beans.uid}"]`);
    expect(tile, 'the selected item has a tile').not.toBeNull();
    expect(tile!.title.toLowerCase().split(WORD_BREAK), 'the tile tooltip carries no band word').not.toContain(
      itemWord.toLowerCase(),
    );
  });

  it('stops Q/E item selection on a container', () => {
    const t = setup();
    t.screen.selected = undefined;
    t.screen.update();

    expect(t.screen.onAction('inventory.previous')).toBe(true);

    const container = t.root.querySelector<HTMLInputElement>('[data-navigation-selected]')!;
    expect(t.screen.selected).toBeUndefined();
    expect(document.activeElement).toBe(container);
  });

  it('uses Enter on a keyboard-selected container as the Put target', () => {
    const t = setup();
    t.screen.selected = undefined;
    t.screen.update();
    t.screen.onAction('inventory.previous');

    const container = t.root.querySelector<HTMLInputElement>('[data-navigation-selected]')!;
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    container.dispatchEvent(enter);

    expect(enter.defaultPrevented).toBe(true);
    expect(t.root.querySelector<HTMLInputElement>('[data-navigation-selected]')!.checked).toBe(true);
  });

  it('does not make a container checkbox a second Q/E stop', () => {
    const t = setup();
    t.screen.selected = undefined;
    t.screen.update();
    t.screen.onAction('inventory.previous');

    expect(t.screen.onAction('inventory.next')).toBe(true);

    expect(t.screen.selected).toBeDefined();
    expect(t.root.querySelector('[data-navigation-selected]')).toBeNull();
  });

  it('sends Space to rotation after Q/E leaves a selected container', () => {
    const t = setup();
    t.screen.selected = undefined;
    t.screen.update();
    t.screen.onAction('inventory.previous');
    const checkbox = t.root.querySelector<HTMLInputElement>('[data-navigation-selected]')!;
    checkbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(checkbox.checked).toBe(true);
    t.screen.onAction('inventory.next');
    const action = vi.spyOn(t.screen, 'onAction');
    const keyboard = new KeyboardInput(inputBindings);
    keyboard.context = () => ({ context: 'inventory', debug: false });
    keyboard.command = (command) => {
      if (!t.screen.onInputCommand(command) && command.phase === 'down') {
        t.screen.onAction(command.action);
      }
    };
    const remove = keyboard.install();
    try {
      const chord = inputBindings.chords('inventory.rotate')[0]!;
      const space = new KeyboardEvent('keydown', { ...chord, key: ' ', bubbles: true, cancelable: true });
      (document.activeElement as HTMLElement).dispatchEvent(space);

      expect(space.defaultPrevented).toBe(true);
      expect(action).toHaveBeenCalledWith('inventory.rotate');
      expect(t.root.querySelector<HTMLInputElement>('[data-put-target]')!.checked).toBe(true);
    } finally {
      remove();
      t.screen.close();
    }
  });

  it('keeps Enter on a pointer-focused Put checkbox for its binding', () => {
    const t = setup();
    t.inv.entities.markSearched(t.entity);
    t.screen.selected = t.beans;
    t.screen.update();
    const checkbox = t.root.querySelector<HTMLInputElement>('[data-put-target]')!;
    checkbox.focus();
    const keyboard = new KeyboardInput(inputBindings);
    keyboard.context = () => ({ context: 'inventory', debug: false });
    keyboard.command = (command) => {
      if (!t.screen.onInputCommand(command) && command.phase === 'down') {
        t.screen.onAction(command.action);
      }
    };
    const remove = keyboard.install();
    try {
      const chord = inputBindings.chords('inventory.best-pocket')[0]!;
      const down = new KeyboardEvent('keydown', { ...chord, key: 'Enter', bubbles: true, cancelable: true });
      checkbox.dispatchEvent(down);

      expect(checkbox.checked).toBe(false);
      expect(t.lastPayload()).toMatchObject({ kind: 'inventory.move', itemUid: t.beans.uid });
    } finally {
      remove();
      t.screen.close();
    }
  });

  it('keeps find focus when a container selection redraws', () => {
    const t = setup();
    t.screen.selected = undefined;
    t.screen.update();
    t.screen.onAction('inventory.previous');
    t.screen.onAction('inventory.find');
    const field = t.root.querySelector<HTMLInputElement>('[data-inventory-find]')!;
    field.value = 'x';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    t.screen.update();

    expect(document.activeElement).toBe(field);
  });

  it('puts the item selected when P was pressed after selection changes before release', () => {
    const t = setup();
    t.inv.entities.markSearched(t.entity);
    t.screen.selected = t.beans;
    t.screen.update();
    const hold = t.inv.registry.inventory.get(fixtureIds.player)!.keyHoldRealSeconds * 1000;

    t.screen.onInputCommand({ action: 'inventory.put-target', phase: 'down', at: 0 });
    expect(t.screen.onAction('inventory.next')).toBe(true);
    const newlySelected = t.screen.selected!;
    expect(newlySelected).not.toBe(t.beans);
    const newlySelectedLocation = t.inv.locate(newlySelected);
    t.screen.onInputCommand({ action: 'inventory.put-target', phase: 'up', at: hold / 2 });

    expect(t.lastPayload()).toMatchObject({
      kind: 'inventory.move',
      itemUid: t.beans.uid,
      target: { kind: 'furniture', entityUid: t.entity.uid },
    });
    t.queue.tick(t.queue.remaining);
    expect(t.inv.locate(t.beans)).toMatchObject({ kind: 'furniture', entity: t.entity });
    expect(t.inv.locate(newlySelected)).toEqual(newlySelectedLocation);
  });

  it('dispatches put-target while its checkbox retains keyboard focus', () => {
    const t = setup();
    t.inv.entities.markSearched(t.entity);
    t.screen.selected = t.beans;
    t.screen.update();
    const checkbox = t.root.querySelector<HTMLInputElement>('[data-put-target]')!;
    checkbox.focus();
    checkbox.click();
    expect(document.activeElement).toBe(checkbox);
    expect(checkbox.checked).toBe(true);
    const keyboard = new KeyboardInput(inputBindings);
    keyboard.context = () => ({ context: 'inventory', debug: false });
    keyboard.command = (command) => {
      if (!t.screen.onInputCommand(command) && command.phase === 'down') {
        t.screen.onAction(command.action);
      }
    };
    const remove = keyboard.install();
    try {
      const chord = inputBindings.chords('inventory.put-target')[0]!;
      const key = inputBindings.label('inventory.put-target').toLowerCase();
      const down = new KeyboardEvent('keydown', { ...chord, key, bubbles: true, cancelable: true });
      checkbox.dispatchEvent(down);
      checkbox.dispatchEvent(new KeyboardEvent('keyup', { ...chord, key, bubbles: true }));
      expect(down.defaultPrevented).toBe(true);
      expect(t.lastPayload()).toMatchObject({
        kind: 'inventory.move',
        itemUid: t.beans.uid,
        target: { kind: 'furniture', entityUid: t.entity.uid },
      });
    } finally {
      remove();
      t.screen.close();
    }
  });

  it('every drop of a stockpile stack on the ground takes one carried stack, not every single that fits', () => {
    const { stockAppearance: _look, ...board } = registry.furniture.get('board_stack')!;
    const { stack: _carried, ...plank } = registry.items.get('wooden_plank')!;
    const material = { ...plank, id: 'fixture_drop_sheet', stockpileStack: 20 };
    const rack = {
      ...board,
      id: 'fixture_drop_rack',
      container: {
        stockpile: true,
        accepts: [material.id],
        maxCount: 6,
        pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
      },
    };
    const fixture = baseRegistryWith([{ source: 'drop-rule', data: { items: [material], furniture: [rack] } }]);
    const dropped = (start: (t: ReturnType<typeof setup>) => void) => {
      const t = setup(fixture);
      const entity = t.inv.furnish({ type: rack.id, pos: [0, 0, 1], size: [...rack.size], facing: 'n' })!;
      t.inv.entities.markSearched(entity);
      for (let i = 0; i < rack.container.maxCount; i += 1) {
        expect(t.inv.add(t.inv.create(material.id), { kind: 'furniture', entity, pocket: 0 })).toBe(true);
      }
      t.hooks.containers = () => [entity];
      const stack = entity.pockets![0]![0]!.item;
      expect(stack.count).toBeGreaterThan(1);
      t.screen.update();
      t.screen.selected = stack;
      t.screen.update();
      start(t);
      expect(t.lastPayload()).toMatchObject({ kind: 'inventory.move', itemUid: stack.uid, target: { kind: 'pile' } });
      const sent = (t.lastPayload() as { count: number }).count;
      t.screen.close();
      return sent;
    };
    const label = coreLabel(fixture, 'dropHere');
    const viaKey = dropped((t) => {
      t.screen.onAction('inventory.drop');
    });
    const viaOption = dropped((t) => {
      const button = [...t.root.querySelectorAll<HTMLButtonElement>('button.inv-option')].find(
        (candidate) => candidate.querySelector('span')?.textContent === label,
      )!;
      button.click();
    });
    expect(viaKey).toBe(1);
    expect(viaOption).toBe(viaKey);
  });

  it('shows a full mixed stockpile as one list of stacked item rows without grid geometry', () => {
    const { stockAppearance: _look, ...board } = registry.furniture.get('board_stack')!;
    const materials = ['fixture_pile_board', 'fixture_pile_sheet'].map((id) => ({
      ...registry.items.get('wooden_plank')!,
      id,
      stockpileStack: 20,
    }));
    const rack = {
      ...board,
      id: 'fixture_ui_pile',
      container: {
        stockpile: true,
        accepts: materials.map(({ id }) => id),
        maxCount: 6,
        pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
      },
    };
    const fixture = baseRegistryWith([{ source: 'pile-list', data: { items: materials, furniture: [rack] } }]);
    const t = setup(fixture);
    const entity = t.inv.furnish({ type: rack.id, pos: [0, 0, 1], size: [...rack.size], facing: 'n' })!;
    t.inv.entities.markSearched(entity);
    for (let i = 0; i < rack.container.maxCount; i += 1) {
      expect(
        t.inv.add(t.inv.create(materials[i % materials.length]!.id), { kind: 'furniture', entity, pocket: 0 }),
      ).toBe(true);
    }
    t.hooks.containers = () => [entity];
    t.screen.update();
    const pockets = t.root.querySelectorAll(`[data-entity-uid="${entity.uid}"] .inv-grid`);
    expect(pockets).toHaveLength(1);
    const list = pockets[0]!;
    expect(list.classList.contains('inv-list')).toBe(true);
    expect(list.getAttribute('style')).toBe('');
    const rows = list.querySelectorAll<HTMLElement>('.inv-item');
    expect(rows).toHaveLength(materials.length);
    for (const row of rows) {
      expect(row.style.left).toBe('');
      expect(row.style.width).toBe('');
      const item = t.inv.itemByUid(Number(row.dataset.uid))!;
      expect(row.querySelector('.inv-item-count')?.textContent).toBe(
        fillText(fixture.ui.get(fixtureIds.ui)!.screenText.inventory.countBadge, { count: countText(item.count) }),
      );
    }
    expect(t.inv.consume(t.beans, t.beans.count)).toBe(true);
    const stocked = entity.pockets![0]![0]!.item;
    expect(t.inv.move(stocked, { kind: 'hand', side: 'right' }, 1)).toMatchObject({ ok: true });
    const held = t.inv.hands.right!;
    t.screen.update();
    const row = t.root.querySelector<HTMLElement>(`.inv-list .inv-item[data-uid="${stocked.uid}"]`)!;
    const source = t.root.querySelector<HTMLElement>(`.inv-item[data-uid="${held.uid}"]`)!;
    const hitTest = vi.spyOn(document, 'elementsFromPoint').mockImplementation(() => [row]);
    const dispatch = vi.spyOn(t.hooks, 'dispatch');
    try {
      source.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 10, clientY: 10 }),
      );
      globalThis.window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 30, clientY: 10 }),
      );
      expect(row.closest<HTMLElement>('.inv-list')!.dataset.dropShape).toBe('will-land');
      globalThis.window.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1, clientX: 30, clientY: 10 }),
      );
      expect(dispatch).toHaveBeenCalledWith({
        kind: 'inventory.move',
        itemUid: held.uid,
        target: { kind: 'furniture', entityUid: entity.uid, pocket: 0, ontoUid: stocked.uid },
        count: held.count,
      });
      t.queue.tick(t.queue.remaining);
      expect(t.inv.itemByUid(held.uid)).toBeUndefined();
      expect(entity.pockets![0]!.reduce((sum, { item }) => sum + item.count, 0)).toBe(rack.container.maxCount);
    } finally {
      dispatch.mockRestore();
      hitTest.mockRestore();
      t.screen.close();
    }
  });

  it('takes all like items into every pocket with room and counts only what was queued with room', () => {
    const half = 2;
    const fixture = baseRegistryWith([
      {
        source: 'take-all-pockets',
        data: {
          items: [
            {
              ...registry.items.get('hoodie')!,
              container: {
                pockets: [
                  { name: 'First', grid: [half, 1], handlingSimSeconds: 0.5 },
                  { name: 'Second', grid: [half, 1], handlingSimSeconds: 1 },
                ],
              },
            },
            { ...registry.items.get('jeans')!, container: undefined },
            {
              id: 'take_all_like',
              workInProgress: false,
              name: 'Like item',
              category: 'misc',
              weight: 1,
              size: [1, 1],
            },
          ],
        },
      },
    ]);
    const t = setup(fixture);
    const pos: [number, number, number] = [0, 0, 0];
    // One more than both pockets hold, so a refused overflow item shows the count excludes it.
    const like = Array.from({ length: half * 2 + 1 }, () => t.inv.create('take_all_like'));
    for (const item of like) {
      expect(t.inv.add(item, { kind: 'pile', pos })).toBe(true);
    }
    t.screen.update();
    t.screen.selected = like[0];

    expect(t.screen.onAction('inventory.take-all-like')).toBe(true);
    t.queue.tick(t.queue.remaining);

    const pocketed = like.filter((item) => t.inv.locate(item)?.kind === 'pocket');
    expect(pocketed).toHaveLength(half * 2);
    const { inventory } = fixture.ui.get(fixtureIds.ui)!.screenText;
    expect(t.notices).toEqual([fillText(inventory.taking, { count: countText(pocketed.length), category: 'misc' })]);
  });

  it('refuses to select or put when no container is in reach', () => {
    const t = setup();
    t.hooks.containers = () => [];
    t.screen.selected = t.beans;
    expect(t.screen.onAction('inventory.select-target')).toBe(true);
    expect(t.screen.onAction('inventory.put-target')).toBe(true);
    expect(t.refusals).toHaveLength(2);
    expect(t.inv.locate(t.beans)?.kind).toBe('hand');
  });

  it('redraws the body when a furniture search is queued without a version bump', () => {
    const test = setup();
    const versions = [test.inv.version, test.inv.entities.version];
    const search = test.root.querySelector<HTMLButtonElement>('.inv-pane button[data-action="furniture.search"]');
    expect(search).toBeDefined();

    search!.click();
    test.screen.update();

    expect([test.inv.version, test.inv.entities.version]).toEqual(versions);
    expect(test.queue.jobs).toHaveLength(1);
    expect(test.searching.has(test.entity)).toBe(true);
    expect(test.root.querySelectorAll('.inv-pane')[1]?.querySelector('button.inv-option')).toBeNull();
  });

  it.each([
    {
      name: 'browser modifiers are not forwarded into inventory actions',
      ctrlKey: true,
      metaKey: true,
      shiftKey: true,
      altKey: true,
    },
  ])('$name through the locked-menu adapter', (binding) => {
    const t = setup();
    const node = t.root.querySelector<HTMLElement>(`[data-uid="${t.beans.uid}"]`)!;
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const input = {
      locked: true,
      menuPointer: true,
      cursorX: 100,
      cursorY: 100,
      moveMenuCursor: (movementX: number, movementY: number) => {
        input.cursorX += movementX;
        input.cursorY += movementY;
      },
    };
    const adapter = mountMenuPointer({ input, canvas, cursor: document.createElement('div') });
    const hit = vi.spyOn(document, 'elementFromPoint').mockReturnValue(node);
    const modifiers = {
      ctrlKey: binding.ctrlKey,
      metaKey: binding.metaKey,
      shiftKey: binding.shiftKey,
      altKey: binding.altKey,
    };
    let received: typeof modifiers | undefined;
    node.addEventListener('pointerdown', (event) => {
      received = { ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey };
    });
    try {
      // The locked canvas receives the original event; only the production adapter can deliver it to the item.
      canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, ...modifiers }));
      expect(received).toEqual({
        ctrlKey: false,
        metaKey: false,
        shiftKey: modifiers.shiftKey,
        altKey: modifiers.altKey,
      });
      expect(t.screen.selected).toBe(t.beans);
      expect(t.inv.hands.right).toBe(t.beans);
      expect(t.queue.jobs).toHaveLength(0);
      const dragMove = new PointerEvent('pointermove', { bubbles: true, pointerId: 1, buttons: 1 });
      Object.defineProperty(dragMove, 'movementX', { value: 10 });
      canvas.dispatchEvent(dragMove);
      expect(document.querySelector('.inv-ghost')).not.toBeNull();
      canvas.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
      expect(document.querySelector('#inventory-drag-root')?.textContent).toBe('');
    } finally {
      input.locked = false;
      adapter.releaseCaptures();
      t.screen.close();
      hit.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('repeated take commands keep one owned move and emit refusal feedback for every duplicate', () => {
    const t = setup();
    try {
      expect(t.inv.move(t.beans, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
      t.screen.update();
      const attempts = 3;
      for (let click = 0; click < attempts; click++) {
        const node = t.root.querySelector<HTMLElement>(`[data-uid="${t.beans.uid}"]`)!;
        expect(node).not.toBeNull();
        t.screen.selected = t.beans;
        t.screen.onAction('inventory.take');
      }
      expect.soft(t.queue.jobs).toHaveLength(1);
      expect(t.refusals).toHaveLength(attempts - 1);
      expect(t.refusals.every((refusal) => refusal.length > 0)).toBe(true);
    } finally {
      t.screen.close();
      vi.unstubAllGlobals();
    }
  });

  it('a take that finds no room leaves a generator about to run dry as it was', () => {
    const cold = coldSession({ fuelMs: DRY_AT_MS });
    const { inventory, character } = cold.session;
    const t = setup(inventory.registry, 'right', character, inventory);
    try {
      // Too long for any pocket the fixture wears.
      const rifle = t.inv.create(FOREGRIP_RIFLE);
      expect(t.inv.add(rifle, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
      runPastDry(cold);
      t.screen.update();
      const before = cold.session.power!.network.snapshot();
      t.screen.selected = rifle;
      expect(t.screen.onAction('inventory.take')).toBe(true);
      expect(t.refusals).toHaveLength(1);
      expect(t.lastPayload()).toBeUndefined();
      expect(cold.session.power!.network.snapshot()).toEqual(before);
    } finally {
      t.screen.close();
      vi.unstubAllGlobals();
    }
  });

  it('keeps each worn container’s pockets inside its own wrapping slot', () => {
    const { root, inv } = setup();
    const containers = Object.entries(inv.worn).filter(([, item]) => item?.pockets?.length);
    expect(containers.length).toBeGreaterThan(0);
    for (const [slot, item] of containers) {
      const wrapper = root.querySelector(`[data-target="worn:${slot}"]`)?.closest('.inv-worn');
      expect(wrapper).not.toBeNull();
      expect(wrapper!.querySelectorAll(':scope > .inv-pockets > .inv-pocket')).toHaveLength(item!.pockets!.length);
    }
  });

  it('shows the details of an asked-for item that no list holds, until the player picks another', () => {
    const t = setup();
    const elsewhere = t.inv.entities.add({ type: t.entity.type, pos: [9, 0, 0], size: [1, 1, 1], facing: 'n' })!;
    const item = t.inv.create('chocolate_bar');
    expect(t.inv.add(item, { kind: 'furniture', entity: elsewhere, pocket: 0 })).toBe(true);
    const shown = () => t.root.querySelector<HTMLElement>('.inv-details')!.dataset.selectedUid;
    t.screen.selected = t.beans;
    t.screen.selectTab('skills');

    t.screen.showDetails(item.uid);
    expect(t.screen.activeTab).toBe('items');
    expect(t.root.querySelector(`[data-uid="${item.uid}"]`), 'no list holds it').toBeNull();
    expect(shown()).toBe(String(item.uid));

    t.screen.onAction('inventory.next');
    expect(shown()).not.toBe(String(item.uid));
  });

  it('preserves focus across a real body redraw while the selected option remains valid', () => {
    const test = setup();
    test.screen.selected = test.beans;
    test.screen.update();
    const button = test.root.querySelector<HTMLButtonElement>('.inv-details button');
    expect(button).toBeDefined();
    button!.focus();
    expect(document.activeElement).toBe(button);

    let redraws = 0;
    const screenWithRender = test.screen as unknown as { render: () => void };
    const render = screenWithRender.render.bind(test.screen);
    screenWithRender.render = () => {
      redraws += 1;
      render();
    };
    expect(test.inv.add(test.inv.create(test.beans.type), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    test.screen.update();

    expect(redraws).toBe(1);
    expect(test.root.querySelector('.inv-details button')).toBe(button);
    expect(document.activeElement).toBe(button);
  });
});
