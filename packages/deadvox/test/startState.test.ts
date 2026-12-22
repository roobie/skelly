import { buildRegistry } from '@skelly/engine/content';
import { Fuses } from '@skelly/engine/internal/core/explosive.ts';
import { type Item, itemStackLimit } from '@skelly/engine/internal/core/items.ts';
import { chargeShare } from '@skelly/engine/internal/core/lights.ts';
import { magazineSpec } from '@skelly/engine/internal/core/magazine.ts';
import { type StartDef, StartSchema } from '@skelly/engine/internal/core/schema/starts.ts';
import { SKILL_LEVEL_MAX } from '@skelly/engine/internal/core/skillLevels.ts';
import { startIssues } from '@skelly/engine/internal/core/startIssues.ts';
import { applyStartKit } from '@skelly/engine/internal/core/startState.ts';
import {
  CONSUMABLE_SLOT,
  claimed,
  Inventory,
  isLongGun,
  PILE_GRID,
  SLING_SLOT,
  wantedConsumable,
} from '@skelly/engine/inventory';
import { selectFolderClosure } from '@skelly/engine/packs';
import { applyStartState, Body, Character } from '@skelly/engine/sim';
import { parse } from 'valibot';
import { describe, expect, it } from 'vitest';
import { readAvailablePacks } from '../tools/readBundledPacks.ts';
import { baseRegistry, baseRegistryWith } from './baseRegistry.ts';
import { fixtureSources } from './economyFixtures.ts';
import { makeAttemptLayout } from './fixtures/attemptPolicy.ts';
import { fixtureReentry } from './fixtures/debugStarts.ts';
import { FIXTURE_ABILITY, FIXTURE_POOL, fixtureMagicGrants, fixtureMagicSource } from './fixtures/magic.ts';
import { sweepGroup } from './sweeps.ts';

const layout = makeAttemptLayout({ player: { position: [0, 0.5, 0], bearing: 0 } });
const FIXTURE_SKILL = 'fixture_start_skill';
const MISSING_SKILL = 'fixture_missing_skill';
const PLACEMENT_REFUSAL = /fixture-start.json.*kit entry "stock".*refused/;
const KIT_PLACEMENT_REFUSAL = /kit entry "stock".*ordinary inventory placement refused/;
const makeStart = (overrides: Partial<StartDef> = {}): StartDef => ({
  id: 'fixture_start',
  reentry: fixtureReentry(),
  site: layout.id,
  kit: [
    { id: 'bag', item: 'fixture_start_bag', condition: 0.7, destination: { kind: 'worn' } },
    { id: 'stock', item: 'fixture_start_stock', count: 2, destination: { kind: 'pocket', parent: 'bag', pocket: 0 } },
    { id: 'held', item: 'fixture_start_stock', destination: { kind: 'hand', role: 'dominant' } },
    { id: 'off', item: 'fixture_start_stock', destination: { kind: 'hand', role: 'off' } },
  ],
  wounds: [],
  skills: {},
  recipes: [],
  abilities: [],
  pools: [],
  ...overrides,
});
const sources = (start = makeStart()) =>
  fixtureSources([
    {
      source: 'fixture-start.json',
      data: {
        layouts: [layout],
        starts: [start],
        wearSlots: [
          {
            id: 'fixture_start_carry',
            label: 'Fixture carry',
            attachmentFrames: ['torso'],
            inventory: { visibility: 'always', order: 0 },
            selfView: 'frame',
          },
        ],
        items: [
          {
            id: 'fixture_start_bag',
            name: 'Fixture bag',
            category: 'clothing',
            weight: 1,
            size: [1, 1],
            wearable: { slot: 'fixture_start_carry', encumbrance: 0 },
            container: { pockets: [{ grid: [2, 2], handlingSimSeconds: 0 }] },
          },
          {
            id: 'fixture_debug_bag',
            name: 'Fixture debug bag',
            category: 'bag',
            weight: 1,
            size: [1, 1],
            wearable: { slot: 'fixture_start_carry', encumbrance: 0 },
            debugStartKit: true,
            container: { stockpile: true, maxCount: 20, pockets: [{ layout: 'pile', handlingSimSeconds: 0 }] },
          },
          {
            id: 'fixture_start_stock',
            name: 'Fixture stock',
            category: 'material',
            size: [1, 1],
            weight: 1,
            stack: 5,
            stockpileStack: 10,
          },
          { id: 'fixture_start_large', name: 'Fixture large item', category: 'material', size: [3, 3], weight: 1 },
        ],
        skills: [{ id: FIXTURE_SKILL, name: 'Fixture skill' }],
        recipeCategories: [{ id: 'fixture_category', label: 'Fixture category', order: 0 }],
        recipes: [
          {
            id: 'fixture_start_recipe',
            result: { item: 'fixture_start_stock', count: 1 },
            timeGameMinutes: 1,
            skills: {},
            qualities: {},
            components: [[{ item: 'fixture_start_stock', count: 1 }]],
          },
        ],
      },
    },
    fixtureMagicSource(),
  ]);

