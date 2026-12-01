import { wornSlotOf } from '@skelly/engine/internal/core/inventory.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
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
  const entity = inventory.furnish(spec, [{ type: stock.id, count: 1, condition: 1 }], [], 1)!;
  const slot = wornSlotOf(registry, { type: garment.id })!;
  const item = entity.worn![slot]!;
  return { inventory, entity, slot, item };
};

describe('corpse inventory ownership', () => {
  it('seeds a garment and its pocket loot once, and ordinary delayed looting moves the same tree', () => {
    const { inventory, entity, slot, item } = setup();
    const pocketItem = item.pockets![0]![0]!.item;
    const queue = new HandlingQueue(inventory);
    expect(inventory.itemByUid(pocketItem.uid)).toBe(pocketItem);
    expect(inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(false);
    inventory.entities.markSearched(entity);
    inventory.canReachEntity = () => false;
    expect(inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(false);
    inventory.canReachEntity = () => true;
    const { next } = inventory.factory;
    expect(queue.enqueue(item, { kind: 'hand', side: 'right' }).ok).toBe(true);
    const result = queue.tick(queue.remaining);
    expect(result.failed).toEqual([]);
    expect(inventory.hands.right).toBe(item);
    expect(entity.worn![slot]).toBeUndefined();
    expect(item.pockets![0]![0]!.item).toBe(pocketItem);
    expect(inventory.furnish(spec)).toBeUndefined();
    expect(inventory.factory.next).toBe(next);
    expect([...inventory.items()].filter(({ item: node }) => node.uid === item.uid)).toHaveLength(1);
    expect([...inventory.items()].filter(({ item: node }) => node.uid === pocketItem.uid)).toHaveLength(1);
    expect(inventory.looted.get(garment.id)).toBe(1);
  });

  it('restores owned identity and nested loot without resurrecting a garment already looted', () => {
    const { inventory, entity, slot, item } = setup();
    inventory.entities.lift(entity);
    const saved = inventory.snapshotState();
    const restored = Inventory.restoreState(registry, saved);
    const carried = restored.entities.carrying()!;
    expect(carried.worn![slot]).toEqual(item);
    expect(carried.worn![slot]).not.toBe(item);
    restored.entities.place(carried, [4, 0, 0]);
    restored.entities.markSearched(carried);
    expect(restored.move(carried.worn![slot]!, { kind: 'hand', side: 'right' }).ok).toBe(true);
    const after = Inventory.restoreState(registry, restored.snapshotState());
    expect(after.entities.byUid(entity.uid)!.worn![slot]).toBeUndefined();
    expect(after.hands.right!.uid).toBe(item.uid);
    expect(after.hands.right!.pockets).toEqual(item.pockets);
    expect(inventory.snapshotState()).toEqual(saved);
  });

  it('refuses duplicate identity and invalid corpse wear slots on restore', () => {
    const { inventory, slot } = setup();
    const duplicate = structuredClone(inventory.snapshotState());
    duplicate.hands.right = duplicate.entities.entities[0]!.worn![slot]!;
    expect(() => Inventory.restoreState(registry, duplicate)).toThrow();
    const invalid = structuredClone(inventory.snapshotState());
    invalid.entities.entities[0]!.worn = { noSuchSlot: invalid.entities.entities[0]!.worn![slot]! };
    expect(() => Inventory.restoreState(registry, invalid)).toThrow('unknown wear slot');
  });
});
