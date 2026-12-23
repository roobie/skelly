import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { openingTargetForHand } from '@skelly/engine/internal/game/canOpening.ts';
import { Unpacking } from '@skelly/engine/internal/game/unpacking.ts';
import { HandlingQueue, type HandSide, Inventory } from '@skelly/engine/inventory';
import { bindReach, Survival, selectPrimaryAction } from '@skelly/engine/sim';
import { GuidedSteps as Tutorial } from '@skelly/presentation/internal/presentation/guidedSteps.ts';
import { describe, expect, it, vi } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { guidanceFixture } from './fixtures/guidance.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { Simulation } from './simulationFixture.ts';

const fixture = (side: HandSide = 'right', quality = 2) => {
  const base = baseRegistry();
  const common = {
    workInProgress: false,
    category: 'food' as const,
    weight: 1,
    size: [1, 2] as [number, number],
  };
  const registry = {
    ...base,
    items: new Map(base.items)
      .set('test_sealed', {
        ...common,
        id: 'test_sealed',
        name: 'Sealed fixture',
        unpack: { item: 'test_opened', count: 1, simSeconds: simSeconds(8), qualities: { opening: 1 }, inPlace: true },
      })
      .set('test_opened', {
        ...common,
        id: 'test_opened',
        name: 'Opened fixture',
        serving: { food: 'test_food', empty: 'test_empty' },
      })
      .set('test_empty', { ...common, id: 'test_empty', name: 'Empty fixture' })
      .set('test_food', {
        ...common,
        id: 'test_food',
        name: 'Fixture food',
        food: { calories: 1, water: 1, consumeSimSeconds: simSeconds(1) },
      })
      .set('test_tool', { ...base.items.get('machete')!, id: 'test_tool', tool: { qualities: { opening: quality } } }),
  };
  const inventory = new Inventory(registry);
  const can = inventory.create('test_sealed');
  const tool = inventory.create('test_tool');
  const other: HandSide = side === 'right' ? 'left' : 'right';
  if (!(inventory.add(can, { kind: 'hand', side }) && inventory.add(tool, { kind: 'hand', side: other }))) {
    throw new Error('Can-opening fixture does not fit');
  }
  const queue = new HandlingQueue(inventory);
  const opened = vi.fn();
  const unpacking = new Unpacking(inventory, queue, () => [0, 0, 0], { opened });
  const sim = new Simulation({ seed: 1 });
  const survival = new Survival(sim, inventory, queue, {
    reach: bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [0, 0, 0],
      blockSize: 1,
      clock: BASE_CLOCK,
    }),
    feet: () => ({ kind: 'pile', pos: [0, 0, 0] }),
    notice: vi.fn(),
    pour: () => undefined,
    readingLight: () => undefined,
    read: vi.fn(),
  });
  return { registry, inventory, can, tool, other, queue, opened, unpacking, survival };
};

