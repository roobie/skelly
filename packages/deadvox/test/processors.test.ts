import type { BlockEntity } from '@skelly/engine/internal/core/blockEntities.ts';
import { createColumnSupply } from '@skelly/engine/internal/core/columnSupply.ts';
import type { WorkPlan } from '@skelly/engine/internal/core/crafting.ts';
import { planDisassembly } from '@skelly/engine/internal/core/disassembly.ts';
import { abortProcessor, fireProcessor } from '@skelly/engine/internal/core/processors.ts';
import { gameMinutes } from '@skelly/engine/internal/core/time.ts';
import { createCommandRouter } from '@skelly/engine/internal/game/commandRouter.ts';
import { Inventory } from '@skelly/engine/inventory';
import type { SaveSnapshot } from '@skelly/engine/save';
import type { Vec3 } from '@skelly/engine/world';
import { processControlPanel } from '@skelly/presentation/internal/ui/processPanel.ts';
import { describe, expect, it } from 'vitest';
import { routerPorts } from './commandRouterPorts.ts';
import {
  BURN,
  BURN_MINUTES,
  CHAR,
  handRecipe,
  KILN,
  kiln,
  LOG,
  PITH,
  plain,
  processorContent,
  SHORT,
  SHORT_MINUTES,
  SPLIT,
  STARTER,
} from './fixtures/processorFixture.ts';
import { bluntBlowLanding } from './pieceBlows.ts';
import { arrange, blockSize, fixture } from './powerCableFixture.ts';

/** An ordinary recipe for part of a stack of logs. */
const HALVE = 'process_fixture_halve';
/** A world repair of the kiln itself. */
const MEND = 'process_fixture_mend';
/** The same repair, and a block to place, each out of what only a firing makes. */
const MEND_WITH_CHAR = 'process_fixture_mend_with_char';
const BUILD_WITH_CHAR = 'process_fixture_build_with_char';
const bench = {
  skill: 'crafting',
  timeGameMinutes: 1,
  yields: [{ item: PITH, count: 1, fractions: [0.5, 1], rounding: 'floor' }],
};
const { registry, issues } = processorContent({
  base: true,
  items: [plain(LOG, { disassembly: bench })],
  // Its ruin leaves something of its own, so it needs room even with nothing in the chamber.
  furniture: [kiln(KILN, { takeApart: { yield: bench }, ruin: { debris: [{ item: PITH, count: 1 }] } })],
  recipes: [
    handRecipe(HALVE, { components: [[{ item: LOG, count: 2 }]] }),
    handRecipe(MEND, {
      kind: 'repair',
      repair: { entity: KILN, skill: 'crafting', amount: 1, perSkill: 0 },
      components: [[{ item: PITH, count: 1 }]],
    }),
    handRecipe(MEND_WITH_CHAR, {
      kind: 'repair',
      repair: { entity: KILN, skill: 'crafting', amount: 1, perSkill: 0 },
      components: [[{ item: CHAR, count: 1 }]],
    }),
    handRecipe(BUILD_WITH_CHAR, {
      result: { block: 'plank_floor', count: 1 },
      placementReviewOrder: 'spot-first',
      components: [[{ item: CHAR, count: 1 }]],
    }),
  ],
});
if (issues.length > 0) {
  throw new Error(JSON.stringify(issues));
}
const FEET: Vec3 = [5, 1, 5];
/** The first stands first, so it has the lower uid. */
const KILNS: Vec3[] = [
  [4, 1, 5],
  [4, 1, 4],
];
const START = 43_200;
const BURN_SECONDS = BURN_MINUTES * 60;
const SHORT_SECONDS = SHORT_MINUTES * 60;