describe('start kit quantities', () => {
  it.each([
    { kind: 'pile', stockpile: false, quantity: 17, parent: 'bag' },
    { kind: 'pocket', stockpile: false, quantity: 12, parent: 'bag' },
    { kind: 'stockpile', stockpile: true, quantity: 17, parent: 'bag' },
    { kind: 'automatic-debug-pocket', stockpile: true, quantity: 17, parent: 'debug_start_kit' },
  ])('lands bounded batches in deterministic order in a $kind destination', ({ kind, stockpile, quantity, parent }) => {
    const start = makeStart({
      kit: [
        ...(kind === 'pile' || kind === 'automatic-debug-pocket'
          ? []
          : [
              {
                id: parent,
                item: stockpile ? 'fixture_debug_bag' : 'fixture_start_bag',
                destination: { kind: 'worn' as const },
              },
            ]),
        {
          id: 'stock',
          item: 'fixture_start_stock',
          count: quantity,
          condition: 0.7,
          destination: kind === 'pile' ? { kind: 'pile', pos: [0, 0, 0] } : { kind: 'pocket', parent, pocket: 0 },
        },
      ],
    });
    const result = buildRegistry(sources(start));
    expect(result.issues).toEqual([]);
    const inventory = new Inventory(result.registry);
    if (kind === 'automatic-debug-pocket') {
      const bag = inventory.create('fixture_debug_bag');
      expect(inventory.add(bag, { kind: 'worn' })).toBe(true);
      applyStartKit(inventory, start, 0, new Map([[parent, bag]]));
    } else {
      applyStartKit(inventory, start);
    }
    const items = (
      kind === 'pile' ? inventory.piles.get('0,0,0')!.items : inventory.worn.fixture_start_carry!.pockets![0]!
    ).map(({ item }) => item);
    const def = result.registry.items.get('fixture_start_stock')!;
    const limit = itemStackLimit(def, stockpile);
    expect(items.map(({ count }) => count)).toEqual([
      ...Array.from({ length: Math.floor(quantity / limit) }, () => limit),
      ...(quantity % limit ? [quantity % limit] : []),
    ]);
    expect(items.reduce((sum, item) => sum + item.count, 0)).toBe(quantity);
    expect(items.every(({ condition }) => condition === 0.7)).toBe(true);
    expect(items.map(({ uid }) => uid)).toEqual([...items.map(({ uid }) => uid)].sort((a, b) => a - b));
    expect(new Set(items.map(({ uid }) => uid)).size).toBe(items.length);
  });

  it('creates distinct singleton items for a quantity of non-stackable stock', () => {
    const start = makeStart({
      kit: [{ id: 'stock', item: 'fixture_start_large', count: 3, destination: { kind: 'pile', pos: [0, 0, 0] } }],
    });
    const result = buildRegistry(sources(start));
    expect(result.issues).toEqual([]);
    const inventory = new Inventory(result.registry);
    applyStartKit(inventory, start);
    const items = inventory.piles.get('0,0,0')!.items.map(({ item }) => item);
    expect(items).toHaveLength(3);
    expect(items.every(({ count }) => count === 1)).toBe(true);
    expect(new Set(items.map(({ uid }) => uid)).size).toBe(items.length);
  });

  const ambiguous: [string, Partial<StartDef['kit'][number]>, StartDef['kit'], string][] = [
    ['hand', { destination: { kind: 'hand', role: 'dominant' } }, [], 'hand'],
    ['worn', { item: 'fixture_start_bag', count: 2, destination: { kind: 'worn' } }, [], 'worn'],
    [
      'slot',
      { destination: { kind: 'slot', parent: 'bag', slot: 'fixture_slot' } },
      [{ id: 'bag', item: 'fixture_start_bag', destination: { kind: 'worn' } }],
      'slot',
    ],
    [
      'parent',
      {},
      [{ id: 'child', item: 'fixture_start_stock', destination: { kind: 'pocket', parent: 'stock', pocket: 0 } }],
      'parent',
    ],
    ['cartridges', { cartridges: [] }, [], 'per-instance state'],
    ['cylinder', { cylinder: { chambers: [], aligned: 0, open: false, cocked: false } }, [], 'per-instance state'],
    ['fill', { fill: 0.5 }, [], 'per-instance state'],
    ['lit', { lit: true }, [], 'per-instance state'],
  ];
  it.each(ambiguous)('attributes an ambiguous %s batch to the authored count', (_kind, fields, extra, reason) => {
    const entry: StartDef['kit'][number] = {
      id: 'stock',
      item: 'fixture_start_stock',
      count: 6,
      destination: { kind: 'pile', pos: [0, 0, 0] },
      ...fields,
    };
    const start = makeStart({ kit: [entry, ...extra] });
    const result = buildRegistry(sources(start));
    const issue = expect.objectContaining({
      path: 'starts[0].kit[0].count',
      message: expect.stringContaining(reason),
    });
    expect(result.issues).toEqual(fields.destination?.kind === 'worn' ? [issue] : expect.arrayContaining([issue]));
    const admitted = buildRegistry(sources());
    expect(admitted.issues).toEqual([]);
    expect(() => applyStartKit(new Inventory(admitted.registry), start)).toThrow(reason);
  });

  it('creates distinct vessels with independent default contents for a quantity row', () => {
    const quantity = 3;
    const vessel = {
      id: 'fixture_start_vessel',
      name: 'Fixture vessel',
      category: 'misc',
      size: [1, 1],
      weight: 1,
      workInProgress: false,
      vessel: {
        capacityMicrolitres: 20,
        accepts: 'any',
        initialContents: { kind: 'filled', liquid: 'fixture_start_liquid', volumeMicrolitres: 10 },
      },
    };
    const start = makeStart({
      kit: [{ id: 'stock', item: vessel.id, count: quantity, destination: { kind: 'pile', pos: [0, 0, 0] } }],
    });
    const result = buildRegistry([
      ...sources(start),
      {
        source: 'fixture-start-vessel.json',
        data: {
          items: [vessel],
          liquids: [{ id: 'fixture_start_liquid', name: 'Fixture liquid', densityGramsPerMillilitre: 1 }],
        },
      },
    ]);
    expect(result.issues).toEqual([]);
    const inventory = new Inventory(result.registry);
    applyStartKit(inventory, start);
    const items = inventory.piles.get('0,0,0')!.items.map(({ item }) => item);
    const { initialContents } = result.registry.items.get(vessel.id)!.vessel!;
    expect(items).toHaveLength(quantity);
    expect(new Set(items.map(({ uid }) => uid)).size).toBe(quantity);
    expect(new Set(items.map(({ liquidContents }) => liquidContents)).size).toBe(quantity);
    for (const item of items) {
      expect(item.count).toBe(1);
      expect(item.liquidContents).toEqual(initialContents);
      expect(item.liquidContents).not.toBe(initialContents);
    }
  });

  it.each(['pile', 'pocket'] as const)('reports the authored row when ordinary %s placement refuses', (kind) => {
    const admitted = buildRegistry(sources());
    expect(admitted.issues).toEqual([]);
    const stock = admitted.registry.items.get('fixture_start_stock')!;
    const destination: StartDef['kit'][number]['destination'] =
      kind === 'pile' ? { kind, pos: [0, 0, 0] } : { kind, parent: 'bag', pocket: 0 };
    const start = makeStart({
      kit: [
        kind === 'pile'
          ? {
              id: 'full',
              item: stock.id,
              count: PILE_GRID.w * PILE_GRID.h * itemStackLimit(stock),
              destination,
            }
          : makeStart().kit[0]!,
        { id: 'stock', item: stock.id, count: kind === 'pile' ? 1 : 25, destination },
      ],
    });
    expect(buildRegistry(sources(start)).issues).toEqual([
      expect.objectContaining({
        source: 'fixture-start.json',
        path: 'starts[0].kit[1].destination',
        message: expect.stringMatching(KIT_PLACEMENT_REFUSAL),
      }),
    ]);
    expect(() => applyStartKit(new Inventory(admitted.registry), start)).toThrow(PLACEMENT_REFUSAL);
  });

  it('validates kit landing without executing world-owned start work', () => {
    const start = makeStart({
      supportLoss: [[0, 0, 0]],
      fires: [{ cell: [1, 0, 0], strength: 1 }],
    });
    expect(buildRegistry(sources(start)).issues).toEqual([]);
  });
});

