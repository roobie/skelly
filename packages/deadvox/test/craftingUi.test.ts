import { BindingRegistry } from '@skelly/engine/input';
import {
  CraftCommands,
  conditionWord,
  HandlingQueue,
  Inventory,
  pieceRecoveryWork,
  planCraft,
  requirementStatus,
} from '@skelly/engine/inventory';
import { bindReach, Character } from '@skelly/engine/sim';
import { countText, decimalText, fillText } from '@skelly/engine/text';
import type { BlockEntity } from '@skelly/engine/world';
import {
  craftingText,
  craftRows,
  craftTime,
  runningCraftPresentation,
  takeApartRow,
} from '@skelly/presentation/internal/ui/craftReadout.ts';
import { Window } from 'happy-dom';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { baseRegistry, baseRegistryWith, baseScreenText } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { fixtureSources } from './economyFixtures.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { Simulation } from './simulationFixture.ts';

const registry = baseRegistry();
const dom = new Window();
for (const key of [
  'document',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'Document',
  'DocumentFragment',
] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom[key] });
}
const { renderCrafting } = await import('@skelly/presentation/internal/ui/crafting.ts');
const { handlingViewModel, timedActionHandlingPresentation } = await import('@skelly/presentation/internal/ui/hud.ts');
afterAll(() => dom.happyDOM.abort());

const ENTITY_REPAIR = 'fixture_entity_repair';
const ITEM_REPAIR = 'fixture_item_repair';
const FURNITURE = 'fixture_repair_furniture';
const RESULT = 'fixture_repair_item';
const STOCK = 'fixture_repair_stock';
const repairRegistry = baseRegistryWith(
  fixtureSources([
    {
      source: 'craft-ui-repair-fixture',
      data: {
        items: [
          { id: RESULT, name: 'Fixture item', category: 'material', size: [1, 1], weight: 1 },
          { id: STOCK, name: 'Fixture stock', category: 'material', size: [1, 1], weight: 1 },
        ],
        furniture: [{ id: FURNITURE, name: 'Fixture furniture', size: [1, 1, 1], color: '#777777' }],
        skills: [{ id: 'fixture_repair_skill', name: 'Fixture repair' }],
        recipes: [ENTITY_REPAIR, ITEM_REPAIR].map((id) => ({
          id,
          kind: 'repair',
          result: { item: RESULT, count: 1 },
          repair: {
            ...(id === ENTITY_REPAIR ? { entity: FURNITURE } : {}),
            skill: 'crafting',
            amount: 0.2,
            perSkill: 0,
          },
          timeGameMinutes: 1,
          skills: {},
          qualities: {},
          components: [[{ item: STOCK, count: 1 }]],
        })),
      },
    },
  ]),
);
const repairFixture = (withItem = true) => {
  const character = new Character(repairRegistry);
  character.initializeProgression({}, [ENTITY_REPAIR, ITEM_REPAIR]);
  const inventory = new Inventory(repairRegistry);
  if (!inventory.add(inventory.create(STOCK), { kind: 'pile', pos: [0, 0, 0] })) {
    throw new Error('Fixture stock did not fit');
  }
  if (withItem && !inventory.add(inventory.create(RESULT, 1, 0.5), { kind: 'pile', pos: [0, 0, 0] })) {
    throw new Error('Fixture repair item did not fit');
  }
  const reach = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position: [0, 0, 0],
    blockSize: 0.5,
    clock: BASE_CLOCK,
  });
  const crafting = new CraftCommands({
    inventory,
    character,
    reach,
    sim: new Simulation({ seed: 1 }),
    queue: new HandlingQueue(inventory),
  });
  const target = inventory.entities.add({ type: FURNITURE, pos: [1, 1, 0], size: [1, 1, 1], facing: 'n' })!;
  inventory.entities.wear(target, 0.5);
  return {
    inventory,
    crafting,
    target,
    rows: (repair = false) =>
      craftRows({
        registry: repairRegistry,
        character,
        reach: reach(),
        preferences: {},
        startReason: crafting.startReason(),
        ...(repair ? { entityRepair: { target, crafting } } : {}),
      }),
  };
};