/** Two kilns beside a player who knows the recipes, holds a lighter and has stock at the feet. */
const scene = (
  restore?: SaveSnapshot,
  {
    lighter = true,
    recipes = [BURN, SHORT, SPLIT, HALVE, MEND, MEND_WITH_CHAR, BUILD_WITH_CHAR],
  }: { lighter?: boolean; recipes?: readonly string[] } = {},
) => {
  const start = {
    ...[...registry.starts.values()][0]!,
    recipes,
    skills: {},
    kit: [
      { id: 'logs', item: LOG, count: 7, destination: { kind: 'pile' as const, pos: FEET } },
      { id: 'pith', item: PITH, count: 2, destination: { kind: 'pile' as const, pos: FEET } },
      ...(lighter
        ? [
            {
              id: 'lighter',
              item: STARTER,
              count: 1,
              destination: { kind: 'hand' as const, role: 'dominant' as const },
            },
          ]
        : []),
    ],
  };
  const made = fixture(restore, start as unknown as Parameters<typeof fixture>[1], [], {
    content: registry,
    furniture: KILNS.map((pos) => ({ type: KILN, pos, size: [1, 1, 1] as Vec3, facing: 'n' as const })),
  });
  const { session } = made;
  const { inventory, entities } = session;
  const [first, second] = KILNS.map((pos) => entities.atOrigin(pos)!) as [BlockEntity, BlockEntity];
  const stack = (type: string) =>
    [...inventory.items()].find(({ item, location }) => item.type === type && location.kind === 'pile')!.item;
  const load = (piece: BlockEntity, type: string, count: number) => {
    entities.markSearched(piece);
    return inventory.move(stack(type), { kind: 'furniture', entity: piece, pocket: 0 }, count);
  };
  const fire = (piece: BlockEntity) => fireProcessor(inventory, piece, session.character);
  const chamber = (piece: BlockEntity) =>
    piece.pockets![0]!.map(({ item }) => ({ type: item.type, count: item.count }));
  const uids = (piece: BlockEntity) => piece.pockets![0]!.map(({ item }) => item.uid);
  /** The calendar moves with no tick run, so nothing has noticed yet. */
  const jump = (seconds: number) => session.sim.setDebugCalendarTime(START + seconds);
  const step = (seconds: number) => session.sim.scheduler.advance(seconds / session.sim.clock.ratio);
  const save = () => session.snapshot({ worldId: 'w', characterId: 'c' });
  /** Work by hand wants both hands, so the lighter goes to the feet. */
  const putLighterDown = () => {
    const held = (inventory.hands.right ?? inventory.hands.left)!;
    arrange(inventory.move(held, { kind: 'pile', pos: FEET }).ok ? undefined : 'no', 'put the lighter down');
  };
  return {
    ...made,
    inventory,
    entities,
    first,
    second,
    stack,
    load,
    fire,
    chamber,
    uids,
    jump,
    step,
    save,
    putLighterDown,
  };
};

const fired = () => {
  const made = scene();
  made.load(made.first, LOG, 5);
  arrange(made.fire(made.first), 'fire the first kiln');
  return made;
};

/** What a second owner of one identity is refused with. */
const DUPLICATE_IDENTITY = /uid|id/i;

interface Saved {
  character: {
    inventory: {
      entities: {
        entities: { process?: { doneAtGameMilliseconds?: number | undefined; inputs: { uid: number }[] } }[];
      };
    };
  };
}

