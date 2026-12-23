import { FOOD_EXPOSURE_DENOMINATOR, foodMillisecondsAt, spoilage } from '@skelly/engine/internal/core/food.ts';
import { restoreItem, snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { savedItemTree } from '@skelly/engine/internal/core/itemTree.ts';
import { decodeSave, type SaveContentQuery, type SaveSnapshot } from '@skelly/engine/save';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { agedTo, fixtureFood, foodFixtureRegistry } from './foodFixture.ts';
import { registry as base, capture, createRuntime, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const registry = foodFixtureRegistry(base);
const lookup = (...query: SaveContentQuery): boolean => contentLookup(registry, ...query);

const savedFood = (snapshot: Readonly<SaveSnapshot>) =>
  [...savedItemTree(snapshot.character.inventory, snapshot.world.vehicles)].find(
    ({ item }) => item.type === fixtureFood.id,
  )!.item;

const fixture = () => {
  const runtime = createRuntime(undefined, false, undefined, { registry, start: 123.125 });
  const item = restoreItem(registry, {
    ...snapshotItem(runtime.inventory.create(fixtureFood.id, 3)),
    foodExposure: { gameMilliseconds: 2, remainder: 37, settledAtGameMilliseconds: 0 },
  });
  if (!runtime.inventory.add(item, { kind: 'pile', pos: [0, 0, 0] })) {
    throw new Error('Food save fixture did not fit');
  }
  return { runtime, item };
};

describe('saved food exposure', () => {
  it('settles and isolates the snapshot, then encodes, decodes and restores its exact history', async () => {
    const { runtime, item } = fixture();
    const live = structuredClone(item.foodExposure!);
    runtime.sim.setDebugCalendarTime(runtime.sim.calendar + 5);
    const snapshot = capture(runtime);
    const at = foodMillisecondsAt(runtime.sim.calendar);
    const saved = savedFood(snapshot);
    expect(saved.foodExposure!.settledAtGameMilliseconds).toBe(at);
    expect(saved.foodExposure!.gameMilliseconds).toBe(at + 2);
    expect(saved.foodExposure!.remainder).toBe(37);
    expect(live.settledAtGameMilliseconds).toBeLessThan(at);
    expect(item.foodExposure).toEqual(live);
    const decoded = await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup: lookup });
    const restored = createRuntime(decoded.snapshot, false, runtime.columns, {
      registry,
      start: runtime.sim.clock.start,
    });
    const food = restored.inventory.itemByUid(item.uid)!;
    expect(food.foodExposure).toEqual(saved.foodExposure);
    expect(spoilage(fixtureFood, agedTo(food, restored.sim.calendar + 1))).toBe(
      spoilage(fixtureFood, agedTo(item, runtime.sim.calendar + 1)),
    );
    expect(savedFood(capture(restored)).foodExposure).toEqual(saved.foodExposure);
  });

  it('settles food in a cold piece at its rate, leaving the live food alone', () => {
    const { runtime } = fixture();
    const { inventory, sim } = runtime;
    inventory.foodRate = (root) =>
      root.kind === 'furniture' ? FOOD_EXPOSURE_DENOMINATOR / 4 : FOOD_EXPOSURE_DENOMINATOR;
    const [type, def] = [...registry.furniture.entries()].find(
      ([, f]) => f.container && !f.container.accepts && !f.door,
    )!;
    const entity = inventory.furnish({ type, pos: [0, 40, 0], size: [...def.size], facing: 'n' })!;
    const cold = inventory.create(fixtureFood.id, 2, 1, sim.calendar);
    expect(inventory.add(cold, { kind: 'furniture', entity, pocket: 0 })).toBe(true);
    const live = structuredClone(cold.foodExposure!);
    sim.setDebugCalendarTime(sim.calendar + 8);
    const saved = [...savedItemTree(capture(runtime).character.inventory)].find(
      ({ item }) => item.uid === cold.uid,
    )!.item;
    expect(saved.foodExposure).toEqual(inventory.currentFood(cold));
    expect(saved.foodExposure!.gameMilliseconds).toBe(live.gameMilliseconds + 2000);
    expect(cold.foodExposure).toEqual(live);
  });

  it('refuses a missing age or an age on an empty vessel at decode content validation', async () => {
    const { runtime } = fixture();
    const saved = structuredClone(capture(runtime));
    Reflect.deleteProperty(savedFood(saved), 'foodExposure');
    await expect(
      decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup: lookup }),
    ).rejects.toThrow('food exposure');
    const empty = structuredClone(capture(runtime));
    savedFood(empty).type = 'fixture_empty';
    await expect(
      decodeSave(await encodeFixture(empty), { version: formatVersion, contentLookup: lookup }),
    ).rejects.toThrow('food exposure');
  });

  it.each([
    { label: 'future', field: 'settledAtGameMilliseconds', value: Number.MAX_SAFE_INTEGER },
    { label: 'stale', field: 'settledAtGameMilliseconds', value: 0 },
    { label: 'negative', field: 'gameMilliseconds', value: -1 },
    { label: 'unsafe', field: 'gameMilliseconds', value: Number.MAX_SAFE_INTEGER + 1 },
    { label: 'remainder', field: 'remainder', value: 1_000_000 },
  ] as const)('refuses $label wire age before restoring owners', async ({ field, value }) => {
    const { runtime } = fixture();
    const saved = structuredClone(capture(runtime));
    savedFood(saved).foodExposure![field] = value;
    await expect(encodeFixture(saved)).rejects.toThrow();
  });
});