describe('crafting read-only presentation', () => {
  it('names pinned repair rows after furniture and excludes item recipes', () => {
    const rows = repairFixture().rows(true);
    const row = rows.find(({ id }) => id === ENTITY_REPAIR)!;
    expect(row.reason).toBeUndefined();
    expect(rows.some(({ id }) => id === ITEM_REPAIR)).toBe(false);
    const { name } = repairRegistry.furniture.get(FURNITURE)!;
    expect(row.itemName).toBe(name);
    expect(row.name).toBe(fillText(craftingText(repairRegistry).repairName, { item: name }));
  });

  it("shows a pinned repair's condition band now and after the repair in its review as blips alone", () => {
    const fixture = repairFixture();
    const row = fixture.rows(true).find(({ id }) => id === ENTITY_REPAIR)!;
    const { condition } = fixture.crafting.previewEntityRepair(ENTITY_REPAIR, fixture.target.uid);
    expect(condition?.now.word).toBe(
      conditionWord(repairRegistry, fixture.inventory.entities.conditionOf(fixture.target)),
    );
    const root = document.createElement('section');
    document.body.append(root);
    try {
      renderCrafting(
        root,
        [row],
        { start: vi.fn(), prefer: vi.fn(), source: vi.fn() },
        {
          text: craftingText(repairRegistry),
          world: { heading: row.name, depicted: false, turnable: true },
        },
      );
      // The bands show as blips alone: the band word belongs to the selected item's card.
      expect(root.querySelector('.craft-condition')?.textContent).toBe(
        fillText(craftingText(repairRegistry).repairCondition, { now: '', after: '' }),
      );
      // Each blip takes its band's colour from content.
      expect(
        [...root.querySelectorAll<HTMLElement>('.craft-condition .condition-blip')].map((blip) =>
          blip.style.getPropertyValue('--blip'),
        ),
      ).toEqual([condition!.now.color, condition!.after.color]);
    } finally {
      root.remove();
    }
  });

  it('draws the heat a recipe needs and why it cannot start without it', () => {
    const Heated = 'fixture_heated';
    const heated = baseRegistryWith(
      fixtureSources([
        {
          source: 'craft-ui-heat-fixture',
          data: {
            recipes: [
              {
                id: Heated,
                category: 'materials',
                tags: ['wood'],
                searchTerms: [],
                result: { item: 'wooden_plank', count: 1 },
                qualities: {},
                skills: {},
                components: [[{ item: 'stick', count: 1 }]],
                heat: { level: 2 },
                timeGameMinutes: 1,
              },
            ],
          },
        },
      ]),
    );
    const character = new Character(heated);
    character.initializeProgression({}, [Heated]);
    const inventory = new Inventory(heated);
    expect(inventory.add(inventory.create('stick'), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    });
    const row = craftRows({
      registry: heated,
      character,
      reach: reach(),
      preferences: {},
      startReason: undefined,
    }).find(({ id }) => id === Heated)!;
    const root = document.createElement('section');
    document.body.append(root);
    try {
      const text = craftingText(heated);
      renderCrafting(root, [row], { start: vi.fn(), prefer: vi.fn(), source: vi.fn() }, { text });
      expect(row.reason).toMatchObject({ key: 'heatNotInReach' });
      expect(root.querySelector('.craft-reason')?.textContent).toBe((row.reason as { reason: string }).reason);
      expect(root.textContent).toContain(fillText(text.heat, { level: countText(2) }));
    } finally {
      root.remove();
    }
  });

  it('keeps render-free furniture turn controls without inventing a pose for cell targets', () => {
    const row = repairFixture()
      .rows(true)
      .find(({ id }) => id === ENTITY_REPAIR)!;
    const root = document.createElement('section');
    document.body.append(root);
    const turn = vi.fn();
    const actions = { start: vi.fn(), prefer: vi.fn(), source: vi.fn(), turn };
    const text = craftingText(repairRegistry);
    try {
      renderCrafting(root, [row], actions, { text, world: { heading: row.name, depicted: false, turnable: true } });
      expect(root.querySelector('canvas')).toBeNull();
      root.querySelector<HTMLButtonElement>('[data-craft-turn="-1"]')!.click();
      expect(turn).toHaveBeenCalledWith(-1);
      renderCrafting(root, [row], actions, { text, world: { heading: row.name, depicted: false, turnable: false } });
      expect(root.querySelector('.craft-target')).toBeNull();
      expect(actions.start).not.toHaveBeenCalled();
    } finally {
      root.remove();
    }
  });

  it('keeps live repair refusals focusable and does not dispatch Start', () => {
    const fixture = repairFixture();
    expect(fixture.inventory.add(fixture.inventory.create(STOCK), { kind: 'hand', side: 'left' })).toBe(true);
    const row = fixture.rows(true).find(({ id }) => id === ENTITY_REPAIR)!;
    const text = craftingText(repairRegistry);
    expect(row.reason).toBeDefined();
    expect(row.reason).toEqual(fixture.crafting.startReason());
    const root = document.createElement('section');
    document.body.append(root);
    const start = vi.fn();
    try {
      renderCrafting(root, [row], { start, prefer: vi.fn(), source: vi.fn() }, { text });
      const button = root.querySelector<HTMLButtonElement>('.craft-start')!;
      expect(button.disabled).toBe(false);
      expect(button.getAttribute('aria-disabled')).toBe('true');
      button.focus();
      expect(document.activeElement).toBe(button);
      const reason = root.querySelector('.craft-reason')!;
      expect(reason.textContent).toBe(typeof row.reason === 'string' ? row.reason : row.reason?.reason);
      expect(button.getAttribute('aria-describedby')).toBe(reason.id);
      expect(reason.id).not.toBe('');
      button.click();
      expect(start).not.toHaveBeenCalled();
    } finally {
      root.remove();
    }
  });

  it("shows a blocked recipe the same work time as unblocked, with the player's skill and bench", () => {
    const id = 'fixture_bench_craft';
    const bench = [...registry.furniture.values()].find((piece) => (piece.workstation?.workFactorBonus ?? 0) > 0)!;
    const benchRegistry = baseRegistryWith(
      fixtureSources([
        {
          source: 'craft-ui-time-fixture',
          data: {
            items: [{ id: STOCK, name: 'Fixture stock', category: 'material', size: [1, 1], weight: 1 }],
            recipes: [
              {
                id,
                result: { item: STOCK, count: 1 },
                timeGameMinutes: 10,
                skills: { crafting: 1 },
                qualities: {},
                workstation: bench.workstation!.id,
                components: [[{ item: STOCK, count: 1 }]],
              },
            ],
          },
        },
      ]),
    );
    const character = new Character(benchRegistry);
    character.initializeProgression({ crafting: 10 }, [id]);
    const inventory = new Inventory(benchRegistry);
    inventory.entities.add({ type: bench.id, pos: [1, 0, 0], size: [1, 1, 1], facing: 'n' });
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    });
    const shown = () =>
      craftRows({
        registry: benchRegistry,
        character,
        reach: reach(),
        preferences: {},
        startReason: undefined,
      }).find((row) => row.id === id)!;
    const blocked = shown();
    expect(blocked.reason).toBeDefined();
    inventory.add(inventory.create(STOCK), { kind: 'pile', pos: [0, 0, 0] });
    const projection = planCraft(benchRegistry.recipes.get(id)!, reach(), character);
    if (!('plan' in projection)) {
      throw new Error('Fixture recipe stayed blocked');
    }
    expect(blocked.length).toBe(craftTime(projection.plan.work, craftingText(benchRegistry)));
  });

  it('shows take-apart length from the runtime game seconds without converting again', () => {
    const furniture = [...registry.furniture.values()].find((piece) => piece.takeApart)!;
    const gameSeconds = pieceRecoveryWork(registry, furniture.id)!.timeGameMinutes;
    const target = { uid: 1, type: furniture.id } as BlockEntity;
    const row = takeApartRow(registry, target, {
      previewTakeApartEntity: () => ({ plan: undefined, refusal: 'refused' }),
      previewTakeApartCell: () => {
        throw new Error('Unexpected cell preview');
      },
    });
    expect(row.length).toBe(fillText(craftingText(registry).mins, { value: decimalText(gameSeconds / 60) }));
  });

  it.each([true, false])('keeps item repair admission and routing based on a damaged item in reach: %s', (withItem) => {
    const rows = repairFixture(withItem).rows();
    expect(rows.some(({ id }) => id === ENTITY_REPAIR)).toBe(false);
    const row = rows.find(({ id }) => id === ITEM_REPAIR)!;
    const text = craftingText(repairRegistry);
    const { name } = repairRegistry.items.get(RESULT)!;
    expect(row.itemName).toBe(name);
    expect(row.name).toBe(fillText(text.repairName, { item: name }));
    expect(row.reason).toBe(withItem ? undefined : text.noRepairTarget);
    const root = document.createElement('section');
    const start = vi.fn();
    renderCrafting(root, [row], { start, prefer: vi.fn(), source: vi.fn() }, { text });
    root.querySelector<HTMLButtonElement>('.craft-start')!.click();
    expect(start.mock.calls).toEqual(withItem ? [[ITEM_REPAIR]] : []);
  });
  it('shows raw material counts, best usable quality and skill gap without granting unknown recipes', () => {
    const character = new Character(registry);
    character.initializeProgression({}, ['torch']);
    const inventory = new Inventory(registry);
    const broken = inventory.create('kitchen_knife');
    broken.condition = 0;
    inventory.add(broken, { kind: 'pile', pos: [0, 0, 0] });
    inventory.add(inventory.create('hammer'), { kind: 'pile', pos: [0, 0, 0] });
    inventory.add(inventory.create('rag', 3), { kind: 'pile', pos: [0, 0, 0] });
    const reachSnapshot = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    const before = inventory.snapshotState();
    const rows = craftRows({ registry, character, reach: reachSnapshot, preferences: {}, startReason: undefined });
    expect(rows.every((row) => character.knownRecipes.has(row.id))).toBe(true);
    const torchRecipe = registry.recipes.get('torch')!;
    const torch = rows.find((row) => row.id === torchRecipe.id)!;
    const requirements = requirementStatus(torchRecipe, reachSnapshot, character);
    const projection = planCraft(torchRecipe, reachSnapshot, character);
    expect(torch.components).toEqual(
      requirements.components.map(({ group, alternatives }) => ({
        group,
        preferred: '',
        selected: 'plan' in projection ? JSON.stringify(projection.plan.selectedAlternatives[group]) : '',
        draws: [],
        automatic: true,
        vessels: [],
        alternatives: alternatives.map((alternative) => ({
          kind: alternative.kind,
          id: JSON.stringify(
            alternative.kind === 'item'
              ? { kind: 'item', item: alternative.item }
              : { kind: 'liquid', liquid: alternative.liquid },
          ),
          name:
            alternative.kind === 'item'
              ? registry.items.get(alternative.item)!.name
              : registry.liquids.get(alternative.liquid)!.name,
          needed: alternative.needed,
          found: alternative.available,
        })),
      })),
    );
    expect(torch.qualities).toEqual(
      requirements.qualities.map(({ quality, required, available }) => ({
        name: quality,
        required,
        best: available,
      })),
    );
    expect(torch.skills).toEqual(
      requirements.skills.map(({ skill, required, available }) => ({
        name: registry.skills.get(skill)!.name,
        required,
        available,
      })),
    );
    const result = planCraft(torchRecipe, reachSnapshot, character);
    expect(torch.reason).toEqual('missing' in result ? result.refusal : undefined);
    const root = document.createElement('section');
    const start = vi.fn();
    renderCrafting(root, rows, { start, prefer: vi.fn(), source: vi.fn() }, { text: craftingText(registry) });
    const button = root.querySelector<HTMLButtonElement>('[data-recipe="torch"] .craft-start');
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);
    expect(button!.getAttribute('aria-disabled')).toBe(torch.reason === undefined ? 'false' : 'true');
    button!.click();
    expect(start.mock.calls).toEqual(torch.reason === undefined ? [[torch.id]] : []);
    expect(inventory.snapshotState()).toEqual(before);
  });

  it('preserves exact bigint component shortages and gap highlighting above Number.MAX_SAFE_INTEGER', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const baseFacingRecipe = [...registry.recipes.values()].find((entry) => entry.facingBlocks !== undefined)!;
    const hugeRegistry = baseRegistryWith(
      fixtureSources([
        {
          source: 'craft-ui-huge-run-fixture',
          data: {
            items: [
              {
                id: 'fixture_ui_run_stock',
                name: 'Fixture run stock',
                category: 'material',
                size: [1, 1],
                weight: 1,
                stack: maxSafe,
              },
            ],
            recipes: [
              {
                id: 'fixture_ui_huge_run',
                category: [...registry.recipeCategories.keys()][0]!,
                tags: [],
                searchTerms: [],
                placementReviewOrder: baseFacingRecipe.placementReviewOrder,
                result: baseFacingRecipe.result,
                facingBlocks: baseFacingRecipe.facingBlocks,
                timeGameMinutes: 5,
                skills: {},
                qualities: {},
                components: [[{ item: 'fixture_ui_run_stock', count: maxSafe }]],
              },
            ],
          },
        },
      ]),
    );
    const character = new Character(hugeRegistry);
    character.initializeProgression({}, ['fixture_ui_huge_run']);
    const inventory = new Inventory(hugeRegistry);
    expect(inventory.add(inventory.create('fixture_ui_run_stock', maxSafe), { kind: 'pile', pos: [0, 0, 0] })).toBe(
      true,
    );
    expect(inventory.add(inventory.create('fixture_ui_run_stock', maxSafe), { kind: 'pile', pos: [1, 0, 0] })).toBe(
      true,
    );
    expect(
      inventory.add(inventory.create('fixture_ui_run_stock', maxSafe - 1), { kind: 'pile', pos: [-1, 0, 0] }),
    ).toBe(true);
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    const destination = {
      kind: 'run' as const,
      pos: [0, 0, 0] as [number, number, number],
      axis: 'x' as const,
      length: 3,
    };
    const rows = craftRows({
      registry: hugeRegistry,
      character,
      reach,
      preferences: {},
      startReason: undefined,
      recipeIds: ['fixture_ui_huge_run'],
      placementPreview: {
        destination,
        crafting: { previewPlacement: () => ({ result: undefined, refusal: undefined }) },
      },
    });
    const row = rows.find(({ id }) => id === 'fixture_ui_huge_run')!;
    expect(row.components[0]?.alternatives[0]).toMatchObject({
      needed: 27021597764222973n,
      found: 27021597764222972n,
    });
    const root = document.createElement('section');
    document.body.append(root);
    try {
      renderCrafting(
        root,
        [row],
        { start: vi.fn(), prefer: vi.fn(), source: vi.fn() },
        { text: craftingText(hugeRegistry) },
      );
      const gap = root.querySelector('.craft-components .craft-gap');
      expect(gap).not.toBeNull();
      expect(gap?.textContent).toContain('27021597764222973');
      expect(gap?.textContent).toContain('27021597764222972');
    } finally {
      root.remove();
    }
  });

  it('formats vessel and draw microlitre labels without float division drift at MAX_SAFE_INTEGER', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const liquidRegistry = baseRegistryWith(
      fixtureSources([
        {
          source: 'craft-ui-huge-liquid-fixture',
          data: {
            liquids: [{ id: 'fixture_ui_water', name: 'Fixture water', densityGramsPerMillilitre: 1 }],
            items: [
              {
                id: 'fixture_ui_tank',
                name: 'Fixture tank',
                category: 'tool',
                size: [1, 1],
                weight: 1,
                vessel: {
                  capacityMicrolitres: maxSafe,
                  accepts: ['fixture_ui_water'],
                  initialContents: {
                    kind: 'filled',
                    liquid: 'fixture_ui_water',
                    volumeMicrolitres: maxSafe,
                  },
                },
              },
              {
                id: 'fixture_ui_wet_result',
                name: 'Fixture wet result',
                category: 'material',
                size: [1, 1],
                weight: 1,
              },
            ],
            recipes: [
              {
                id: 'fixture_ui_huge_liquid_craft',
                category: [...registry.recipeCategories.keys()][0]!,
                tags: [],
                searchTerms: [],
                result: { item: 'fixture_ui_wet_result', count: 1 },
                timeGameMinutes: 5,
                skills: {},
                qualities: {},
                components: [[{ liquid: 'fixture_ui_water', volumeMicrolitres: maxSafe }]],
              },
            ],
          },
        },
      ]),
    );
    const character = new Character(liquidRegistry);
    character.initializeProgression({}, ['fixture_ui_huge_liquid_craft']);
    const inventory = new Inventory(liquidRegistry);
    const tank = inventory.create('fixture_ui_tank');
    expect(inventory.add(tank, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    const rows = craftRows({
      registry: liquidRegistry,
      character,
      reach,
      preferences: {},
      startReason: undefined,
      recipeIds: ['fixture_ui_huge_liquid_craft'],
    });
    const row = rows.find(({ id }) => id === 'fixture_ui_huge_liquid_craft')!;
    expect(row.components[0]?.vessels[0]?.label).toContain('9007199254740.991');
    expect(row.components[0]?.draws[0]).toContain('9007199254740.991');

    const planned = planCraft(liquidRegistry.recipes.get('fixture_ui_huge_liquid_craft')!, reach, character);
    expect('plan' in planned).toBe(true);
    if (!('plan' in planned)) {
      return;
    }
    const work = inventory.beginWork(planned.plan);
    expect(work).toBeDefined();
    const action = runningCraftPresentation(
      inventory,
      { jobType: 'craft', workUid: work!.uid, last: 0, stopped: false },
      { simSeconds: 0, clock: BASE_CLOCK, compressionActive: false },
    );
    expect(action?.label).toContain('9007199254740.991');
  });
  describe('craft progress in the handling HUD', () => {
    const workItem = (where: 'hand' | 'pile') => {
      const inventory = new Inventory(registry);
      const item = inventory.create('work_in_progress');
      item.work = { kind: 'craft', recipe: 'torch', elapsed: 30, duration: 120, components: [] };
      inventory.add(item, where === 'hand' ? { kind: 'hand', side: 'right' } : { kind: 'pile', pos: [0, 0, 0] });
      return { inventory, job: { jobType: 'craft' as const, workUid: item.uid, last: 0 } };
    };

    it('drives handling progress from the work item while the craft runs', () => {
      const { inventory, job } = workItem('hand');
      const action = runningCraftPresentation(
        inventory,
        { ...job, stopped: false },
        {
          simSeconds: job.last,
          clock: BASE_CLOCK,
          compressionActive: true,
        },
      );
      expect(action).toBeDefined();
      const { handling } = baseScreenText();
      const model = handlingViewModel(
        timedActionHandlingPresentation(action!, handling, new BindingRegistry(INPUT_BINDINGS)),
        handling,
      );
      expect(model.visible).toBe(true);
      expect(model.percent).toBe(25);
    });

    it('shows no progress for a paused craft, held or dropped', () => {
      for (const where of ['hand', 'pile'] as const) {
        const { inventory, job } = workItem(where);
        expect(
          runningCraftPresentation(
            inventory,
            { ...job, stopped: true },
            {
              simSeconds: job.last,
              clock: BASE_CLOCK,
              compressionActive: false,
            },
          ),
        ).toBeUndefined();
      }
    });
  });
});
