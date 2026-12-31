import { actionText } from '@skelly/engine/internal/core/actionText.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { type FurnitureMover, ruinFurniture } from '@skelly/engine/internal/core/furnitureMove.ts';
import { lightFire, putOutFire } from '@skelly/engine/internal/core/heat.ts';
import { quickbarTake } from '@skelly/engine/internal/core/options.ts';
import {
  addItemToBounds,
  addPlacedToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { checkSourceSinkLints } from '@skelly/engine/internal/core/reachability/sourceSinks.ts';
import { Inventory } from '@skelly/engine/inventory';
import type { SaveSnapshot } from '@skelly/engine/save';
import { createCommandRouter, createSession, IDLE } from '@skelly/engine/session';
import type { BlockEntity } from '@skelly/engine/world';
import { CHUNK, Chunk, makeScale, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { routerPorts } from './commandRouterPorts.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';

const WOOD = 'fire_fixture_wood';
const COAL = 'fire_fixture_coal';
const STONE = 'fire_fixture_stone';
const STARTER = 'fire_fixture_starter';
const STOVE = 'fire_fixture_stove';
const CABINET = 'fire_fixture_cabinet';
/** One unit of either fixture fuel, in game milliseconds. */
const UNIT = 30_000;
const FIXTURE_UNIT_GAME_MINUTES = UNIT / 60_000;

const plain = (id: string) => ({ id, name: id, category: 'material', size: [1, 1], weight: 1, stack: 5 });
const fuel = (id: string, kind: 'wood' | 'charcoal', burnTimeGameMinutes = FIXTURE_UNIT_GAME_MINUTES) => ({
  ...plain(id),
  fuel: { kind, burnTimeGameMinutes },
});
const stoveDef = {
  id: STOVE,
  name: 'Fixture stove',
  size: [1, 1, 1],
  color: '#888888',
  breach: { minimumStrength: 1, durability: 1 },
  container: { pockets: [{ grid: [4, 4], handlingSimSeconds: 0.5 }] },
  heatSource: { level: 1, pocket: 0, fuels: ['wood'] },
  ruin: { debris: [] },
};
/** Searchable furniture that is no heat source. */
const cabinetDef = { ...stoveDef, id: CABINET, name: 'Fixture cabinet', heatSource: undefined };
const fixture = (items: readonly object[], limits: object = {}) => {
  const stove = { ...stoveDef, container: { ...stoveDef.container, ...limits } };
  const furniture = [stove, cabinetDef];
  return buildFixtureRegistry([...baseContentSources(), { source: 'fire-fixture', data: { items, furniture } }]);
};
const starterDef = {
  id: STARTER,
  name: 'Fixture starter',
  category: 'tool',
  size: [1, 1],
  weight: 1,
  igniter: { capacity: 2, perIgnition: 1 },
};
const fixtureItems = [fuel(WOOD, 'wood'), fuel(COAL, 'charcoal'), plain(STONE), starterDef];
const { registry, issues } = fixture(fixtureItems);
if (issues.length > 0) {
  throw new Error(JSON.stringify(issues));
}

const inFirebox = (stove: BlockEntity) => ({ kind: 'furniture' as const, entity: stove, pocket: 0 });
const count = (inventory: Inventory, type: string) =>
  [...inventory.entities.all, ...inventory.piles.values()]
    .flatMap((owner) => ('items' in owner ? owner.items : (owner.pockets?.flat() ?? [])))
    .filter(({ item }) => item.type === type)
    .reduce((sum, { item }) => sum + item.count, 0);

/** A stove holding `units` of wood on a clock the test moves, as the session's calendar moves the live one. */
const bench = (units: number) => {
  const inventory = new Inventory(registry);
  const clock = { now: 1000 };
  inventory.foodClock = () => clock.now;
  const stove = inventory.furnish({ type: STOVE, pos: [0, 1, 0], size: [1, 1, 1], facing: 'n' })!;
  const stock = (n: number) => {
    const item = inventory.create(WOOD, n);
    return inventory.add(item, inFirebox(stove)) ? item : undefined;
  };
  const wood = stock(units);
  const state = () => ({ fire: stove.fire && { ...stove.fire }, wood: count(inventory, WOOD) });
  const settleAt = (now: number) => {
    clock.now = now;
    inventory.settleStanding();
  };
  return { inventory, clock, stove, wood, stock, state, settleAt };
};

const planks = () => {
  const world = new World();
  const chunk = new Chunk(0, 0, 0);
  for (let x = 0; x < CHUNK; x += 1) {
    for (let z = 0; z < CHUNK; z += 1) {
      chunk.set(x, 0, z, registry.blockIds.get('planks')!);
    }
  }
  world.addChunk(chunk);
  return world;
};

/** A live session with the player beside a stove. */
const play = (restore?: Readonly<SaveSnapshot>) => {
  const solid = (_x: number, y: number) => y === 0;
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    ...(restore ? { restore } : {}),
    world: planks(),
    isSolid: solid,
    isOpaque: solid,
    scale: makeScale(0.5),
    seed: 17,
    start: 43_200,
    spawn: [0, 1, 0],
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  session.sim.paused = false;
  if (!restore) {
    session.inventory.furnish({ type: STOVE, pos: [1, 1, 0], size: [1, 1, 1], facing: 'n' });
  }
  const stove = () => [...session.entities.records].find((entry) => entry.type === STOVE)!;
  if (!restore) {
    session.entities.markSearched(stove());
  }
  const hold = (type: string, side: 'left' | 'right') => {
    const item = session.inventory.create(type);
    if (!session.inventory.add(item, { kind: 'hand', side })) {
      throw new Error(`Could not hold ${type}`);
    }
    return item;
  };
  const stock = (units: number) => {
    if (!session.inventory.add(session.inventory.create(WOOD, units), inFirebox(stove()))) {
      throw new Error('Could not stock the firebox');
    }
  };
  return {
    session,
    stove,
    hold,
    stock,
    setFire: (lit: boolean) => session.survival.setFire(stove(), lit),
    advance: (seconds: number) => {
      for (let frame = 0; frame < Math.round(seconds * 60); frame += 1) {
        session.frame(1 / 60);
      }
    },
    snapshot: () => session.snapshot({ worldId: 'fire-world', characterId: 'fire-player' }),
  };
};

type Game = ReturnType<typeof play>;
const routerFor = ({ session }: Game) =>
  createCommandRouter(
    routerPorts({ registry, session: () => session, inventory: () => session.inventory, sim: () => session.sim }),
  );

describe('lighting a stove', () => {
  const { survival } = actionText(registry);

  it.each([
    { refused: 'no fuel', units: 0, starter: 'fresh', lit: false, says: survival.noFuel },
    { refused: 'a fire already lit', units: 2, starter: 'fresh', lit: true, says: survival.alreadyLit },
    { refused: 'no firestarter in hand', units: 2, starter: 'none', lit: false, says: survival.stoveNeedsFirestarter },
    { refused: 'a used-up firestarter', units: 2, starter: 'spent', lit: false, says: survival.firestarterSpent },
  ] as const)('refuses $refused without spending an ignition or fuel', ({ units, starter, lit, says }) => {
    const game = play();
    if (units > 0) {
      game.stock(units);
    }
    const item = starter === 'none' ? undefined : game.hold(STARTER, 'right');
    if (lit) {
      expect(game.setFire(true)).toBeUndefined();
    }
    if (starter === 'spent') {
      for (let use = 0; use < starterDef.igniter.capacity; use += 1) {
        expect(game.setFire(true)).toBeUndefined();
        expect(game.setFire(false)).toBeUndefined();
      }
    }
    const before = { charges: item?.charges, fuel: count(game.session.inventory, WOOD), fire: game.stove().fire?.lit };
    expect(game.setFire(true)).toBe(says);
    expect({ charges: item?.charges, fuel: count(game.session.inventory, WOOD), fire: game.stove().fire?.lit }).toEqual(
      before,
    );
  });

  it('spends one ignition and takes one unit, and relighting spends another but keeps the started unit', () => {
    const game = play();
    game.stock(2);
    const starter = game.hold(STARTER, 'right');
    expect(game.setFire(true)).toBeUndefined();
    expect(count(game.session.inventory, WOOD)).toBe(1);
    expect(game.setFire(false)).toBeUndefined();
    expect(game.setFire(true)).toBeUndefined();
    expect(count(game.session.inventory, WOOD)).toBe(1);
    expect(starter.charges).toBe(0);
  });

  it('takes no fuel of a kind the stove does not burn', () => {
    const game = play();
    const { inventory } = game.session;
    for (const type of [COAL, STONE]) {
      const item = inventory.create(type);
      expect(inventory.add(item, { kind: 'hand', side: 'left' })).toBe(true);
      const moved = inventory.move(item, inFirebox(game.stove()));
      expect(moved.ok ? undefined : moved.reason).toBe(coreMessage(registry, 'unsuitableFuel'));
      expect(inventory.consume(item)).toBe(true);
    }
  });

  it.each([true, false])('refuses a command to set lit=%s on furniture that is no heat source', (lit) => {
    const game = play();
    game.hold(STARTER, 'right');
    const cabinet = game.session.inventory.furnish({ type: CABINET, pos: [-1, 1, 0], size: [1, 1, 1], facing: 'n' })!;
    const command = { kind: 'furniture.fire' as const, entityUid: cabinet.uid, lit };
    expect(routerFor(game).applyScreenCommand(command)).toBe(coreMessage(registry, 'gone'));
    expect(cabinet.fire).toBeUndefined();
  });

  it.each([
    {
      through: 'the wield command',
      take: (game: Game, itemUid: number) =>
        routerFor(game).applyScreenCommand({ kind: 'inventory.wield-or-pocket', itemUid, feet: [0, 1, 0] }),
    },
    {
      through: 'a quickbar take',
      take: (game: Game, itemUid: number) =>
        quickbarTake(game.session.inventory, game.session.queue, game.session.inventory.itemByUid(itemUid)!),
    },
  ])('refuses, through $through, a unit that burnt before the heat tick reached it', ({ take }) => {
    const game = play();
    game.stock(2);
    // Both hands full, so a take has to plan a displacement around the item it was asked for.
    game.hold(STARTER, 'right');
    game.hold(STONE, 'left');
    expect(game.setFire(true)).toBeUndefined();
    const { uid } = game.stove().pockets![0]![0]!.item;
    // Past the first unit's burn, short of the next whole second the fires are stepped on.
    game.advance(UNIT / 8000 + 0.05);
    expect(count(game.session.inventory, WOOD)).toBe(1);
    expect(take(game, uid)).toBe(coreMessage(registry, 'gone'));
    expect(count(game.session.inventory, WOOD)).toBe(0);
    expect(game.session.queue.busy).toBe(false);
  });

  it('refuses a stove out of reach', () => {
    const game = play();
    game.stock(1);
    game.hold(STARTER, 'right');
    const far = game.session.inventory.furnish({ type: STOVE, pos: [12, 1, 12], size: [1, 1, 1], facing: 'n' })!;
    expect(game.session.survival.setFire(far, true)).toBe(coreMessage(registry, 'tooFar'));
  });
});

describe('a standing fire', () => {
  it('takes whole units without a gap and goes out exactly as the last is used up', () => {
    const fire = bench(3);
    const { inventory, stove, clock } = fire;
    const lit = clock.now;
    expect(lightOn(fire)).toBe(true);
    fire.settleAt(lit + UNIT);
    expect(fire.state()).toEqual({
      fire: { lit: true, remainingGameMilliseconds: UNIT, atGameMilliseconds: lit + UNIT },
      wood: 1,
    });
    fire.settleAt(lit + 3 * UNIT - 1);
    expect(stove.fire!.remainingGameMilliseconds).toBe(1);
    fire.settleAt(lit + 3 * UNIT);
    expect(stove.fire).toBeUndefined();
    expect(count(inventory, WOOD)).toBe(0);
  });

  it('burns nothing while out, and burns the remainder before the next unit when relit', () => {
    const fire = bench(2);
    const start = fire.clock.now;
    lightOn(fire);
    fire.settleAt(start + 0.75 * UNIT);
    putOutFire(fire.inventory, fire.stove);
    const out = fire.state();
    fire.settleAt(start + 100 * UNIT);
    expect(fire.state()).toEqual(out);
    lightOn(fire);
    fire.settleAt(fire.clock.now + 0.5 * UNIT);
    expect(fire.state()).toMatchObject({ fire: { remainingGameMilliseconds: 0.75 * UNIT }, wood: 0 });
  });

  it.each([
    { at: 'just before', offset: -1, out: true },
    { at: 'at', offset: 0, out: false },
  ])('a unit can be taken out of the firebox $at its turn only while it is still queued', (row) => {
    const fire = bench(2);
    const start = fire.clock.now;
    lightOn(fire);
    fire.inventory.entities.markSearched(fire.stove);
    fire.clock.now = start + UNIT + row.offset;
    expect(fire.inventory.move(fire.wood!, { kind: 'hand', side: 'left' }).ok).toBe(row.out);
    expect(fire.inventory.hands.left?.count ?? 0).toBe(row.out ? 1 : 0);
    fire.settleAt(start + UNIT);
    expect(fire.stove.fire === undefined).toBe(row.out);
  });

  it.each([
    { at: 'just before', offset: -1, joins: true },
    { at: 'at', offset: 0, joins: false },
  ])('fuel put in $at the last unit burns out joins the fire only before that instant', (row) => {
    const fire = bench(1);
    const start = fire.clock.now;
    lightOn(fire);
    fire.clock.now = start + UNIT + row.offset;
    expect(fire.stock(1)).toBeDefined();
    fire.settleAt(start + 1.5 * UNIT);
    expect(fire.stove.fire !== undefined).toBe(row.joins);
    expect(count(fire.inventory, WOOD)).toBe(row.joins ? 0 : 1);
  });

  it('ends the same after one long step, many small ones, or a reload in the middle', () => {
    const end = 1000 + 2.5 * UNIT;
    const run = (steps: number, reload: boolean) => {
      const fire = bench(4);
      lightOn(fire);
      let { inventory } = fire;
      let now = 1000;
      for (let step = 1; step <= steps; step += 1) {
        now = 1000 + Math.round(((end - 1000) * step) / steps);
        if (reload && step === Math.ceil(steps / 2)) {
          inventory = Inventory.restoreState(registry, structuredClone(inventory.snapshotState()));
        }
        inventory.foodClock = () => now;
        inventory.settleStanding();
      }
      const stove = [...inventory.entities.heatSources()][0]!;
      return { fire: stove.fire, wood: count(inventory, WOOD) };
    };
    const whole = run(1, false);
    expect(whole).toMatchObject({ fire: { lit: true, remainingGameMilliseconds: 0.5 * UNIT }, wood: 1 });
    expect(run(97, false)).toEqual(whole);
    expect(run(8, true)).toEqual(whole);
  });

  it('keeps burning when carried, and keeps every unit that has not started', () => {
    const game = play();
    game.stock(4);
    const starter = game.hold(STARTER, 'right');
    expect(game.setFire(true)).toBeUndefined();
    // Carrying takes both hands.
    expect(game.session.inventory.consume(starter)).toBe(true);
    expect(game.session.liftFurniture(game.stove().uid)).toBeUndefined();
    game.advance(UNIT / 8000 + 1);
    expect(game.session.placeFurniture([1, 1, 0])).toBeUndefined();
    expect(game.stove().fire?.lit).toBe(true);
    expect(count(game.session.inventory, WOOD)).toBe(2);
  });

  it('drops only the unburned units when the stove is destroyed', () => {
    const fire = bench(4);
    const start = fire.clock.now;
    lightOn(fire);
    fire.clock.now = start + 1.5 * UNIT;
    fire.inventory.entities.bash(fire.stove, { strength: 1, kind: 'blunt' });
    const mover: FurnitureMover = {
      inventory: fire.inventory,
      terrainSolid: (_x, y) => y < 1,
      blockSize: 0.5,
      player: { pos: [30, 1, 30], vel: [0, 0, 0], halfWidth: 0.4, height: 3.6, onGround: true },
      others: [],
      stamina: 100,
    };
    expect(ruinFurniture(mover, fire.stove)).toEqual([fire.stove]);
    expect(count(fire.inventory, WOOD)).toBe(2);
    expect([...fire.inventory.entities.heatSources()]).toEqual([]);
  });

  it('continues through a session save and is put out by the live game clock', () => {
    const game = play();
    game.stock(2);
    game.hold(STARTER, 'right');
    expect(game.setFire(true)).toBeUndefined();
    game.advance(1);
    const restored = play(game.snapshot());
    expect(restored.stove().fire).toEqual(game.stove().fire);
    restored.advance((2 * UNIT) / 8000 + 1);
    expect(restored.stove().fire).toBeUndefined();
    expect(count(restored.session.inventory, WOOD)).toBe(0);
  });

  it.each([
    { fire: 'no remainder', state: { remainingGameMilliseconds: 0 } },
    { fire: 'more left than any fuel burns', state: { remainingGameMilliseconds: 10 ** 12 } },
    { fire: 'a fraction of a millisecond', state: { remainingGameMilliseconds: 0.5 } },
    { fire: 'a time before the calendar', state: { atGameMilliseconds: -1 } },
  ])('refuses a saved fire with $fire', ({ state }) => {
    const fire = bench(1);
    lightOn(fire);
    const saved = structuredClone(fire.inventory.snapshotState());
    const stored = saved.entities.entities.find((entry) => entry.fire)!;
    Object.assign(stored.fire!, state);
    expect(() => Inventory.restoreState(registry, saved)).toThrow();
  });
});

describe('solid fuel content', () => {
  it.each([
    { refused: 'rounds to no time at all', burnTimeGameMinutes: 1e-9 },
    { refused: 'exceeds safe milliseconds', burnTimeGameMinutes: 1e18 },
  ])('refuses a burn time that $refused', ({ burnTimeGameMinutes }) => {
    const bad = fixture([fuel(WOOD, 'wood', burnTimeGameMinutes)]);
    expect(bad.issues.map(({ path }) => path)).toContainEqual(expect.stringContaining('burnTimeGameMinutes'));
  });

  it.each([
    { cannot: 'accepts only other items', limits: { accepts: [STONE] } },
    { cannot: 'holds less than one unit weighs', limits: { maxMassGrams: 0.5 } },
  ])('neither passes nor credits a stove whose firebox $cannot', ({ limits }) => {
    const { issues: refusals } = fixture(fixtureItems, limits);
    expect(refusals.map(({ path }) => path)).toContainEqual(expect.stringContaining('heatSource.fuels'));
    // A refused stove is left out of its registry, so the closure is asked about the same limits put on the good one.
    const stove = registry.furniture.get(STOVE)!;
    const limited = { ...stove, container: { ...stove.container!, ...limits } };
    const unfit = { ...registry, furniture: new Map(registry.furniture).set(STOVE, limited) };
    expect(burningUses(unfit, { fuelType: WOOD, igniter: true, stove: true })).toBe(false);
  });

  it.each([
    { fuelType: WOOD, igniter: true, stove: true, used: true },
    { fuelType: COAL, igniter: true, stove: true, used: false },
    { fuelType: WOOD, igniter: false, stove: true, used: false },
    { fuelType: WOOD, igniter: true, stove: false, used: false },
  ])('counts $fuelType used by burning only with a stove that takes it and an igniter ($igniter, $stove)', (row) => {
    expect(burningUses(registry, row)).toBe(row.used);
  });
});

/** Whether the validator finds a use for the fuel in a world holding it and what `has` names. */
function burningUses(base: typeof registry, has: { fuelType: string; igniter: boolean; stove: boolean }): boolean {
  const reg = { ...base, recipes: new Map() };
  const bounds = createWorldBounds();
  if (has.stove) {
    addPlacedToBounds(bounds, { furniture: STOVE, count: 1, removable: false, nonEssential: true, origin: 't' });
  }
  for (const type of [has.fuelType, ...(has.igniter ? [STARTER] : [])]) {
    addItemToBounds(bounds, { type, count: 1, minCondition: 1, maxCondition: 1, origin: 't' });
  }
  const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds, startingKnownRecipes: new Set() }));
  return !checkSourceSinkLints(reg, { bounds, closure }).some(
    ({ code, path }) => code === 'orphan-source' && path === `items:${has.fuelType}`,
  );
}

/** Lights the bench's stove, as an admitted command does once it has spent the ignition. */
function lightOn(fire: ReturnType<typeof bench>): boolean {
  return lightFire(fire.inventory, fire.stove);
}
