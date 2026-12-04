import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { dropSpots } from '@skelly/engine/internal/core/inventory.ts';
import { SAVE_SCHEMA_VERSION } from '@skelly/engine/internal/core/saveFormat.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { wornSlotOf } from '@skelly/engine/internal/core/wornState.ts';
import { HandlingQueue, Inventory, PILE_GRID } from '@skelly/engine/inventory';
import { decodeSave, encodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { ACTIVE_ACTOR_RATE } from '@skelly/engine/sim';
import { makeScale, type Vec3, World } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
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
const floorSpec = { ...spec, pos: [0, 1, 0] as Vec3 };
const setup = (inventory = new Inventory(registry), placement = spec) => {
  inventory.furnish(placement, [{ type: stock.id, count: 1, condition: 1 }], [], 1);
  const record = [...inventory.deadBodies.values()][0]!;
  const slot = wornSlotOf(registry, { type: garment.id })!;
  return { inventory, record, slot, item: record.worn[slot]! };
};

const makeRotSession = (restore?: Readonly<SaveSnapshot>, actorReady = () => true) => {
  const tuning = claimed(registry.inventory, 'player')!;
  const content = {
    ...registry,
    inventory: new Map(registry.inventory).set(tuning.id, {
      ...tuning,
      deadBodies: { ...tuning.deadBodies, rotSimSeconds: simSeconds(1) },
    }),
    items: new Map(registry.items).set('fixture_blocker', {
      ...stock,
      id: 'fixture_blocker',
      size: [PILE_GRID.w, PILE_GRID.h] as [number, number],
    }),
  };
  const solid = (_x: number, y: number) => y === 0;
  const session = createSession({
    registry: content,
    actorFigureFiles: stackActorFigureFiles(content),
    ...(restore ? { restore } : {}),
    world: new World(),
    isSolid: solid,
    isOpaque: solid,
    scale: makeScale(0.5),
    seed: 1,
    start: 43_200,
    spawn: [10, 1, 10],
    ready: () => true,
    actorReady,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  session.sim.paused = false;
  return session;
};

const itemCounts = (inventory: Inventory) => {
  const counts: Record<string, number> = {};
  for (const { item } of inventory.items()) {
    counts[item.type] = (counts[item.type] ?? 0) + item.count;
  }
  return counts;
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

  it('rot keeps its sim deadline through reload and spills remaining nested kit without changing item counts', async () => {
    const session = makeRotSession();
    session.frame(0.25);
    const { record, item } = setup(session.inventory, floorSpec);
    const type = registry.actors.get('shambler')!;
    const actorId = session.actors.add(type, [4, 1, 4]);
    session.actors.injureVitals(actorId, 1000);
    expect(session.actors.store.get(actorId)).toBeUndefined();
    const killed = [...session.inventory.deadBodies.values()].find((candidate) => candidate.id !== record.id)!;
    expect(killed).toBeDefined();
    const duration = claimed(session.inventory.registry.inventory, 'player')!.deadBodies.rotSimSeconds;
    expect(record.rotAtSimTimestamp).toBe(duration);
    expect(killed.rotAtSimTimestamp).toBe(session.sim.time + duration);
    const kit = structuredClone(item);
    const counts = itemCounts(session.inventory);
    expect(Object.keys(counts).length).toBeGreaterThan(0);
    session.frame(0.25);
    const snapshot = session.snapshot({ worldId: 'rot-world', characterId: 'rot-player' });
    const version = {
      simulationHash: '0'.repeat(64),
      schemaVersion: SAVE_SCHEMA_VERSION,
      generators: {},
      contentPacks: [],
    };
    const encoded = await encodeSave(snapshot, {
      generation: 1,
      version,
      worldOptions: { blockSize: 0.5, site: 'forest', storeys: 1, density: null },
    });
    const decoded = await decodeSave(encoded, {
      version,
      contentLookup: (...query) => contentLookup(session.inventory.registry, ...query),
    });
    const loaded = makeRotSession(decoded.snapshot);
    const tick = 1 / ACTIVE_ACTOR_RATE;
    for (const run of [session, loaded]) {
      run.frame(record.rotAtSimTimestamp + tick - run.sim.time);
      expect(run.inventory.deadBodies.has(record.id)).toBe(false);
      expect(run.inventory.deadBodies.has(killed.id)).toBe(true);
      expect(run.inventory.itemByUid(kit.uid)).toEqual(kit);
      const location = run.inventory.locate(run.inventory.itemByUid(kit.uid)!)!;
      expect(run.inventory.placeOf(location)).toMatchObject({ kind: 'pile' });
      expect(itemCounts(run.inventory)).toEqual(counts);
      run.frame(killed.rotAtSimTimestamp - tick - run.sim.time);
      expect(run.inventory.deadBodies.has(killed.id)).toBe(true);
      run.frame(2 * tick);
      expect(run.inventory.deadBodies.size).toBe(0);
      expect(itemCounts(run.inventory)).toEqual(counts);
      const items = [...run.inventory.items()];
      expect(new Set(items.map(({ item: node }) => node.uid)).size).toBe(items.length);
      run.inventory.furnish(floorSpec);
      expect(run.inventory.deadBodies.size).toBe(0);
    }
    expect(loaded.sim.time).toBeCloseTo(session.sim.time);
  });

  it('rot removes a body on time at a full unready drop boundary without duplicating kit', () => {
    const session = makeRotSession(undefined, () => false);
    const { record } = setup(session.inventory, floorSpec);
    const kitUids = [...session.inventory.items()].map(({ item }) => item.uid);
    const feet = record.body.pos.map(Math.floor) as Vec3;
    expect(session.inventory.landing(feet)).toEqual(feet);
    for (const pos of dropSpots(feet)) {
      expect(session.inventory.add(session.inventory.create('fixture_blocker'), { kind: 'pile', pos })).toBe(true);
    }
    const piles = structuredClone(session.inventory.snapshotState().piles);
    session.frame(record.rotAtSimTimestamp + 1 / ACTIVE_ACTOR_RATE);
    expect(session.inventory.deadBodies.has(record.id)).toBe(false);
    expect(session.inventory.snapshotState().piles).toEqual(piles);
    expect(kitUids.length).toBeGreaterThan(0);
    for (const uid of kitUids) {
      expect(session.inventory.itemByUid(uid)).toBeUndefined();
    }
    session.frame(1 / ACTIVE_ACTOR_RATE);
    expect(session.inventory.snapshotState().piles).toEqual(piles);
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
