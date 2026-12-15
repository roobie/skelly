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
import { describe, expect, it, vi } from 'vitest';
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

type DeadBodyTuning = (typeof registry.inventory extends ReadonlyMap<string, infer T> ? T : never)['deadBodies'];

const makeRotSession = (
  restore?: Readonly<SaveSnapshot>,
  actorReady = () => true,
  deadBodies: Partial<DeadBodyTuning> = { rotSimSeconds: simSeconds(1) },
  solid = (_x: number, y: number, _z: number): boolean => y === 0,
) => {
  const tuning = claimed(registry.inventory, 'player')!;
  const content = {
    ...registry,
    inventory: new Map(registry.inventory).set(tuning.id, {
      ...tuning,
      deadBodies: { ...tuning.deadBodies, ...deadBodies },
    }),
    items: new Map(registry.items).set('fixture_blocker', {
      ...stock,
      id: 'fixture_blocker',
      size: [PILE_GRID.w, PILE_GRID.h] as [number, number],
    }),
  };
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

const saveRoundTrip = async (session: ReturnType<typeof makeRotSession>): Promise<Readonly<SaveSnapshot>> => {
  const version = {
    simulationHash: '0'.repeat(64),
    schemaVersion: SAVE_SCHEMA_VERSION,
    generators: {},
    contentPacks: [],
  };
  const encoded = await encodeSave(session.snapshot({ worldId: 'rot-world', characterId: 'rot-player' }), {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'forest', site: 'forest', storeys: 1, density: null },
  });
  const decoded = await decodeSave(encoded, {
    version,
    contentLookup: (...query) => contentLookup(session.inventory.registry, ...query),
  });
  return decoded.snapshot;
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
    const loaded = makeRotSession(await saveRoundTrip(session));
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

  it('kit of a body that rots where its area is not loaded waits at its cell, through a save, and lands once the area loads', async () => {
    let loaded = false;
    const session = makeRotSession(undefined, () => loaded);
    const { record, item } = setup(session.inventory, floorSpec);
    const pocketItem = item.pockets![0]![0]!.item;
    const counts = itemCounts(session.inventory);
    const tick = 1 / ACTIVE_ACTOR_RATE;
    session.frame(record.rotAtSimTimestamp + tick);
    expect(session.inventory.deadBodies.has(record.id)).toBe(false);
    expect(itemCounts(session.inventory)).toEqual(counts);
    expect(session.inventory.snapshotState().piles).toEqual([]);
    const reloaded = makeRotSession(await saveRoundTrip(session), () => loaded);
    for (const run of [session, reloaded]) {
      run.frame(tick);
      expect(itemCounts(run.inventory)).toEqual(counts);
      expect(run.inventory.snapshotState().piles).toEqual([]);
    }
    loaded = true;
    for (const run of [session, reloaded]) {
      run.frame(tick);
      const landed = run.inventory.itemByUid(item.uid)!;
      expect(run.inventory.placeOf(run.inventory.locate(landed)!)).toMatchObject({ kind: 'pile' });
      expect(landed.pockets![0]![0]!.item.uid).toBe(pocketItem.uid);
      expect(itemCounts(run.inventory)).toEqual(counts);
      const items = [...run.inventory.items()];
      expect(new Set(items.map(({ item: node }) => node.uid)).size).toBe(items.length);
    }
  });

  it('a lit grenade in kit waiting for its area explodes at the body’s cell, not at the player', () => {
    const session = makeRotSession(undefined, () => false, { rotSimSeconds: simSeconds(0.5) });
    const { record, item } = setup(session.inventory, floorSpec);
    const cell = record.body.pos.map(Math.floor) as Vec3;
    session.inventory.markDeadBodySearched(record.id);
    const grenade = session.inventory.create('frag_grenade');
    expect(session.inventory.add(grenade, { kind: 'hand', side: 'right' })).toBe(true);
    session.fuses.togglePin(grenade);
    expect(session.inventory.move(grenade, { kind: 'pocket', owner: item, pocket: 0 }).ok).toBe(true);
    const detonate = vi.spyOn(session.actors, 'detonate');
    const fuse = registry.items.get('frag_grenade')!.explosive!.fuseSimSeconds;
    session.frame(record.rotAtSimTimestamp + 1 / ACTIVE_ACTOR_RATE);
    expect(session.inventory.deadBodies.has(record.id)).toBe(false);
    expect(detonate).not.toHaveBeenCalled();
    session.frame(fuse);
    expect(detonate).toHaveBeenCalledOnce();
    expect(detonate.mock.calls[0]![0].fragments.origin).toEqual(cell.map((value) => value + 0.5));
  });

  it('consuming the whole of a waiting kit removes its emptied pending pile, through a save', () => {
    const session = makeRotSession(undefined, () => false);
    const { record, item } = setup(session.inventory, floorSpec);
    session.frame(record.rotAtSimTimestamp + 1 / ACTIVE_ACTOR_RATE);
    expect(session.inventory.snapshotState().pendingPiles).toHaveLength(1);
    expect(session.inventory.consume(session.inventory.itemByUid(item.uid)!)).toBe(true);
    expect(session.inventory.itemByUid(item.uid)).toBeUndefined();
    const restored = Inventory.restoreState(session.inventory.registry, session.inventory.snapshotState());
    expect(restored.snapshotState().pendingPiles).toEqual([]);
  });

  it('kit that still finds no room when its area loads is deleted then, leaving the blocking piles as they were', () => {
    let loaded = false;
    const cramped = new Set<string>();
    const spawn = [10, 10];
    const session = makeRotSession(
      undefined,
      () => loaded,
      undefined,
      (x, y, z) => y <= 0 || !(cramped.has([x, y, z].join(',')) || (x === spawn[0] && z === spawn[1])),
    );
    const { record } = setup(session.inventory, floorSpec);
    const kitUids = [...session.inventory.items()].map(({ item }) => item.uid);
    const feet = record.body.pos.map(Math.floor) as Vec3;
    for (const pos of dropSpots(feet)) {
      cramped.add(pos.join(','));
    }
    expect(session.inventory.landing(feet)).toEqual(feet);
    for (const pos of dropSpots(feet)) {
      expect(session.inventory.add(session.inventory.create('fixture_blocker'), { kind: 'pile', pos })).toBe(true);
    }
    const piles = structuredClone(session.inventory.snapshotState().piles);
    session.frame(record.rotAtSimTimestamp + 1 / ACTIVE_ACTOR_RATE);
    expect(session.inventory.deadBodies.has(record.id)).toBe(false);
    expect(kitUids.length).toBeGreaterThan(0);
    for (const uid of kitUids) {
      expect(session.inventory.itemByUid(uid)).toBeDefined();
    }
    loaded = true;
    session.frame(1 / ACTIVE_ACTOR_RATE);
    expect(session.inventory.snapshotState().piles).toEqual(piles);
    for (const uid of kitUids) {
      expect(session.inventory.itemByUid(uid)).toBeUndefined();
    }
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

  it('kills past the body budget leave an authored body’s nested kit on the ground, through a save, and its origin cannot respawn it', async () => {
    const capacity = 2;
    const session = makeRotSession(undefined, () => true, { capacity });
    const { record, item } = setup(session.inventory, floorSpec);
    const pocketItem = item.pockets![0]![0]!.item;
    const type = registry.actors.get('shambler')!;
    for (let kill = 0; kill <= capacity; kill++) {
      const actorId = session.actors.add(type, [4 + 2 * kill, 1, 4]);
      session.actors.injureVitals(actorId, 1000);
      expect(session.actors.store.get(actorId)).toBeUndefined();
    }
    const counts = itemCounts(session.inventory);
    const loaded = makeRotSession(await saveRoundTrip(session), () => true, { capacity });
    const tick = 1 / ACTIVE_ACTOR_RATE;
    for (const run of [session, loaded]) {
      run.frame(tick);
      expect(run.inventory.deadBodies.has(record.id)).toBe(false);
      expect(run.inventory.deadBodies.size).toBe(capacity);
      const dropped = run.inventory.itemByUid(item.uid)!;
      expect(dropped).toBeDefined();
      expect(run.inventory.placeOf(run.inventory.locate(dropped)!)).toMatchObject({ kind: 'pile' });
      expect(dropped.pockets![0]![0]!.item.uid).toBe(pocketItem.uid);
      expect(itemCounts(run.inventory)).toEqual(counts);
      run.inventory.furnish(floorSpec);
      expect(run.inventory.deadBodies.has(record.id)).toBe(false);
      expect(itemCounts(run.inventory)).toEqual(counts);
    }
  });
});