describe('firing', () => {
  it.each([
    ['more than a charge', {}, 6, 'notACharge'],
    ['a charge nobody taught', { recipes: [SHORT] }, 5, 'recipeUnknown'],
    ['a charge with no lighter in hand', { lighter: false }, 5, 'needsFirestarter'],
  ] as const)('refuses %s and leaves the chamber as it was', (_, setup, count, refusal) => {
    const { first, load, fire, chamber } = scene(undefined, setup);
    load(first, LOG, count);
    expect(fire(first)).toBe(refusal);
    expect(chamber(first)).toEqual([{ type: LOG, count }]);
    expect(first.process).toBeUndefined();
  });

  it('keeps the piece where it stands and its chamber shut', () => {
    const made = scene();
    const { first, chamber, load, session } = made;
    load(first, LOG, 5);
    expect(made.fire(first)).toBeUndefined();
    expect(load(first, PITH, 2).ok).toBe(false);
    expect(chamber(first)).toEqual([]);
    expect(session.removeFurniture(first)).toBeDefined();
    expect(session.liftFurniture(first.uid)).toBeDefined();
    expect(session.entities.stands(first)).toBe(true);
    expect(made.fire(first)).toBe('firing');
  });

  /** A loaded kiln, with plans made of its charge while the chamber was still open. */
  const planned = () => {
    const made = scene();
    made.load(made.first, LOG, 5);
    const { item: charge, location } = [...made.inventory.items()].find(
      (entry) => entry.location.kind === 'furniture',
    )!;
    const craft: WorkPlan = {
      kind: 'craft',
      recipe: HALVE,
      selectedAlternatives: {},
      liquids: [],
      components: [{ item: charge, count: 2, from: location }],
      tools: [],
      gather: 0,
      work: gameMinutes(1),
    };
    const apart = planDisassembly(charge, made.session.reach(), made.session.character);
    if (!apart) {
      throw new Error('Fixture charge did not plan');
    }
    return { ...made, charge, plans: { 'part of the stack': craft, 'taking it apart': apart } };
  };

  it.each(['part of the stack', 'taking it apart'] as const)(
    'keeps the charge from a plan for %s that its chamber would have allowed',
    (kind) => {
      const open = planned();
      open.putLighterDown();
      expect(open.inventory.beginWork(open.plans[kind])).toBeDefined();
      const lit = planned();
      expect(lit.fire(lit.first)).toBeUndefined();
      lit.putLighterDown();
      expect(lit.inventory.beginWork(lit.plans[kind])).toBeUndefined();
      expect(lit.charge.count).toBe(5);
    },
  );

  /** A kiln damaged but standing, burning its charge. */
  const damagedAndFiring = () => {
    const made = scene();
    made.load(made.first, LOG, 5);
    const { durability } = registry.furniture.get(KILN)!.breach;
    made.session.bashFurniture(made.first, bluntBlowLanding(registry, KILN, durability / 2));
    arrange(made.fire(made.first), 'fire the damaged kiln');
    made.putLighterDown();
    return made;
  };

  it('takes no repair, so it still saves and loads', () => {
    const made = damagedAndFiring();
    const { session, first } = made;
    expect(session.crafting.repairEntity(MEND, first.uid)).toBe(session.entities.firingRefusal(first));
    expect(first.work).toBeUndefined();
    expect(() => scene(made.save())).not.toThrow();
    // Out, the same repair starts.
    abortProcessor(made.inventory, first);
    expect(session.crafting.repairEntity(MEND, first.uid)).toBeUndefined();
    expect(first.work).toBeDefined();
  });

  it('takes no take-apart planned before it was fired', () => {
    const made = scene();
    const { session, inventory, first, load } = made;
    const { plan } = session.crafting.previewTakeApartEntity(first.uid);
    load(first, LOG, 5);
    expect(made.fire(first)).toBeUndefined();
    made.putLighterDown();
    expect(inventory.beginWork(plan!)).toBeUndefined();
    expect(first.work).toBeUndefined();
    abortProcessor(inventory, first);
    expect(inventory.beginWork(plan!)).toBeDefined();
  });

  it('gives nothing back when the firing is given up', () => {
    const { inventory, first, chamber, jump } = fired();
    expect(abortProcessor(inventory, first)).toBeUndefined();
    jump(BURN_SECONDS);
    inventory.settleStanding();
    expect(chamber(first)).toEqual([]);
    expect([...inventory.items()].map(({ item }) => item.type)).not.toContain(CHAR);
    expect(abortProcessor(inventory, first)).toBe('notFiring');
  });
});

