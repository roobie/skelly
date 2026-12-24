import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRegistry, type ItemDef } from '@skelly/engine/content';
import {
  disassemblyOutputs,
  planDisassembly,
  selectRecoveryOperation,
} from '@skelly/engine/internal/core/disassembly.ts';
import type { MeleeClassDef } from '@skelly/engine/internal/core/schema.ts';
import { gameMinutes } from '@skelly/engine/internal/core/time.ts';
import { Inventory } from '@skelly/engine/inventory';
import { bindReach, Character } from '@skelly/engine/sim';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { playerInventorySource } from './fixtures/playerInventory.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';

const base = 'mods/skelly.deadvox.scenario.gauntlet.city';
const itemSource = (file: string, ids: readonly string[]) => {
  const data = JSON.parse(readFileSync(join(base, file), 'utf8')) as {
    items: { id: string; salvage?: unknown; salvageTimeGameMinutes?: unknown }[];
    meleeClasses?: MeleeClassDef[];
    recipes?: unknown;
  };
  data.items = data.items.filter(({ id }) => ids.includes(id));
  data.recipes = undefined;
  const absent = ids.filter((id) => !data.items.some((item) => item.id === id));
  if (ids.length === 0 || absent.length > 0) {
    throw new Error(`${file} selects nothing or holds no ${absent.join(', ')}`);
  }
  for (const item of data.items) {
    if (item.id === 'portable_radio') {
      item.salvage = undefined;
      item.salvageTimeGameMinutes = undefined;
    }
  }
  return { source: file, data };
};
// The retained unarmed provider also selects sounds independently of the kept items.
const soundSource = (sources: readonly ReturnType<typeof itemSource>[]) => {
  const named = new Set(
    sources.flatMap(({ data }) =>
      data.items.flatMap((item) =>
        Object.values((item as { weapon?: Record<string, Record<string, unknown>> }).weapon ?? {}).flatMap((mode) =>
          Object.entries(mode).flatMap(([key, value]) => (key.endsWith('Sound') ? [value] : [])),
        ),
      ),
    ),
  );
  for (const { data } of sources) {
    for (const { unarmed } of data.meleeClasses ?? []) {
      if (unarmed) {
        named.add(unarmed.swingSound);
        named.add(unarmed.hitSound);
      }
    }
  }
  const sounds = baseContentSources()
    .flatMap(({ data }) => (data as { sounds?: { id: string }[] }).sounds ?? [])
    .filter(({ id }) => named.has(id));
  return { source: 'sounds.json', data: { sounds } };
};
const crafting = JSON.parse(readFileSync('../mods/skelly.crafting/crafting.json', 'utf8')) as {
  skills: { id: string; [key: string]: unknown }[];
};
const meleeMod = '../mods/skelly.melee-classes';
const items = [
  itemSource('../../../mods/skelly.hand-tools/hand-tools-items.json', ['kitchen_knife']),
  itemSource('../../../mods/skelly.electric-power/electric-power-items.json', ['portable_radio']),
  itemSource('../../../mods/skelly.materials/materials-items.json', ['scrap_metal']),
  {
    source: 'melee-classes.json',
    data: {
      items: [],
      ...(JSON.parse(readFileSync(join(meleeMod, 'melee-classes.json'), 'utf8')) as {
        meleeClasses: MeleeClassDef[];
      }),
    },
  },
];
const fixtureBuild = buildRegistry([
  playerInventorySource(),
  {
    source: 'damage-kinds.json',
    data: JSON.parse(readFileSync(join(meleeMod, 'damage-kinds.json'), 'utf8')) as unknown,
  },
  ...items,
  soundSource(items),
  {
    source: 'item-wear.json',
    data: JSON.parse(readFileSync('../mods/skelly.inventory/item-wear.json', 'utf8')) as unknown,
  },
  {
    source: 'buoyancy.json',
    data: JSON.parse(readFileSync('../mods/skelly.inventory/buoyancy.json', 'utf8')) as unknown,
  },
  {
    source: 'models-household.json',
    data: JSON.parse(readFileSync('../mods/skelly.household/models-household.json', 'utf8')) as unknown,
  },
  {
    source: 'models-electronics.json',
    data: JSON.parse(readFileSync('../mods/skelly.electronics/models-electronics.json', 'utf8')) as unknown,
  },
  {
    source: 'models-hand-tools.json',
    data: JSON.parse(readFileSync('../mods/skelly.hand-tools/models-hand-tools.json', 'utf8')) as unknown,
  },
  {
    source: 'models-materials.json',
    data: JSON.parse(readFileSync('../mods/skelly.materials/models-materials.json', 'utf8')) as unknown,
  },
  {
    source: 'crafting.json',
    data: {
      skills: crafting.skills.filter(({ id }) => id === 'crafting'),
    },
  },
]);
if (fixtureBuild.issues.length > 0) {
  throw new Error(`Invalid disassembly fixture: ${JSON.stringify(fixtureBuild.issues)}`);
}
const { registry } = fixtureBuild;