it('rejects every item when more than one claims the debug start kit', () => {
  const extra = {
    id: 'fixture_second_debug_bag',
    name: 'Fixture second debug bag',
    category: 'bag',
    weight: 1,
    size: [1, 1],
    wearable: { slot: 'fixture_start_carry', encumbrance: 0 },
    debugStartKit: true,
    workInProgress: true,
  };
  const result = buildRegistry([...sources(), { source: 'fixture-second-debug-bag.json', data: { items: [extra] } }]);
  expect(result.issues.filter(({ path }) => path.endsWith('.debugStartKit'))).toHaveLength(2);
});

it('rejects a non-wearable debug start kit', () => {
  const item = {
    id: 'fixture_nonwearable_debug_bag',
    name: 'Fixture non-wearable debug bag',
    category: 'bag',
    weight: 1,
    size: [1, 1],
    debugStartKit: true,
    workInProgress: true,
  };
  expect(
    buildRegistry([...sources(), { source: 'fixture-nonwearable-debug-bag.json', data: { items: [item] } }]).issues,
  ).toContainEqual(expect.objectContaining({ message: 'the debug start kit must be wearable' }));
});

it('rejects a debug-kit pocket when the start owns its wear slot', () => {
  const start = makeStart({
    kit: [
      { id: 'backpack', item: 'fixture_start_bag', destination: { kind: 'worn' } },
      {
        id: 'stock',
        item: 'fixture_start_stock',
        destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 },
      },
    ],
  });
  expect(buildRegistry(sources(start)).issues).toContainEqual(
    expect.objectContaining({
      path: 'starts[0].kit[1].destination.parent',
      message: 'missing parent "debug_start_kit"',
    }),
  );
});

it('rejects a start row that claims the automatic debug-kit id', () => {
  const start = makeStart({
    kit: [{ id: 'debug_start_kit', item: 'fixture_start_bag', destination: { kind: 'worn' } }],
  });
  expect(buildRegistry(sources(start)).issues).toContainEqual(
    expect.objectContaining({
      path: 'starts[0].kit[0].id',
      message: '"debug_start_kit" is reserved for the automatic debug kit',
    }),
  );
});

it('admits authored starts without requiring starts in a lower-layer stack', () => {
  const result = buildRegistry(sources());
  expect(result.issues).toEqual([]);
  expect(result.registry.starts.get(makeStart().id)).toEqual(makeStart());
  const lower = buildRegistry([]);
  expect(lower.issues).toEqual([]);
  expect(lower.registry.starts.size).toBe(0);
});

it('attributes conflicting site defaults to both authored rows at admission', () => {
  const first = makeStart({ defaultForSite: true });
  const second = { ...first, id: 'fixture_other_start' };
  const result = buildRegistry([...sources(first), { source: 'fixture-other-start.json', data: { starts: [second] } }]);
  expect(result.issues).toEqual([
    expect.objectContaining({ source: 'fixture-start.json', path: 'starts[0].defaultForSite' }),
    expect.objectContaining({ source: 'fixture-other-start.json', path: 'starts[0].defaultForSite' }),
  ]);
});

it.each(['city', 'forest', 'weatheringTest'])('admits a start for the existing %s generator', (site) => {
  expect(buildRegistry(sources(makeStart({ site }))).issues).toEqual([]);
});

it.each(['pocket', 'slot'] as const)('rejects a nonexistent parent %s at admission', (kind) => {
  const start = makeStart();
  start.kit[1]!.destination =
    kind === 'pocket'
      ? { kind: 'pocket', parent: 'bag', pocket: 1 }
      : { kind: 'slot', parent: 'bag', slot: 'fixture_missing_slot' };
  expect(buildRegistry(sources(start)).issues).toEqual([
    expect.objectContaining({ source: 'fixture-start.json', path: `starts[0].kit[1].destination.${kind}` }),
  ]);
});

it.each([
  ['site', { site: 'fixture_missing_site' }, '.site'],
  ['skill', { skills: { [MISSING_SKILL]: 1 } }, '.skills.fixture_missing_skill'],
  ['recipe', { recipes: ['fixture_missing_recipe'] }, '.recipes[0]'],
  ['wound', { wounds: [{ region: 'leftLeg', bleeding: 'fixture_missing_tier' }] }, '.wounds[0].bleeding'],
] as const)('attributes an unresolved %s to its start row', (_kind, overrides, suffix) => {
  const result = buildRegistry(sources(makeStart(overrides as Partial<StartDef>)));
  expect(result.issues).toEqual([
    expect.objectContaining({ source: 'fixture-start.json', path: `starts[0]${suffix}` }),
  ]);
});

it.each([
  'duplicate',
  'missing-parent',
  'cycle',
  'duplicate-worn',
  'duplicate-hand',
  'missing-item',
  'not-a-magazine',
] as const)('rejects malformed kit ownership or references: %s', (kind) => {
  const start = makeStart();
  if (kind === 'duplicate') {
    start.kit[1]!.id = start.kit[0]!.id;
  } else if (kind === 'missing-parent') {
    start.kit[1]!.destination = { kind: 'pocket', parent: 'absent', pocket: 0 };
  } else if (kind === 'cycle') {
    start.kit[0]!.destination = { kind: 'pocket', parent: 'stock', pocket: 0 };
  } else if (kind === 'duplicate-worn') {
    start.kit.push({ ...start.kit[0]!, id: 'second_bag' });
  } else if (kind === 'duplicate-hand') {
    start.kit[3]!.destination = { kind: 'hand', role: 'dominant' };
  } else if (kind === 'missing-item') {
    start.kit[0]!.item = 'fixture_missing_item';
  } else {
    start.kit[2]!.cartridges = [];
  }
  const result = buildRegistry(sources(start));
  expect(result.issues.length).toBeGreaterThan(0);
  expect(
    result.issues.every(({ source, path }) => source === 'fixture-start.json' && path.startsWith('starts[0].kit')),
  ).toBe(true);
});