describe('the opened chamber', () => {
  it('fires and gives up by command, each button saying what it costs', () => {
    const { session, inventory, first, load } = scene();
    const router = createCommandRouter(
      routerPorts({ registry, session: () => session, inventory: () => inventory, sim: () => session.sim }),
    );
    load(first, LOG, 5);
    const panel = () => processControlPanel(first, inventory, session.character.knownRecipes)!;
    const before = panel();
    expect(before.consequence).toBeTruthy();
    expect(router.applyScreenCommand(before.payload!)).toBeUndefined();
    expect(first.process).toBeDefined();
    const during = panel();
    expect(during.status).toBeTruthy();
    expect(during.consequence).toBeTruthy();
    expect(during.consequence).not.toBe(before.consequence);
    expect(router.applyScreenCommand(during.payload!)).toBeUndefined();
    expect(first.process).toBeUndefined();
  });

  it('lists only the charges of this piece that the character knows', () => {
    const { session, inventory, first } = scene(undefined, { recipes: [SHORT, SPLIT] });
    inventory.entities.markSearched(first);
    expect(processControlPanel(first, inventory, session.character.knownRecipes)!.lines).toHaveLength(1);
  });

  it.each([
    ['nothing', {}, [], false],
    ['a charge', {}, [[LOG, 5]], true],
    ['more than a charge', {}, [[LOG, 6]], false],
    ['a charge nobody taught', { recipes: [SHORT] }, [[LOG, 5]], false],
  ] as const)('offers to fire only what the engine would take: %s', (_, setup, chamber, offered) => {
    const { session, inventory, first, load } = scene(undefined, setup);
    inventory.entities.markSearched(first);
    for (const [type, count] of chamber) {
      load(first, type, count);
    }
    const panel = processControlPanel(first, inventory, session.character.knownRecipes)!;
    expect(panel.payload !== undefined).toBe(offered);
    // Nothing remembers a finished firing, so what merely lies there says nothing of one.
    expect(panel.status).toBeUndefined();
  });

  it('says nothing of a firing for a result somebody put in by hand', () => {
    const { session, inventory, first } = scene();
    inventory.entities.markSearched(first);
    const made = inventory.create(CHAR, 2);
    expect(inventory.add(made, { kind: 'pile', pos: FEET })).toBe(true);
    expect(inventory.move(made, { kind: 'furniture', entity: first, pocket: 0 }).ok).toBe(true);
    const panel = processControlPanel(first, inventory, session.character.knownRecipes)!;
    expect(panel.status).toBeUndefined();
    expect(panel.payload).toBeUndefined();
  });
});

