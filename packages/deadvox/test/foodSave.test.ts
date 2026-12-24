import type { FurnitureDef } from '@skelly/engine/content';
import { foodMillisecondsAt, spoilage } from '@skelly/engine/internal/core/food.ts';
import { restoreItem, snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { savedItemTree } from '@skelly/engine/internal/core/itemTree.ts';
import { rubbleBlockIds } from '@skelly/engine/internal/core/rubble.ts';
import { decodeSave, type SaveContentQuery, type SaveSnapshot } from '@skelly/engine/save';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { coldSession, keepingFood } from './coldStorageFixture.ts';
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

describe('saving food in a powered cold store', () => {
  const DryAtMs = 90_000;

  it.each([
    ['while it stays powered', 36_000_000],
    ['as its generator is about to run dry', DryAtMs],
  ])('ages the same whether or not the game is saved and continued %s', async (_, fuelMs) => {
    const unsaved = coldSession({ fuelMs });
    const played = coldSession({ fuelMs });
    const foods = [unsaved.stock(), played.stock()];
    // Between two power ticks, just short of the dry instant.
    const saveAt = played.simAt(DryAtMs) - 0.1;
    unsaved.run(saveAt, 0.3);
    played.run(saveAt, 0.3);
    const restored = coldSession({ fuelMs, restore: await played.saved() });
    const later = played.simAt(DryAtMs * 2);
    for (const each of [unsaved, played, restored]) {
      each.run(later);
    }
    const exposure = (f: typeof played) =>
      f.session.inventory.currentFood(f.session.inventory.itemByUid(foods[1]!.uid)!);
    expect(foods[0]!.uid).toBe(foods[1]!.uid);
    expect(exposure(played)).toEqual(exposure(unsaved));
    expect(exposure(restored)).toEqual(exposure(unsaved));
  });

  it.each(['on a shelf', 'in a bag on a shelf', 'in a cold store'] as const)(
    'lets only a cold store hold food settled before the save: %s',
    async (where) => {
      const f = coldSession();
      const { inventory, sim } = f.session;
      const { registry: content } = inventory;
      const room = (piece: FurnitureDef) => {
        const [width, height] = piece.container!.pockets[0]!.grid!;
        return width * height;
      };
      // The roomiest plain store, so a whole bag fits.
      const [type, def] = [...content.furniture.entries()]
        .filter(
          ([, piece]) =>
            piece.container &&
            !piece.container.accepts &&
            !piece.door &&
            !piece.power &&
            piece.coldFoodRate === undefined,
        )
        .sort(([, a], [, b]) => room(b) - room(a))[0]!;
      const shelf = inventory.furnish({ type, pos: [2, 1, 2], size: [...def.size], facing: 'n' })!;
      const onShelf = { kind: 'furniture', entity: shelf, pocket: 0 } as const;
      const food = inventory.create(keepingFood.id, 1, 1, sim.calendar);
      if (where === 'in a cold store') {
        expect(inventory.add(food, { kind: 'furniture', entity: f.fridge(), pocket: 0 })).toBe(true);
      } else if (where === 'on a shelf') {
        expect(inventory.add(food, onShelf)).toBe(true);
      } else {
        // A rigid one: a loaded soft bag can't be packed into anything.
        const rigid = [...content.items.values()].find((item) => item.container?.rigid && !item.container.accepts)!;
        const bag = inventory.create(rigid.id);
        expect(inventory.add(bag, onShelf)).toBe(true);
        expect(bag.pockets!.some((_, pocket) => inventory.add(food, { kind: 'pocket', owner: bag, pocket }))).toBe(
          true,
        );
      }
      f.run(10);
      const saved = structuredClone(await f.saved());
      const stale = [...savedItemTree(saved.character.inventory, saved.world.vehicles)].find(
        ({ item }) => item.uid === food.uid,
      )!.item;
      stale.foodExposure!.settledAtGameMilliseconds = 0;
      const load = async () =>
        await decodeSave(await encodeFixture(saved), {
          version: formatVersion,
          contentLookup: (...query) => contentLookup(content, ...query),
        });
      if (where === 'in a cold store') {
        await expect(load()).resolves.toBeDefined();
      } else {
        await expect(load()).rejects.toThrow('Food exposure');
      }
    },
  );

  it('keeps food buried under rubble as old as food that was never buried', async () => {
    const f = coldSession();
    const { inventory, sim } = f.session;
    const pile = (x: number) => {
      const item = inventory.create(keepingFood.id, 1, 1, sim.calendar);
      expect(inventory.add(item, { kind: 'pile', pos: [x, 1, 1] })).toBe(true);
      return item;
    };
    const buried = pile(0);
    const loose = pile(1);
    const { registry: content } = inventory;
    f.world.setBlock(0, 1, 1, content.blockIds.get([...rubbleBlockIds(content)][0]!)!);
    f.world.rubble.pin(content, [0, 1, 1]);
    f.world.rubble.bury([0, 1, 1], inventory.buryPile([0, 1, 1]));
    f.run(10);
    const restored = coldSession({ restore: await f.saved() });
    restored.run(20);
    const found = restored.world.rubble.contents([0, 1, 1])[0]!.item;
    expect(found.uid).toBe(buried.uid);
    const { inventory: after } = restored.session;
    const age = (item: Parameters<typeof after.currentFood>[0]) => after.currentFood(item);
    expect(age(found)).toEqual(age(after.itemByUid(loose.uid)!));
  });
});
