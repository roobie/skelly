import { realSeconds, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { advanceLiveFrame } from '@skelly/engine/internal/game/frameDriver.ts';
import { countText } from '@skelly/engine/text';
import { powerControlPanel } from '@skelly/presentation/internal/ui/powerControlPanel.ts';
import { describe, expect, it } from 'vitest';
import {
  COLD_FRACTION,
  coldAge,
  coldSession,
  DRY_AT_MS,
  keepingFood,
  OTHER_GRID_CELL,
  PLACEMENT_RECIPE,
  runPastDry,
} from './coldStorageFixture.ts';
import { fixtureFood } from './foodFixture.ts';

const CORNER = { x: 0, y: 0, rotated: false };

describe('food in a powered cold store', () => {
  it.each(['at normal speed', 'in compressed time'])('ages cold until its generator runs dry, %s', (pace) => {
    const f = coldSession({ fuelMs: DRY_AT_MS });
    const food = f.stock();
    const stocked = f.now();
    const until = f.simAt(DRY_AT_MS * 3);
    if (pace === 'in compressed time') {
      const { sim, frame } = f.session;
      expect(sim.compress().ok).toBe(true);
      // Food is looked at between frames, which brings power ahead of its next tick.
      while (sim.time < until) {
        advanceLiveFrame(sim, realSeconds(1 / 30), until, frame);
        f.age(food);
      }
      expect(sim.compression.c).toBeGreaterThan(1);
    }
    f.run(until);
    const passed = f.now() - stocked;
    expect(passed).toBeGreaterThan(DRY_AT_MS * 2);
    expect(f.age(food)).toBe(coldAge(DRY_AT_MS) + passed - DRY_AT_MS);
  });

  it('is cold on one grid, warm while carried, and cold again from where it is set down on another', () => {
    const f = coldSession();
    const food = f.stock();
    const stocked = f.now();
    f.run(10.5);
    const lifted = f.now();
    expect(f.session.liftFurniture(f.fridge().uid)).toBeUndefined();
    f.run(20.5);
    const placed = f.now();
    expect(f.session.placeFurniture(OTHER_GRID_CELL)).toBeUndefined();
    f.run(30.5);
    const carried = placed - lifted;
    expect(f.age(food)).toBe(coldAge(f.now() - stocked - carried) + carried);
  });

  it('goes without power before a defence does, when its generator cannot carry both', () => {
    const { powerDevices } = coldSession().session.inventory.registry;
    const watts = (id: string) => {
      const device = powerDevices.get(id)!;
      return device.kind === 'consumer' ? device.demandWatts : 0;
    };
    const f = coldSession({ load: 'floodlight', watts: watts('floodlight') + watts('house_fridge') - 1 });
    const food = f.stock();
    const stocked = f.now();
    f.run(10.5);
    const defence = [...f.session.entities.records].find(({ type }) => type === 'fixture_load')!;
    expect(f.session.power!.control(defence)?.supply).toBe('powered');
    expect(f.age(food)).toBe(f.now() - stocked);
  });

  it('tells its food rate on its status, from content', () => {
    const f = coldSession();
    const panel = powerControlPanel(f.fridge(), f.session.power, f.session.inventory)!;
    expect(panel.detail).toContain(countText(COLD_FRACTION * 100));
  });
});

const dryBetweenTicks = () => {
  const f = coldSession({ fuelMs: DRY_AT_MS, placement: true });
  const food = f.stock();
  // A second stack of the same age in the same store, for a drag to join to the first.
  const second = f.session.inventory.create(keepingFood.id, 1, 1, f.session.sim.calendar);
  const apart = { x: 1, y: 0, rotated: false };
  if (!f.session.inventory.add(second, { kind: 'furniture', entity: f.fridge(), pocket: 0, at: apart })) {
    throw new Error('Second fixture food did not fit');
  }
  // The placement recipe and what it consumes.
  f.session.character.learnRecipes([PLACEMENT_RECIPE]);
  const component = f.session.inventory.create(fixtureFood.id, 1, 1, f.session.sim.calendar);
  if (!f.session.inventory.add(component, { kind: 'pile', pos: [0, 1, 1] })) {
    throw new Error('Fixture component did not fit');
  }
  runPastDry(f);
  return { ...f, food, second };
};

describe('looking at food when its store is about to lose power', () => {
  const world = (f: ReturnType<typeof dryBetweenTicks>) => ({
    // The network's time, fuel and service.
    power: f.session.power!.network.snapshot(),
    // Items and the work they and their pieces hold.
    inventory: f.session.inventory.snapshotState(),
  });

  it.each([
    [
      'a placement preview',
      (f: ReturnType<typeof dryBetweenTicks>) =>
        f.session.crafting.previewPlacement(PLACEMENT_RECIPE, { kind: 'cell', pos: [1, 1, 1] }),
      () => ({ refusal: undefined }),
    ],
    [
      'a drag over a stack',
      (f: ReturnType<typeof dryBetweenTicks>) =>
        f.session.inventory.plan(f.second, { kind: 'furniture', entity: f.fridge(), pocket: 0, at: CORNER }),
      (f: ReturnType<typeof dryBetweenTicks>) => ({ ok: true, merge: f.food }),
    ],
  ])('answers and advances nothing: %s', (_name, look, answer) => {
    const f = dryBetweenTicks();
    expect(f.session.power!.network.time).toBeLessThan(f.simAt(DRY_AT_MS));
    expect(f.session.sim.time).toBeGreaterThan(f.simAt(DRY_AT_MS));
    const before = world(f);
    expect(look(f)).toMatchObject(answer(f));
    expect(world(f)).toEqual(before);
  });
});

describe('the age a question shows', () => {
  /** Between two power ticks, so the rate alone decides what the time since the last one counts for. */
  const between = () => {
    const f = coldSession();
    const food = f.stock();
    f.run(10.3, 0.3);
    return { ...f, food };
  };
  const shown = (f: Pick<ReturnType<typeof between>, 'session' | 'food'>) => {
    const item = f.session.inventory.itemByUid(f.food.uid)!;
    return { age: f.session.inventory.shownFood(item), description: f.session.survival.describe(item) };
  };

  it('is the same just before saving and just after loading', async () => {
    const played = between();
    const restored = coldSession({ restore: await played.saved() });
    expect(shown({ ...restored, food: played.food })).toEqual(shown(played));
  });

  it.each(['played on', 'loaded'])('runs warm from the instant its store is switched off, %s', async (how) => {
    const played = between();
    const f = how === 'loaded' ? coldSession({ restore: await played.saved() }) : played;
    expect(f.session.powerControl(f.fridge().uid, false)).toBeUndefined();
    const stood = f.session.power!.network.time;
    const item = f.session.inventory.itemByUid(played.food.uid)!;
    const at = f.now();
    const before = f.session.inventory.shownFood(item)!.gameMilliseconds;
    f.session.frame(0.05, simSeconds(f.session.sim.time + 0.05));
    expect(f.session.power!.network.time).toBe(stood);
    expect(f.now()).toBeGreaterThan(at);
    expect(f.session.inventory.shownFood(item)!.gameMilliseconds - before).toBe(f.now() - at);
  });
});