it('bounds authored skill levels and rejects side-named hands', () => {
  expect(() => parse(StartSchema, makeStart({ skills: { [FIXTURE_SKILL]: Number.POSITIVE_INFINITY } }))).toThrow();
  const start = makeStart();
  expect(() =>
    parse(StartSchema, { ...start, kit: [{ ...start.kit[2], destination: { kind: 'hand', role: 'left' } }] }),
  ).toThrow();
});

describe('debug and fixture starts', () => {
  type Pack = ReturnType<typeof readAvailablePacks>[number];
  const contentOf = (pack: Pack) =>
    pack.manifest.files
      .filter(({ kind }) => kind === 'content')
      .map(({ path }) => pack.files.find(({ source }) => source === path)!);
  const debugStartsOf = (pack: Pack) =>
    contentOf(pack)
      .flatMap(({ data }) => (data as { starts?: StartDef[] }).starts ?? [])
      .filter((start) => start.debugOnly)
      .map((start) => parse(StartSchema, start));

  // A start's skill levels come from `startSkills` over whatever skills its stack defines, so the authored rows decide
  // this alone and no pack stack is built. The new-game application cases cover how the levels reach the character.
  it('start the player with every content skill at its top level unless the start opts out', () => {
    const starts = readAvailablePacks('.')
      .flatMap(debugStartsOf)
      .filter(({ allSkills }) => allSkills !== null);
    expect(starts).not.toEqual([]);
    for (const { id, allSkills, skills } of starts) {
      expect([id, allSkills, Object.entries(skills).filter(([, level]) => level !== SKILL_LEVEL_MAX)]).toEqual([
        id,
        SKILL_LEVEL_MAX,
        [],
      ]);
    }
  });

  // Each start needs its own pack's stack, so this walk grows with every look and runs only in the sweep. Every PR
  // still assembles each start's own kit rows through `startIssues` in validate over every selection, with the debug
  // kit only standing in as a parent a row may name; nothing there creates or places the debug kit itself. Placing it
  // at application is covered by the new-game application debug-kit cases on a fixture, not on shipped starts.
  sweepGroup('every debug start against its own pack stack', () => {
    it('places every fixture start kit', () => {
      // Each start is walked against its own pack's stack, as `src/cli/validate.ts` scopes each start: the base
      // registry already holds the default packs, so only the stack's opt-in files are laid over it.
      const available = readAvailablePacks('.');
      const defaults = available.filter(({ manifest }) => !manifest.optIn);
      const fixtures = available.flatMap((pack) => {
        const starts = debugStartsOf(pack);
        if (starts.length === 0) {
          return [];
        }
        const registry = pack.manifest.optIn
          ? baseRegistryWith(selectFolderClosure([pack.manifest.id], available, defaults).flatMap(contentOf))
          : baseRegistry();
        return starts.map((start) => ({ start, registry }));
      });
      expect(fixtures).not.toEqual([]);
      for (const { start, registry } of fixtures) {
        const character = new Character(registry, { handedness: 'right' });
        const inventory = new Inventory(registry, undefined, undefined, character);
        const body = new Body(claimed(registry.body, 'player')!);
        expect(() =>
          applyStartState(inventory, start, {
            fresh: true,
            debugStartKit: true,
            character,
            body,
            damageCell: () => undefined,
            igniteCell: () => true,
            loseSupport: () => undefined,
            setSwitch: () => undefined,
          }),
        ).not.toThrow();
      }
    });
  });
});

it('keeps the breach look release-check pile full through ordinary placement admission', () => {
  const { inventory, registry } = fixtureLookKit(
    'skelly.deadvox.scenario.test-house.breach-charge-look',
    'breachchargelook',
  );
  const pile = [...inventory.piles.values()].find(({ items }) =>
    items.some(({ item }) => registry.items.get(item.type)?.explosive),
  )!;
  expect(pile).toBeDefined();
  const charge = inventory.create(pile.items[0]!.item.type);
  expect(inventory.planAdd(charge, { kind: 'pile', pos: pile.pos }).ok).toBe(false);
});

it('can project a charge taken from the breach look kit after pulling its pin', () => {
  const { inventory, registry } = fixtureLookKit(
    'skelly.deadvox.scenario.test-house.breach-charge-look',
    'breachchargelook',
  );
  const bag = Object.values(inventory.worn).find((item) =>
    item?.pockets?.some((pocket) => pocket.some(({ item: child }) => registry.items.get(child.type)?.explosive)),
  )!;
  expect(bag).toBeDefined();
  const charge = bag.pockets!.flat().find(({ item }) => registry.items.get(item.type)?.explosive)!.item;
  expect(inventory.move(charge, { kind: 'hand', side: 'left' }).ok).toBe(true);
  const fuses = new Fuses(
    registry,
    {
      items: () => [...inventory.items()].map(({ item }) => item),
      resolve: (uid) => inventory.itemByUid(uid),
    },
    () => undefined,
  );
  expect(fuses.togglePin(charge)).toBe('pulled');
  expect(() => inventory.project()).not.toThrow();
  expect(inventory.project().itemByUid(charge.uid)?.pinPulled).toBe(true);
});

