import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { wornSlotOf } from '@skelly/engine/internal/core/wornState.ts';
import { HandlingQueue, Inventory } from '@skelly/engine/inventory';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const base = baseRegistry();
const body = [...base.furniture.values()].find((def) => def.corpse)!;
const garment = {
  ...base.items.get('jacket')!,
  id: 'fixture_garment',
  size: [1, 1] as [number, number],
  container: { pockets: [{ grid: [2, 2] as [number, number], handlingSimSeconds: simSeconds(1) }] },
};
const stock = { ...base.items.get('rag')!, id: 'fixture_stock', size: [1, 1] as [number, number] };
const corpse = { ...body, id: 'fixture_corpse', corpse: { figure: body.corpse!.figure, worn: [garment.id] } };
const registry = {
  ...base,
  furniture: new Map(base.furniture).set(corpse.id, corpse),
  items: new Map(base.items).set(garment.id, garment).set(stock.id, stock),
};
const spec = { type: corpse.id, pos: [0, 0, 0] as [number, number, number], size: corpse.size, facing: 'n' as const };
const setup = () => {
  const inventory = new Inventory(registry);
  inventory.furnish(spec, [{ type: stock.id, count: 1, condition: 1 }], [], 1);
  const record = [...inventory.deadBodies.values()][0]!;
  const slot = wornSlotOf(registry, { type: garment.id })!;
  return { inventory, record, slot, item: record.worn[slot]! };
};

describe('saved corpse ownership', () => {
  it('seeds authored kit once and delayed looting moves the identical nested tree', () => {
    const { inventory, record, slot, item } = setup();
    const pocketItem = item.pockets![0]![0]!.item;
    const queue = new HandlingQueue(inventory);
    expect([...inventory.entities.records]).toEqual([]);
    expect(inventory.itemByUid(pocketItem.uid)).toBe(pocketItem);
    expect(inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(false);
    inventory.markDeadBodySearched(record.id);
    inventory.canReachDeadBody = () => false;
    expect(inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(false);
    inventory.canReachDeadBody = () => true;
    const { next } = inventory.factory;
    expect(queue.enqueue(item, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(queue.tick(queue.remaining).failed).toEqual([]);
    expect(inventory.hands.right).toBe(item);
    expect(record.worn[slot]).toBeUndefined();
    expect(item.pockets![0]![0]!.item).toBe(pocketItem);
    inventory.furnish(spec);
    expect(inventory.deadBodies.size).toBe(1);
    expect(inventory.factory.next).toBe(next);
    for (const node of [item, pocketItem]) {
      expect([...inventory.items()].filter((entry) => entry.item.uid === node.uid)).toHaveLength(1);
    }
    expect(inventory.looted.get(garment.id)).toBe(1);
  });

  it('reload retains search and kit identity without reseeding a looted garment', () => {
    const { inventory, record, slot, item } = setup();
    inventory.markDeadBodySearched(record.id);
    const restored = Inventory.restoreState(registry, inventory.snapshotState());
    const savedBody = restored.deadBodies.get(record.id)!;
    expect(savedBody.searched).toBe(true);
    expect(savedBody.worn[slot]).toEqual(item);
    expect(savedBody.worn[slot]).not.toBe(item);
    expect(restored.move(savedBody.worn[slot]!, { kind: 'hand', side: 'right' }).ok).toBe(true);
    const after = Inventory.restoreState(registry, restored.snapshotState());
    after.furnish(spec);
    expect(after.deadBodies.get(record.id)!.worn[slot]).toBeUndefined();
    expect(after.hands.right!.uid).toBe(item.uid);
    expect(after.hands.right!.pockets).toEqual(item.pockets);
  });

  it('rejects duplicate identity and invalid wear slots in the saved body forest', () => {
    const { inventory, slot } = setup();
    const duplicate = structuredClone(inventory.snapshotState());
    duplicate.hands.right = duplicate.deadBodies[0]!.worn[slot]!;
    expect(() => Inventory.restoreState(registry, duplicate)).toThrow('Duplicate item id');
    const invalid = structuredClone(inventory.snapshotState());
    invalid.deadBodies[0]!.worn = { noSuchSlot: invalid.deadBodies[0]!.worn[slot]! };
    expect(() => Inventory.restoreState(registry, invalid)).toThrow('unknown wear slot');
  });

  it('budget eviction purges kit atomically and its claimed origin cannot respawn it', () => {
    const tuning = claimed(registry.inventory, 'player')!;
    const content = {
      ...registry,
      inventory: new Map(registry.inventory).set(tuning.id, {
        ...tuning,
        deadBodies: { ...tuning.deadBodies, capacity: 2 },
      }),
    };
    const inventory = new Inventory(content);
    inventory.furnish(spec, [{ type: stock.id, count: 1, condition: 1 }]);
    const first = [...inventory.deadBodies.values()][0]!;
    const identities = [...inventory.items()].map(({ item }) => item.uid);
    expect(identities.length).toBeGreaterThan(0);
    for (let index = 0; index < claimed(content.inventory, 'player')!.deadBodies.capacity; index++) {
      inventory.furnish({ ...spec, pos: [index + 1, 0, 0] });
    }
    expect(inventory.deadBodies.has(first.id)).toBe(false);
    for (const uid of identities) {
      expect(inventory.itemByUid(uid)).toBeUndefined();
    }
    const saved = inventory.snapshotState();
    const restored = Inventory.restoreState(content, saved);
    restored.furnish(spec);
    expect(restored.snapshotState()).toEqual(saved);
    for (const uid of identities) {
      expect(restored.itemByUid(uid)).toBeUndefined();
    }
  });
});