describe('a firing finishes', () => {
  it('at its instant and not before, once', () => {
    const { inventory, first, chamber, jump } = fired();
    jump(BURN_SECONDS - 1);
    inventory.settleStanding();
    expect(chamber(first)).toEqual([]);
    jump(BURN_SECONDS);
    inventory.settleStanding();
    inventory.settleStanding();
    expect(chamber(first)).toEqual([{ type: CHAR, count: 2 }]);
    expect(first.process).toBeUndefined();
  });

  /** The kiln with the higher uid is done first. */
  const staggered = () => {
    const made = scene();
    made.load(made.first, LOG, 5);
    made.load(made.second, PITH, 2);
    arrange(made.fire(made.first), 'fire the first kiln');
    arrange(made.fire(made.second), 'fire the second kiln');
    return made;
  };

  it('in the order the batches were done, however late that is noticed', () => {
    const stepped = staggered();
    stepped.step(BURN_SECONDS + 1);
    const late = staggered();
    late.jump(BURN_SECONDS + 1);
    late.inventory.settleStanding();
    for (const made of [stepped, late]) {
      expect(made.uids(made.second)[0]).toBeLessThan(made.uids(made.first)[0]!);
    }
    expect([late.uids(late.first), late.uids(late.second)]).toEqual([
      stepped.uids(stepped.first),
      stepped.uids(stepped.second),
    ]);
  });

  it('before anything made after it takes an identity', () => {
    const { inventory, first, second, uids, jump } = staggered();
    jump(SHORT_SECONDS + 1);
    // The way a world drop is made: nothing settles on the way to it.
    const drop = inventory.create(LOG);
    expect(inventory.add(drop, { kind: 'pile', pos: FEET })).toBe(true);
    expect(uids(second)[0]).toBeLessThan(drop.uid);
    expect(uids(first)).toEqual([]);
  });

  it('with the lower uid first when two are done together', () => {
    const made = scene();
    made.load(made.first, LOG, 5);
    made.fire(made.first);
    made.jump(SHORT_SECONDS);
    made.load(made.second, PITH, 2);
    made.fire(made.second);
    made.jump(BURN_SECONDS + SHORT_SECONDS);
    made.inventory.settleStanding();
    expect(made.uids(made.first).at(-1)!).toBeLessThan(made.uids(made.second)[0]!);
  });

  it('before a command asks whether its piece may be moved', () => {
    const { first, jump, session } = fired();
    const reserved = session.entities.firingRefusal(first);
    jump(BURN_SECONDS);
    expect(session.liftFurniture(first.uid)).not.toBe(reserved);
    expect(first.process).toBeUndefined();
  });

  type Scene = ReturnType<typeof scene>;
  it.each([
    ['a repair', ({ session, second }: Scene) => session.crafting.repairEntity(MEND_WITH_CHAR, second.uid)],
    ['a placement', ({ session }: Scene) => session.crafting.place(BUILD_WITH_CHAR, { kind: 'cell', pos: [6, 1, 5] })],
  ])('before %s looks for what only its result supplies', (_, command) => {
    const made = scene();
    const { durability } = registry.furniture.get(KILN)!.breach;
    made.session.bashFurniture(made.second, bluntBlowLanding(registry, KILN, durability / 2));
    made.load(made.first, LOG, 5);
    arrange(made.fire(made.first), 'fire the first kiln');
    made.putLighterDown();
    made.jump(BURN_SECONDS);
    expect(command(made)).toBeUndefined();
  });

  it('after a save and a load as it would have without', () => {
    const through = fired();
    through.step(BURN_SECONDS + 1);
    const before = fired();
    before.step(BURN_SECONDS / 2);
    const loaded = scene(before.save());
    expect(loaded.first.process).toEqual(before.first.process);
    loaded.step(BURN_SECONDS / 2 + 1);
    expect(loaded.chamber(loaded.first)).toEqual(through.chamber(through.first));
    expect(loaded.uids(loaded.first)).toEqual(through.uids(through.first));
  });

  it('before a save is written', () => {
    const { first, jump, save } = fired();
    jump(BURN_SECONDS);
    const saved = save();
    expect(saved.character.inventory.entities.entities.filter(({ process }) => process)).toEqual([]);
    expect(first.process).toBeUndefined();
  });
});

describe('a command planned on a copy of the world', () => {
  const nothing = { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] };

  it('leaves a due batch to the live world and is refused once that has finished it', () => {
    const { inventory, first, jump } = fired();
    jump(BURN_SECONDS);
    const supply = createColumnSupply({
      inventory,
      consumed: new Set(),
      seed: 7,
      blockSize,
      kind: 'live',
    });
    const planned = supply.project(nothing);
    planned.inventory.settleStanding();
    expect(first.process).toBeDefined();
    inventory.settleStanding();
    expect(() => planned.publish(planned.revision, () => undefined)).toThrow();
    expect(first.process).toBeUndefined();
  });
});