const definition = (yields: NonNullable<ItemDef['disassembly']>['yields']): ItemDef =>
  ({ disassembly: { timeGameMinutes: gameMinutes(1), skill: 'crafting', yields } }) as ItemDef;

describe('authored disassembly yields', () => {
  it('uses skill-0 and top-skill fractions with each yield’s declared integer rounding', () => {
    const item = definition([
      { item: 'scrap_metal', count: 3, fractions: [0.5, 1], rounding: 'floor' },
      { item: 'rag', count: 3, fractions: [0.5, 1], rounding: 'round' },
      { item: 'wax', count: 1, fractions: [0.5, 1], rounding: 'ceil' },
    ]);
    expect(disassemblyOutputs(item, 0)).toEqual([
      { item: 'scrap_metal', count: 1 },
      { item: 'rag', count: 2 },
      { item: 'wax', count: 1 },
    ]);
    const top = [
      { item: 'scrap_metal', count: 3 },
      { item: 'rag', count: 3 },
      { item: 'wax', count: 1 },
    ];
    expect(disassemblyOutputs(item, 1)).toEqual(top);
    expect(disassemblyOutputs(item, 20)).toEqual(top);
  });

  it('uses indexed usable tool qualities and excludes a ruined provider', () => {
    const testRegistry = { ...registry, items: new Map(registry.items) };
    expect(testRegistry.items.get('kitchen_knife')?.tool?.qualities.cutting).toBeGreaterThan(0);
    const radio = testRegistry.items.get('portable_radio')!;
    testRegistry.items.set('portable_radio', {
      ...radio,
      salvage: undefined,
      salvageTimeGameMinutes: undefined,
      disassembly: {
        timeGameMinutes: gameMinutes(1),
        skill: 'crafting',
        yields: [
          {
            item: 'scrap_metal',
            count: 2,
            fractions: [0.5, 1],
            rounding: 'floor',
            toolModifier: { quality: 'cutting', bonusByLevel: [0.5, 1] },
          },
        ],
      },
    });
    const inventory = new Inventory(testRegistry);
    const position: [number, number, number] = [0, 0, 0];
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position,
      blockSize: 0.5,
      clock: BASE_CLOCK,
    });
    const source = inventory.create('portable_radio');
    const ruinedKnife = inventory.create('kitchen_knife');
    ruinedKnife.condition = 0;
    expect(inventory.add(source, { kind: 'pile', pos: position })).toBe(true);
    expect(inventory.add(ruinedKnife, { kind: 'pile', pos: position })).toBe(true);

    const plan = planDisassembly(source, reach(), new Character(testRegistry));
    expect(plan?.toolLevels).toEqual({ cutting: 0 });
    expect(plan?.outputs).toEqual([{ item: 'scrap_metal', count: 1 }]);
  });

  it('states gather in game seconds, scaling the retrieval handling by the session clock', () => {
    const testRegistry = { ...registry, items: new Map(registry.items) };
    const radio = testRegistry.items.get('portable_radio')!;
    testRegistry.items.set('portable_radio', {
      ...radio,
      salvage: undefined,
      salvageTimeGameMinutes: undefined,
      disassembly: {
        timeGameMinutes: gameMinutes(1),
        skill: 'crafting',
        yields: [{ item: 'scrap_metal', count: 2, fractions: [0.5, 1], rounding: 'floor' }],
      },
    });
    const inventory = new Inventory(testRegistry);
    const position: [number, number, number] = [0, 0, 0];
    const source = inventory.create('portable_radio');
    expect(inventory.add(source, { kind: 'pile', pos: position })).toBe(true);
    const planAt = (ratio: number) => {
      const reach = bindReach({
        chestHeightMetres: FIXTURE_CHEST_METRES,
        inventory,
        position,
        blockSize: 0.5,
        clock: { ...BASE_CLOCK, ratio },
      })();
      return { reach, plan: planDisassembly(source, reach, new Character(testRegistry))! };
    };
    const slow = planAt(BASE_CLOCK.ratio);
    const fast = planAt(BASE_CLOCK.ratio * 2);
    const handling = slow.reach.entries.find((entry) => entry.item === source)!.handlingTime;
    expect(handling).toBeGreaterThan(0);
    expect(slow.plan.gather).toBe(handling * BASE_CLOCK.ratio);
    expect(fast.plan.gather).toBe(slow.plan.gather * 2);
    expect(fast.plan.duration - fast.plan.gather).toBeCloseTo(slow.plan.duration - slow.plan.gather);
  });

  it('adds the best reachable tool modifier before applying the yield rounding', () => {
    const item = definition([
      {
        item: 'scrap_metal',
        count: 2,
        fractions: [0.5, 1],
        rounding: 'floor',
        toolModifier: { quality: 'cutting', bonusByLevel: [0.25, 0.5] },
      },
    ]);
    expect(disassemblyOutputs(item, 0)).toEqual([{ item: 'scrap_metal', count: 1 }]);
    expect(disassemblyOutputs(item, 0, (quality) => (quality === 'cutting' ? 1 : 0))).toEqual([
      { item: 'scrap_metal', count: 1 },
    ]);
    expect(disassemblyOutputs(item, 0, () => 2)).toEqual([{ item: 'scrap_metal', count: 2 }]);
  });

  it('refuses intact disassembly when mandatory qualities are missing without falling back to salvage', () => {
    const testRegistry = { ...registry, items: new Map(registry.items) };
    const radio = testRegistry.items.get('portable_radio')!;
    const gatedDisassembly = {
      timeGameMinutes: gameMinutes(1),
      skill: 'crafting' as const,
      qualities: { cutting: 2 },
      yields: [{ item: 'scrap_metal', count: 2, fractions: [0.5, 1], rounding: 'floor' as const }],
    };
    testRegistry.items.set('portable_radio', {
      ...radio,
      salvage: [{ item: 'scrap_metal', count: 1 }],
      salvageTimeGameMinutes: gameMinutes(1),
      disassembly: gatedDisassembly,
    });
    const inventory = new Inventory(testRegistry);
    const position: [number, number, number] = [0, 0, 0];
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position,
      blockSize: 0.5,
      clock: BASE_CLOCK,
    });
    const source = inventory.create('portable_radio');
    expect(inventory.add(source, { kind: 'pile', pos: position })).toBe(true);

    // Default operation is disassembly; lacking the mandatory tool refuses instead of falling back to salvage.
    expect(selectRecoveryOperation({ kind: 'item', source, reach: reach() }, 'disassembly')).toMatchObject({
      status: 'refused',
      operation: 'disassembly',
      reason: 'tool',
    });
    expect(planDisassembly(source, reach(), new Character(testRegistry))).toBeUndefined();
    // Explicit salvage remains selectable when requested directly.
    expect(planDisassembly(source, reach(), new Character(testRegistry), { operation: 'salvage' })?.operation).toBe(
      'salvage',
    );

    // A ruined tool does not satisfy a mandatory quality gate.
    const ruinedKnife = inventory.create('kitchen_knife');
    ruinedKnife.condition = 0;
    expect(inventory.add(ruinedKnife, { kind: 'pile', pos: position })).toBe(true);
    expect(planDisassembly(source, reach(), new Character(testRegistry))).toBeUndefined();

    // A usable tool meeting the required level admits intact disassembly.
    const knife = inventory.create('kitchen_knife');
    expect(inventory.add(knife, { kind: 'pile', pos: position })).toBe(true);
    const admitted = planDisassembly(source, reach(), new Character(testRegistry));
    expect(admitted?.operation).toBe('disassembly');
    expect(admitted?.outputs).toEqual(disassemblyOutputs(testRegistry.items.get('portable_radio')!, 0));
  });

  it('prevents an item from supplying a mandatory quality or toolModifier bonus to disassemble itself', () => {
    const testRegistry = { ...registry, items: new Map(registry.items) };
    const knifeDef = testRegistry.items.get('kitchen_knife')!;
    testRegistry.items.set('kitchen_knife', {
      ...knifeDef,
      disassembly: {
        timeGameMinutes: gameMinutes(1),
        skill: 'crafting' as const,
        qualities: { cutting: 1 },
        yields: [{ item: 'scrap_metal', count: 2, fractions: [0.5, 1], rounding: 'floor' as const }],
      },
    });
    const inventory = new Inventory(testRegistry);
    const position: [number, number, number] = [0, 0, 0];
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position,
      blockSize: 0.5,
      clock: BASE_CLOCK,
    });
    const first = inventory.create('kitchen_knife');
    expect(inventory.add(first, { kind: 'pile', pos: position })).toBe(true);
    expect(planDisassembly(first, reach(), new Character(testRegistry))).toBeUndefined();

    const second = inventory.create('kitchen_knife');
    expect(inventory.add(second, { kind: 'pile', pos: position })).toBe(true);
    expect(planDisassembly(first, reach(), new Character(testRegistry))?.operation).toBe('disassembly');

    // Without a mandatory gate, a tool also must not supply its own toolModifier bonus.
    const modifierRegistry = { ...registry, items: new Map(registry.items) };
    modifierRegistry.items.set('kitchen_knife', {
      ...knifeDef,
      disassembly: {
        timeGameMinutes: gameMinutes(1),
        skill: 'crafting' as const,
        yields: [
          {
            item: 'scrap_metal',
            count: 2,
            fractions: [0.5, 1],
            rounding: 'floor' as const,
            toolModifier: { quality: 'cutting', bonusByLevel: [0.5, 0.5] },
          },
        ],
      },
    });
    const modifierInventory = new Inventory(modifierRegistry);
    const modifierReach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: modifierInventory,
      position,
      blockSize: 0.5,
      clock: BASE_CLOCK,
    });
    const solo = modifierInventory.create('kitchen_knife');
    expect(modifierInventory.add(solo, { kind: 'pile', pos: position })).toBe(true);
    const soloPlan = planDisassembly(solo, modifierReach(), new Character(modifierRegistry));
    expect(soloPlan?.toolLevels).toEqual({ cutting: 0 });
    expect(soloPlan?.outputs).toEqual(disassemblyOutputs(modifierRegistry.items.get('kitchen_knife')!, 0, () => 0));

    const helper = modifierInventory.create('kitchen_knife');
    expect(modifierInventory.add(helper, { kind: 'pile', pos: position })).toBe(true);
    const assistedPlan = planDisassembly(solo, modifierReach(), new Character(modifierRegistry));
    const helperLevel = knifeDef.tool!.qualities.cutting!;
    expect(assistedPlan?.toolLevels).toEqual({ cutting: helperLevel });
    expect(assistedPlan?.outputs).toEqual(
      disassemblyOutputs(modifierRegistry.items.get('kitchen_knife')!, 0, () => helperLevel),
    );
  });
});