describe('held can opening', () => {
  it('rejects a serving with missing food or an incompatible empty vessel', () => {
    const { registry } = fixture();
    const items = ['test_opened', 'test_food', 'test_empty'].map((id) => registry.items.get(id)!);
    expect(buildFixtureRegistry([{ source: 'vessels', data: { items } }]).issues).toEqual([]);
    const invalid = items.map((item) =>
      item.id === 'test_opened'
        ? { ...item, serving: { food: 'missing_food', empty: 'test_empty' } }
        : { ...item, size: [1, 1] },
    );
    const { issues } = buildFixtureRegistry([{ source: 'vessels', data: { items: invalid } }]);
    expect(issues.some((issue) => issue.path.endsWith('.serving.food'))).toBe(true);
    expect(issues.some((issue) => issue.path.endsWith('.serving.empty'))).toBe(true);
  });
  it.each(['right', 'left'] as const)('opens through either member of the pair with the can in %s', (side) => {
    const f = fixture(side);
    expect(selectPrimaryAction(f.inventory, side).kind).toBe('unpack');
    expect(openingTargetForHand(f.inventory, f.other)).toBe(f.can);
    expect(f.unpacking.activate(f.can)).toBeUndefined();
    expect(f.opened).not.toHaveBeenCalled();
    expect(f.queue.tick(f.queue.remaining).failed).toEqual([]);
    expect(f.inventory.hands[side]).toBe(f.can);
    expect(f.can.type).toBe('test_opened');
    expect(f.registry.items.get(f.can.type)?.serving?.food).toBe('test_food');
    expect(f.opened).toHaveBeenCalledExactlyOnceWith('test_sealed');
  });

  it('a sealed can with no tool quality opens bare-handed and cannot be consumed before', () => {
    const f = fixture();
    const sealed = f.registry.items.get('test_sealed')!;
    f.registry.items.set('test_sealed', { ...sealed, unpack: { ...sealed.unpack!, qualities: undefined } });
    expect(f.inventory.move(f.tool, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    expect(f.survival.use(f.can)).toBeDefined();
    expect(f.queue.busy).toBe(false);
    expect(selectPrimaryAction(f.inventory, 'right').kind).toBe('unpack');
    expect(f.unpacking.activate(f.can)).toBeUndefined();
    expect(f.queue.tick(f.queue.remaining).failed).toEqual([]);
    expect(f.can.type).toBe('test_opened');
    expect(f.survival.use(f.can)).toBeUndefined();
  });

  it('a lower opening quality takes longer and a changed tool cannot complete the admitted work', () => {
    const fast = fixture('right', 4);
    const slow = fixture('right', 1);
    expect(fast.unpacking.activate(fast.can)).toBeUndefined();
    expect(slow.unpacking.activate(slow.can)).toBeUndefined();
    expect(slow.queue.remaining).toBeGreaterThan(fast.queue.remaining);
    expect(slow.inventory.move(slow.tool, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    expect(slow.queue.tick(slow.queue.remaining).failed).toHaveLength(1);
    expect(slow.can.type).toBe('test_sealed');
    expect(slow.opened).not.toHaveBeenCalled();
  });

  it.each(['hand', 'pocket'] as const)(
    'eating leaves the empty vessel in its %s and both states round-trip',
    (place) => {
      const f = fixture();
      expect(f.unpacking.activate(f.can)).toBeUndefined();
      expect(f.queue.tick(f.queue.remaining).failed).toEqual([]);
      const restored = Inventory.restoreState(f.registry, f.inventory.snapshotState());
      expect(restored.itemByUid(f.can.uid)?.type).toBe('test_opened');
      if (place === 'pocket') {
        const bag = f.inventory.create('hiking_backpack');
        expect(f.inventory.add(bag, { kind: 'worn' })).toBe(true);
        expect(f.inventory.move(f.can, { kind: 'pocket', owner: bag, pocket: 0 }).ok).toBe(true);
      }
      const before = f.inventory.locate(f.can);
      expect(place === 'pocket' ? f.survival.useFromQuickbar(f.can) : f.survival.use(f.can)).toBeUndefined();
      expect(f.queue.tick(f.queue.remaining).failed).toEqual([]);
      expect(f.can.type).toBe('test_empty');
      expect(f.inventory.locate(f.can)).toEqual(before);
      const empty = Inventory.restoreState(f.registry, f.inventory.snapshotState());
      expect(empty.itemByUid(f.can.uid)?.type).toBe('test_empty');
    },
  );

  it('queued duplicate eating refuses without consuming the empty vessel', () => {
    const f = fixture();
    expect(f.unpacking.activate(f.can)).toBeUndefined();
    expect(f.queue.tick(f.queue.remaining).failed).toEqual([]);
    expect(f.survival.use(f.can)).toBeUndefined();
    expect(f.survival.use(f.can)).toBeUndefined();
    expect(f.queue.tick(f.queue.remaining).failed).toHaveLength(1);
    expect(f.inventory.itemByUid(f.can.uid)).toBe(f.can);
    expect(f.can.type).toBe('test_empty');
  });

  it('a chosen opening runs once instead of the swing, and refuses rather than swinging once its target is gone', () => {
    const f = fixture('left');
    const selected = () => selectPrimaryAction(f.inventory, f.other, f.survival.selectedItemAction(f.tool)?.id).kind;
    const opening = f.survival.availableItemActions(f.tool).find((action) => action.opening);
    expect(opening).toBeDefined();
    expect(selected()).toBe('melee');
    let chosenUse: string | undefined;
    const choose = () =>
      f.survival.withItemAction(f.tool, opening!.id, () => {
        chosenUse = selected();
      });
    expect(choose()).toBeUndefined();
    expect(chosenUse).toBe('open-can');
    expect(selected()).toBe('melee');
    expect(f.inventory.move(f.can, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    expect(openingTargetForHand(f.inventory, f.other)).toBeUndefined();
    chosenUse = undefined;
    expect(choose()).toBeDefined();
    expect(chosenUse).toBeUndefined();
  });

  it('a tutorial opening is earned by completion, not activation or cancellation', () => {
    const f = fixture();
    const guide = guidanceFixture('fixture_light');
    const tutorial = new Tutorial([0, 0, 0], 0, { x0: 20, x1: 21, z0: 20, z1: 21 }, guide);
    f.opened.mockImplementation(() => tutorial.opened('canned_beans'));
    expect(f.unpacking.activate(f.can)).toBeUndefined();
    f.queue.cancel();
    tutorial.observe({
      position: [8, 0, 0],
      yaw: 1,
      crouching: false,
      doorOpen: true,
      searched: true,
      looted: true,
      wielded: true,
      lightOn: false,
      litType: undefined,
      paused: false,
    });
    expect(tutorial.stage).toBe('open');
    expect(f.unpacking.activate(f.can)).toBeUndefined();
    expect(f.queue.tick(f.queue.remaining).failed).toEqual([]);
    expect(tutorial.stage).toBe('eat');
  });
});