describe('a piece ruined with no room for its contents', () => {
  /** Every cell a drop could go to, solid or clear again. */
  const fill = (wall: ReturnType<typeof scene>['wall'], solid: boolean) => {
    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        for (let y = 1; y < 4; y++) {
          wall([x, y, z], solid);
        }
      }
    }
  };
  const ruin = ({ session, first }: ReturnType<typeof scene>) => {
    const { durability } = registry.furniture.get(KILN)!.breach;
    return session.bashFurniture(first, bluntBlowLanding(registry, KILN, durability));
  };

  it('stands, keeps its charge and cannot be fired', () => {
    const made = scene();
    const { first, load, fire, chamber, wall, session } = made;
    load(first, LOG, 5);
    fill(wall, true);
    ruin(made);
    expect(session.entities.stands(first)).toBe(true);
    fill(wall, false);
    expect(fire(first)).toBe('ruined');
    expect(chamber(first)).toEqual([{ type: LOG, count: 5 }]);
  });

  it('goes on firing, and once there is room drops the result exactly once', () => {
    const made = fired();
    const { inventory, first, wall, jump, session } = made;
    const charge = () =>
      [...inventory.items()].filter(({ location }) => location.kind === 'process').map(({ item }) => item.uid);
    const owned = charge();
    expect(owned).not.toEqual([]);
    fill(wall, true);
    ruin(made);
    expect(session.entities.stands(first)).toBe(true);
    expect(first.process).toBeDefined();
    expect(charge()).toEqual(owned);
    fill(wall, false);
    jump(BURN_SECONDS);
    ruin(made);
    expect(session.entities.stands(first)).toBe(false);
    inventory.settleStanding();
    const count = (type: string) =>
      [...inventory.items()].filter(({ item }) => item.type === type).reduce((sum, { item }) => sum + item.count, 0);
    expect(count(CHAR)).toBe(2);
    // The two logs that were never loaded.
    expect(count(LOG)).toBe(2);
    expect(charge()).toEqual([]);
  });
});

describe('a destroyed processor', () => {
  it.each([
    ['before its firing is done takes the charge with it', BURN_SECONDS - 1, false],
    ['once it is done drops what the firing made', BURN_SECONDS, true],
  ])('%s', (_, seconds, dropped) => {
    const { inventory, first, jump, session } = fired();
    jump(seconds);
    const { durability } = registry.furniture.get(KILN)!.breach;
    expect(session.bashFurniture(first, bluntBlowLanding(registry, KILN, durability))).toBe('ruined');
    expect(session.entities.stands(first)).toBe(false);
    const items = [...inventory.items()];
    expect(items.some(({ item }) => item.type === CHAR)).toBe(dropped);
    // The two logs that were never loaded, and none of the five that were.
    const logs = items.filter(({ item }) => item.type === LOG).reduce((sum, { item }) => sum + item.count, 0);
    expect(logs).toBe(2);
    expect(items.filter(({ location }) => location.kind === 'process')).toEqual([]);
  });
});

describe('a saved firing is refused', () => {
  const forged = (
    change: (
      process: NonNullable<Saved['character']['inventory']['entities']['entities'][0]['process']>,
      saved: SaveSnapshot,
    ) => void,
  ) => {
    const saved = structuredClone(fired().save()) as SaveSnapshot & Saved;
    change(saved.character.inventory.entities.entities.find(({ process }) => process)!.process!, saved);
    return saved;
  };

  it('whose charge is also somewhere else', () => {
    const saved = forged((process, snapshot) => {
      process.inputs[0]!.uid = snapshot.character.inventory.piles[0]!.items[0]!.item.uid;
    });
    expect(() => Inventory.restoreState(registry, saved.character.inventory)).toThrow(DUPLICATE_IDENTITY);
  });

  it.each([
    ['already done', 0],
    ['longer off than its recipe takes', 1000 * BURN_SECONDS + 1],
  ])('that is %s', (_, ahead) => {
    const saved = forged((process) => {
      process.doneAtGameMilliseconds = 1000 * START + ahead;
    });
    expect(() => scene(saved)).toThrow();
  });
});