describe('new-game application', () => {
  const setup = (start: StartDef, handedness: 'left' | 'right' = 'right') => {
    const registry = baseRegistryWith(sources(start));
    const character = new Character(registry, { handedness });
    const inventory = new Inventory(registry, undefined, undefined, character);
    const body = new Body(claimed(registry.body, 'player')!);
    return {
      registry,
      inventory,
      character,
      body,
      fresh: true,
      damageCell: () => {
        throw new Error('Unexpected start cell damage');
      },
    };
  };

  it.each(['left', 'right'] as const)('uses ordinary inventory ownership and %s-handed roles', (handedness) => {
    const start = makeStart({ skills: { [FIXTURE_SKILL]: 3 } });
    const unordered = { ...start, kit: [...start.kit].reverse() };
    const context = setup(unordered, handedness);
    applyStartState(context.inventory, unordered, context);
    const bag = context.inventory.worn.fixture_start_carry!;
    expect(bag.condition).toBe(start.kit[0]!.condition);
    expect(bag.pockets![0]!.map(({ item }) => ({ type: item.type, count: item.count }))).toEqual([
      { type: start.kit[1]!.item, count: start.kit[1]!.count },
    ]);
    expect(context.inventory.hands[handedness]?.type).toBe(start.kit[2]!.item);
    expect(context.inventory.hands[handedness === 'left' ? 'right' : 'left']?.type).toBe(start.kit[3]!.item);
    expect(context.character.skills.fixture_start_skill).toBe(start.skills.fixture_start_skill);
    expect(context.character.practice.fixture_start_skill).toBe(0);
  });

  it("grants every content skill at the start's level, its own skills over it", () => {
    const start = makeStart({ kit: [], allSkills: SKILL_LEVEL_MAX, skills: { [FIXTURE_SKILL]: 3 } });
    const context = setup(start);
    applyStartState(context.inventory, start, context);
    expect(context.registry.skills.size).toBeGreaterThan(1);
    for (const skill of context.registry.skills.keys()) {
      expect([skill, context.character.skills[skill]]).toEqual([
        skill,
        skill === FIXTURE_SKILL ? start.skills[FIXTURE_SKILL] : SKILL_LEVEL_MAX,
      ]);
    }
  });

  const debugStart = () => {
    const start = makeStart({ kit: [] });
    const context = setup(start);
    applyStartState(context.inventory, start, { ...context, debugStartKit: true });
    return { context, start, bag: context.inventory.worn.fixture_start_carry! };
  };

  it('wears the debug kit on a fresh run with a free slot', () => {
    expect(debugStart().bag.type).toBe('fixture_debug_bag');
  });

  it('joins material beyond a carried stack in the debug kit', () => {
    const { bag, context } = debugStart();
    const stack = context.registry.items.get('fixture_start_stock')!.stack!;
    expect(
      context.inventory.add(context.inventory.create('fixture_start_stock', stack), {
        kind: 'pocket',
        owner: bag,
        pocket: 0,
      }),
    ).toBe(true);
    expect(
      context.inventory.add(context.inventory.create('fixture_start_stock', stack), {
        kind: 'pocket',
        owner: bag,
        pocket: 0,
      }),
    ).toBe(true);
    expect(bag.pockets![0]![0]!.item.count).toBeGreaterThan(stack);
  });

  it('takes authored debug-kit material as a carried stack', () => {
    const start = makeStart({
      kit: [
        {
          id: 'stock',
          item: 'fixture_start_stock',
          count: 10,
          destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 },
        },
      ],
    });
    const context = setup(start);
    expect(startIssues(context.registry)).toEqual([]);
    applyStartState(context.inventory, start, { ...context, debugStartKit: true });
    const bag = context.inventory.worn.fixture_start_carry!;
    const stack = context.registry.items.get('fixture_start_stock')!.stack!;
    const stocked = bag.pockets![0]![0]!.item;
    expect(context.inventory.move(stocked, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(context.inventory.hands.right!.count).toBeLessThanOrEqual(stack);
  });

  it('does not add the debug kit to a restored run', () => {
    const { context, start } = debugStart();
    const restored = context.inventory.snapshotState();
    applyStartState(context.inventory, start, { ...context, fresh: false, debugStartKit: true });
    expect(context.inventory.snapshotState()).toEqual(restored);
  });

  it('does not wear the debug kit outside a debug run', () => {
    const start = makeStart({ kit: [] });
    const ordinary = setup(start);
    applyStartState(ordinary.inventory, start, ordinary);
    expect(ordinary.inventory.worn.fixture_start_carry).toBeUndefined();
  });

  it('leaves a start-owned back item worn', () => {
    const occupied = setup(makeStart());
    applyStartState(occupied.inventory, occupied.registry.starts.get('fixture_start')!, {
      ...occupied,
      debugStartKit: true,
    });
    expect(occupied.inventory.worn.fixture_start_carry?.type).toBe('fixture_start_bag');
  });

  it('applies named wounds and explicit recipe knowledge through their owners', () => {
    const start = makeStart({ kit: [], recipes: ['fixture_start_recipe'] });
    const context = setup(start);
    const tier = context.body.tuning.bleeding.tiers.find(({ bloodLossPerSimSecond }) => bloodLossPerSimSecond > 0);
    expect(tier).toBeDefined();
    start.wounds = [{ region: 'leftLeg', bleeding: tier!.id }];
    expect(context.character.knownRecipes.has(start.recipes[0]!)).toBe(false);
    const { health } = context.body;
    applyStartState(context.inventory, start, context);
    expect(context.character.knownRecipes.has(start.recipes[0]!)).toBe(true);
    expect(context.body.bleedingTier(start.wounds[0]!.region)?.id).toBe(start.wounds[0]!.bleeding);
    expect(context.body.health).toBe(health);
  });

  it('lights an authored start lamp through the light owner at the start calendar and rejects non-lights', () => {
    const start = makeStart({
      kit: [{ id: 'lamp', item: 'oil_lamp', lit: true, destination: { kind: 'hand', role: 'dominant' } }],
    });
    expect(parse(StartSchema, start).kit[0]!.lit).toBe(true);
    const context = setup(start);
    const calendar = 12_345;
    applyStartState(context.inventory, start, { ...context, calendar });
    expect(context.inventory.hands.right?.on).toBe(true);
    expect(context.inventory.hands.right?.litAtGameTimestamp).toBe(calendar);
    context.registry.starts.set(start.id, start);
    expect(startIssues(context.registry).filter(({ id }) => id === start.id)).toEqual([]);
    start.kit[0]!.item = 'fixture_start_stock';
    expect(startIssues(context.registry)).toContainEqual(
      expect.objectContaining({ id: start.id, path: { list: 'kit', element: 'lamp', path: '.lit' } }),
    );
    const refused = setup(makeStart({ kit: [] }));
    expect(() => applyStartState(refused.inventory, start, refused)).toThrow('kit entry "lamp"');
  });

  it('fills a magazine from authored rounds without sharing the row array', () => {
    const start = makeStart({ kit: [] });
    const context = setup(start);
    const magazine = [...context.registry.items.values()].find(({ id }) => magazineSpec(context.registry, id));
    expect(magazine).toBeDefined();
    const spec = magazineSpec(context.registry, magazine!.id)!;
    const round = [...context.registry.items.values()].find(({ ammo }) => ammo?.calibre === spec.calibre);
    expect(round).toBeDefined();
    context.registry.items.set('fixture_start_magazine', { ...magazine!, id: 'fixture_start_magazine' });
    context.registry.items.set('fixture_start_round', { ...round!, id: 'fixture_start_round' });
    start.kit = [
      {
        id: 'loaded',
        item: 'fixture_start_magazine',
        cartridges: ['fixture_start_round'],
        destination: { kind: 'hand', role: 'dominant' },
      },
    ];
    applyStartState(context.inventory, start, context);
    expect(context.inventory.hands.right?.cartridges).toEqual(start.kit[0]!.cartridges);
    expect(context.inventory.hands.right?.cartridges).not.toBe(start.kit[0]!.cartridges);
  });

  it("starts a battery, a tool's consumable, a lamp and a liquid container at an authored share of their own capacity", () => {
    const start = makeStart({ kit: [] });
    const { registry } = setup(start);
    const items = [...registry.items.values()];
    const fill = 0.25;
    const fuelled = items.find((def) => def.tool && def.consumableSlot);
    const holders = [
      items.find(({ consumable }) => consumable && !consumable.rechargeable),
      items.find(({ consumable }) => consumable?.rechargeable),
      fuelled && registry.items.get(wantedConsumable(registry, fuelled.id)),
      items.find(({ light, vessel }) => light?.liquidFuel && vessel),
      items.find(({ light, vessel }) => !light && vessel?.initialContents.kind === 'filled'),
    ];
    expect(holders.every(Boolean)).toBe(true);
    const share = (item: Item): number | undefined => {
      const def = registry.items.get(item.type)!;
      return def.vessel && !def.light
        ? (item.liquidContents?.kind === 'filled' ? item.liquidContents.volumeMicrolitres : 0) /
            def.vessel.capacityMicrolitres
        : chargeShare(registry, item);
    };
    for (const holder of holders) {
      start.kit = [{ id: 'held', item: holder!.id, fill, destination: { kind: 'hand', role: 'dominant' } }];
      registry.starts.set(start.id, start);
      expect(startIssues(registry).filter(({ id }) => id === start.id)).toEqual([]);
      const context = setup(start);
      applyStartState(context.inventory, start, context);
      expect(share(context.inventory.hands.right!)).toBeCloseTo(fill, 5);
    }
    start.kit = [{ id: 'held', item: 'fixture_start_stock', fill, destination: { kind: 'hand', role: 'dominant' } }];
    expect(startIssues(registry)).toContainEqual(
      expect.objectContaining({ id: start.id, path: { list: 'kit', element: 'held', path: '.fill' } }),
    );
  });

  const cylinderFixture = () => {
    const start = makeStart({ kit: [] });
    const context = setup(start);
    const gun = [...context.registry.items.values()].find(({ firearm }) => firearm?.revolver)!;
    const model = context.registry.models.get(gun.model!)!;
    const round = [...context.registry.items.values()].find(({ ammo }) => ammo?.calibre === model.gun!.calibre)!;
    context.registry.items.set('fixture_revolver', { ...gun, id: 'fixture_revolver' });
    context.registry.items.set('fixture_round', { ...round, id: 'fixture_round' });
    const cylinder = {
      chambers: Array.from({ length: model.gun!.revolver!.chambers }, (_, index) =>
        index === 0 ? { state: 'round' as const, roundType: 'fixture_round' } : { state: 'empty' as const },
      ),
      aligned: 0,
      open: true,
      cocked: false,
    };
    start.kit = [{ id: 'gun', item: 'fixture_revolver', cylinder, destination: { kind: 'hand', role: 'dominant' } }];
    context.registry.starts.set(start.id, start);
    return { start, context, cylinder };
  };

  it('applies an admitted cylinder through its item owner without aliasing authored state', () => {
    const { start, context, cylinder } = cylinderFixture();
    expect(startIssues(context.registry).filter(({ id }) => id === start.id)).toEqual([]);
    applyStartState(context.inventory, start, context);
    const applied = context.inventory.hands.right!.firearm!.cylinder!;
    expect(applied).toEqual(cylinder);
    applied.chambers[0] = { state: 'case' };
    expect(cylinder.chambers[0]!.state).toBe('round');
  });

  it.each(['count', 'calibre', 'alignment', 'cocked', 'not-revolver'] as const)(
    'attributes invalid authored cylinder %s at admission and application',
    (kind) => {
      const { start, context, cylinder } = cylinderFixture();
      if (kind === 'count') {
        cylinder.chambers.pop();
      }
      if (kind === 'calibre') {
        cylinder.chambers[0] = { state: 'round', roundType: 'fixture_start_stock' };
      }
      if (kind === 'alignment') {
        cylinder.aligned = cylinder.chambers.length;
      }
      if (kind === 'cocked') {
        cylinder.cocked = true;
      }
      if (kind === 'not-revolver') {
        start.kit[0]!.item = 'fixture_start_stock';
      }
      expect(startIssues(context.registry)).toContainEqual(
        expect.objectContaining({ id: start.id, path: { list: 'kit', element: 'gun', path: '.cylinder' } }),
      );
      expect(() => applyStartState(context.inventory, start, context)).toThrow('kit entry "gun"');
    },
  );

  it('loads an integral magazine from authored rounds and attributes a tube past its capacity', () => {
    const start = makeStart({ kit: [] });
    const context = setup(start);
    const gun = [...context.registry.items.values()].find(({ firearm }) => firearm?.pump)!;
    const model = context.registry.models.get(gun.model!)!;
    const round = [...context.registry.items.values()].find(({ ammo }) => ammo?.calibre === model.gun!.calibre)!;
    const tube = Array.from({ length: model.gun!.internalMagazine!.capacity }, () => round.id);
    start.kit = [{ id: 'gun', item: gun.id, tube, destination: { kind: 'hand', role: 'dominant' } }];
    context.registry.starts.set(start.id, start);
    expect(startIssues(context.registry).filter(({ id }) => id === start.id)).toEqual([]);
    applyStartState(context.inventory, start, context);
    expect(context.inventory.hands.right!.firearm!.tube).toEqual(tube);
    expect(context.inventory.hands.right!.firearm!.tube).not.toBe(tube);

    tube.push(round.id);
    expect(startIssues(context.registry)).toContainEqual(
      expect.objectContaining({ id: start.id, path: { list: 'kit', element: 'gun', path: '.tube' } }),
    );
    const refused = setup(start);
    expect(() => applyStartState(refused.inventory, start, refused)).toThrow('kit entry "gun"');
  });

  const slingFixture = () => {
    const start = makeStart({ kit: [] });
    const context = setup(start);
    const gun = [...context.registry.items.values()].find(isLongGun)!;
    const sling = [...context.registry.items.values()].find((item) => item.sling)!;
    const provider = claimed(context.registry.wearSlots, 'slungLongGun');
    if (!(gun && sling && provider)) {
      throw new Error('The sling fixture needs a long gun, sling and carrying provider');
    }
    context.registry.wearSlots.delete(provider.id);
    context.registry.wearSlots.set('fixture_start_slung', { ...provider, id: 'fixture_start_slung' });
    context.registry.items.set('fixture_start_gun', { ...gun, id: 'fixture_start_gun' });
    context.registry.items.set('fixture_start_sling', { ...sling, id: 'fixture_start_sling' });
    start.kit = [
      { id: 'gun', item: 'fixture_start_gun', destination: { kind: 'worn' } },
      { id: 'sling', item: 'fixture_start_sling', destination: { kind: 'slot', parent: 'gun', slot: SLING_SLOT } },
    ];
    context.registry.starts.set(start.id, start);
    return { start, context };
  };

  it.each([false, true])('assembles a worn long gun and sling before placement (child first: %s)', (childFirst) => {
    const { start, context } = slingFixture();
    if (childFirst) {
      start.kit.reverse();
    }
    expect(startIssues(context.registry).filter(({ id }) => id === start.id)).toEqual([]);
    applyStartState(context.inventory, start, context);
    expect(context.inventory.worn.fixture_start_slung?.type).toBe('fixture_start_gun');
    expect(context.inventory.worn.fixture_start_slung?.slots?.[SLING_SLOT]?.type).toBe('fixture_start_sling');
  });

  it.each([false, true])(
    'replaces obsolete defaults before checking authored sibling fits (replacement first: %s)',
    (replacementFirst) => {
      const { start, context } = slingFixture();
      const { registry, inventory } = context;
      const gun = registry.items.get('fixture_start_gun')!;
      const model = registry.models.get(gun.model!)!;
      const attachmentItem = [...registry.items.values()].find((item) => {
        const attachment = registry.models.get(item.model!)?.gun?.attachment;
        return attachment?.mount === 'rail-top' && attachment.kind === 'iron-sight';
      })!;
      const attachmentModel = registry.models.get(attachmentItem.model!)!;
      const attachment = {
        ...attachmentModel.gun!.attachment!,
        properties: { railSpanNotches: { minOffset: 0, maxOffset: 0 } },
      };
      for (const id of ['fixture_obsolete', 'fixture_replacement', 'fixture_sibling']) {
        registry.models.set(id, {
          ...attachmentModel,
          id,
          gun: { attachment: { ...attachment, id } },
        });
        registry.items.set(id, { ...attachmentItem, id, model: id });
      }
      registry.models.set('fixture_start_gun_model', {
        ...model,
        id: 'fixture_start_gun_model',
        gun: {
          ...model.gun,
          attachments: [
            { ...attachment, id: 'fixture_obsolete', node: 'fixture_node', mountedAt: 'fixture_replaced_slot' },
          ],
          attachmentSlots: ['fixture_replaced_slot', 'fixture_sibling_slot'].map((id, notchIndex) => ({
            id,
            mount: 'rail-top' as const,
            position: [0, 0, 0],
            direction: [1, 0, 0],
            up: [0, 1, 0],
            railId: 'fixture_rail',
            notchIndex,
          })),
          compatibility: Object.fromEntries([
            ['fixture_replaced_slot', ['fixture_replacement']],
            ['fixture_sibling_slot', ['fixture_sibling']],
          ]),
          compatibilityPairs: [
            [
              ['fixture_replaced_slot', 'fixture_replacement'],
              ['fixture_sibling_slot', 'fixture_sibling'],
            ],
          ],
        },
      });
      registry.items.set(gun.id, { ...gun, model: 'fixture_start_gun_model' });
      const siblings: StartDef['kit'] = [
        {
          id: 'replacement',
          item: 'fixture_replacement',
          destination: { kind: 'slot', parent: 'gun', slot: 'fixture_replaced_slot' },
        },
        {
          id: 'sibling',
          item: 'fixture_sibling',
          destination: { kind: 'slot', parent: 'gun', slot: 'fixture_sibling_slot' },
        },
      ];
      start.kit.push(...(replacementFirst ? siblings : siblings.reverse()));

      const probe = new Inventory(registry);
      const defaultGun = probe.create(gun.id);
      expect(defaultGun.slots?.fixture_replaced_slot?.type).toBe('fixture_obsolete');
      expect(() => probe.fitSlot(defaultGun, 'fixture_sibling_slot', probe.create('fixture_sibling'))).toThrow(
        'combined attachment fit',
      );
      expect(startIssues(registry).filter(({ id }) => id === start.id)).toEqual([]);
      applyStartState(inventory, start, context);
      const worn = inventory.worn.fixture_start_slung;
      expect(worn?.type).toBe('fixture_start_gun');
      expect(worn?.slots?.fixture_replaced_slot?.type).toBe('fixture_replacement');
      expect(worn?.slots?.fixture_sibling_slot?.type).toBe('fixture_sibling');
      expect(worn?.slots?.[SLING_SLOT]?.type).toBe('fixture_start_sling');
    },
  );

  it('takes the default fitting off each slot a kit row empties, and keeps the rest', () => {
    const { start, context } = slingFixture();
    const probe = new Inventory(context.registry);
    const fittedSlots = (item: Item) =>
      Object.keys(item.slots ?? {}).filter((slot) => item.slots?.[slot] !== undefined);
    const gun = [...context.registry.items.values()].find(
      (item) => isLongGun(item) && fittedSlots(probe.create(item.id)).length > 0,
    );
    if (!gun) {
      throw new Error('No base long gun ships with a default fitting to empty');
    }
    context.registry.items.set('fixture_start_gun', { ...gun, id: 'fixture_start_gun' });
    const defaults = probe.create('fixture_start_gun');
    const [emptied, ...kept] = fittedSlots(defaults);
    start.kit[0] = { ...start.kit[0]!, emptySlots: [emptied!] };
    expect(startIssues(context.registry).filter(({ id }) => id === start.id)).toEqual([]);
    applyStartState(context.inventory, start, context);
    const worn = context.inventory.worn.fixture_start_slung;
    expect(worn?.slots?.[emptied!]).toBeUndefined();
    for (const slot of kept) {
      expect(worn?.slots?.[slot]?.type).toBe(defaults.slots?.[slot]?.type);
    }
    expect(worn?.slots?.[SLING_SLOT]?.type).toBe('fixture_start_sling');
  });

  it('rejects a kit row that empties a slot its item does not certify, at admission and application', () => {
    const { start, context } = slingFixture();
    start.kit[0] = { ...start.kit[0]!, emptySlots: ['fixture_missing_slot'] };
    expect(startIssues(context.registry)).toContainEqual(
      expect.objectContaining({ id: start.id, path: { list: 'kit', element: 'gun', path: '.emptySlots' } }),
    );
    expect(() => applyStartState(context.inventory, start, context)).toThrow('kit entry');
    expect(context.inventory.worn.fixture_start_slung).toBeUndefined();
  });

  it.each(['missing-sling', 'missing-provider', 'duplicate-fitting'] as const)(
    'rejects an invalid completed slung kit at admission and application: %s',
    (kind) => {
      const { start, context } = slingFixture();
      if (kind === 'missing-sling') {
        start.kit.pop();
      } else if (kind === 'missing-provider') {
        context.registry.wearSlots.delete('fixture_start_slung');
      } else {
        start.kit.push({ ...start.kit[1]!, id: 'another_sling' });
      }
      expect(startIssues(context.registry)).toContainEqual(
        expect.objectContaining({
          id: start.id,
          path: { list: 'kit', element: kind === 'duplicate-fitting' ? 'another_sling' : 'gun', path: '.destination' },
        }),
      );
      expect(() => applyStartState(context.inventory, start, context)).toThrow('kit entry');
      expect(context.inventory.worn.fixture_start_slung).toBeUndefined();
    },
  );

  it('fits a named child through ordinary slot certification', () => {
    const start = makeStart({ kit: [] });
    const context = setup(start);
    const lamp = [...context.registry.items.values()].find(({ light, consumableSlot }) => light && consumableSlot);
    expect(lamp).toBeDefined();
    const battery = context.registry.items.get(wantedConsumable(context.registry, lamp!.id))!;
    const fixtureLamp = {
      ...lamp!,
      id: 'fixture_start_lamp',
      consumableSlot: {
        ...lamp!.consumableSlot!,
        accepts: ['fixture_start_battery'],
        comesWith: 'fixture_start_battery',
      },
    };
    context.registry.items.set(fixtureLamp.id, fixtureLamp);
    context.registry.items.set('fixture_start_battery', { ...battery, id: 'fixture_start_battery' });
    start.kit = [
      { id: 'lamp', item: 'fixture_start_lamp', destination: { kind: 'hand', role: 'dominant' } },
      {
        id: 'battery',
        item: 'fixture_start_battery',
        destination: { kind: 'slot', parent: 'lamp', slot: CONSUMABLE_SLOT },
      },
    ];
    applyStartState(context.inventory, start, context);
    expect(context.inventory.hands.right?.slots?.consumable?.type).toBe(start.kit[1]!.item);
    const refused = setup(start);
    refused.registry.items.set(fixtureLamp.id, fixtureLamp);
    refused.registry.items.set('fixture_start_battery', context.registry.items.get('fixture_start_battery')!);
    start.kit[1]!.item = 'fixture_start_stock';
    refused.registry.starts.set(start.id, start);
    expect(startIssues(refused.registry)).toContainEqual(
      expect.objectContaining({ id: start.id, path: { list: 'kit', element: 'battery', path: '.destination' } }),
    );
    expect(() => applyStartState(refused.inventory, start, refused)).toThrow('kit entry "battery"');
  });

  it('ignores authored state during restoration, including the item allocator', () => {
    const start = makeStart();
    const context = setup(start);
    const before = {
      inventory: context.inventory.snapshotState(),
      character: context.character.snapshotState(),
      body: context.body.snapshotState(),
    };
    applyStartState(context.inventory, start, { ...context, fresh: false });
    expect({
      inventory: context.inventory.snapshotState(),
      character: context.character.snapshotState(),
      body: context.body.snapshotState(),
    }).toEqual(before);
  });

  it('grants abilities and full pools on a fresh start, and neither grants again nor refills on load', () => {
    const start = makeStart({ kit: [], ...fixtureMagicGrants() });
    const context = setup(start);
    applyStartState(context.inventory, start, context);
    const { character } = context;
    expect(character.abilityLevel(FIXTURE_ABILITY)).toBe(start.abilities[0]!.level);
    expect(character.poolAmount(FIXTURE_POOL)).toBe(character.poolMaximum(FIXTURE_POOL));
    expect(character.spend(FIXTURE_POOL, character.poolMaximum(FIXTURE_POOL)! / 2)).toBe(true);
    character.awardAbilityPractice(FIXTURE_ABILITY);
    const saved = character.snapshotState();
    const loaded = Character.restoreState(context.registry, structuredClone(saved));
    applyStartState(context.inventory, start, { ...context, character: loaded, fresh: false });
    expect(loaded.snapshotState()).toEqual(saved);
  });
});

function fixtureLookKit(startMod: string, startId: string) {
  const available = readAvailablePacks('.');
  const packs = selectFolderClosure(
    [startMod],
    available,
    available.filter(({ manifest }) => !manifest.optIn),
  );
  const registry = baseRegistryWith(
    packs.flatMap((pack) =>
      pack.manifest.files
        .filter(({ kind }) => kind === 'content')
        .map(({ path }) => pack.files.find(({ source }) => source === path)!),
    ),
  );
  const start = registry.starts.get(startId);
  if (!start) {
    throw new Error(`Missing authored look start "${startId}"`);
  }
  const character = new Character(registry);
  const inventory = new Inventory(registry, undefined, undefined, character);
  applyStartState(inventory, start, {
    fresh: true,
    character,
    body: new Body(claimed(registry.body, 'player')!),
    damageCell: () => {
      throw new Error('Unexpected start cell damage');
    },
  });
  return { inventory, registry };
}
