import { posedHumanoidRegionBoxes } from '@skelly/engine/internal/core/actorRegions.ts';
import { snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { savedItemTree } from '@skelly/engine/internal/core/itemTree.ts';
import { reach } from '@skelly/engine/internal/core/reach.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { validateWornState } from '@skelly/engine/internal/core/wornState.ts';
import { HandlingQueue, Inventory, SLING_SLOT } from '@skelly/engine/inventory';
import { actorPoseInputFor } from '@skelly/engine/pose';
import { decodeSave } from '@skelly/engine/save';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it, vi } from 'vitest';
import { stackActorFigureFiles, withFixtureFigures } from './baseContentFiles.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import {
  advance,
  registry as base,
  capture,
  createRuntime,
  encodeFixture,
  formatVersion,
} from './snapshotTestSupport.ts';

const wornRefusals = {
  ownership: /Missing actor worn/,
  item: /unknown worn item/,
  slot: /unknown wear slot/,
  occupancy: /wrong wear slot/,
  owner: /Only humanoid actors/,
  allocator: /Next item id/,
};
const slot = 'fixture_actor_torso';
const garment = {
  ...base.items.get('jacket')!,
  id: 'fixture_actor_garment',
  size: [1, 1] as [number, number],
  wearable: { ...base.items.get('jacket')!.wearable!, slot },
  container: { pockets: [{ grid: [2, 2] as [number, number], handlingSimSeconds: simSeconds(1) }] },
};
const food = { ...base.items.get('apple')!, id: 'fixture_actor_food', size: [1, 1] as [number, number] };
const stock = { ...base.items.get('screwdriver')!, id: 'fixture_actor_tool', size: [1, 1] as [number, number] };
const type = {
  ...base.actors.get('shambler')!,
  id: 'fixture_equipment_actor',
  regions: { ...base.actors.get('shambler')!.regions, torso: FISTS_MELEE.damage },
  dismember: { chance: 0, headOnKillChance: 0 },
};
const body = [...base.furniture.values()].find((def) => def.corpse)!;
const corpse = { ...body, id: 'fixture_equipment_body', corpse: { figure: body.corpse!.figure, worn: [garment.id] } };
const registry = {
  ...base,
  actors: new Map(base.actors).set(type.id, type),
  items: new Map(base.items).set(garment.id, garment).set(stock.id, stock).set(food.id, food),
  furniture: new Map(base.furniture).set(corpse.id, corpse),
  wearSlots: new Map(base.wearSlots).set(slot, {
    id: slot,
    label: 'Fixture slot',
    attachmentFrames: ['torso'],
    inventory: { visibility: 'occupied' as const, order: 0 },
    selfView: 'hidden' as const,
  }),
};
const options = { registry, fixtureFigures: { [type.id]: 'shambler' } };

// A supplied save is the fixture's initial state, not a production equipment/spawn API.
const fixture = (looseType = stock.id) => {
  const runtime = createRuntime(undefined, false, undefined, { ...options, spawn: [100, 3, 101] });
  const id = runtime.zombies.add(type, [100, 3, 100]);
  runtime.inventory.furnish({ type: corpse.id, pos: [105, 3, 100], size: corpse.size, facing: 'n' });
  const coat = runtime.inventory.create(garment.id);
  coat.condition = 0.63;
  if (!runtime.inventory.add(coat, { kind: 'pile', pos: [100, 3, 100] })) {
    throw new Error('Fixture garment placement failed');
  }
  const tool = runtime.inventory.create(stock.id);
  tool.condition = 0.41;
  if (!runtime.inventory.add(tool, { kind: 'pocket', owner: coat, pocket: 0 })) {
    throw new Error('Fixture pocket placement failed');
  }
  if (!runtime.inventory.add(runtime.inventory.create(food.id), { kind: 'pocket', owner: coat, pocket: 0 })) {
    throw new Error('Fixture food placement failed');
  }
  const loose = runtime.inventory.create(looseType);
  if (!runtime.inventory.add(loose, { kind: 'pile', pos: [100, 3, 100] })) {
    throw new Error('Fixture carried stock placement failed');
  }
  const snapshot = structuredClone(capture(runtime));
  snapshot.character.inventory.hands = {};
  snapshot.character.lightUid = null;
  const { actor } = snapshot.world.actors.actors.find((entry) => entry.id === id)!;
  const pile = snapshot.character.inventory.piles.find(({ items }) => items.some(({ item }) => item.uid === coat.uid))!;
  actor.worn = { [slot]: pile.items.find(({ item }) => item.uid === coat.uid)!.item };
  actor.carry = [pile.items.find(({ item }) => item.uid === loose.uid)!.item];
  pile.items = pile.items.filter(({ item }) => item.uid !== coat.uid && item.uid !== loose.uid);
  return { snapshot, id, coat: structuredClone(actor.worn[slot]!), tool: snapshotItem(tool) };
};
const restore = (snapshot: ReturnType<typeof fixture>['snapshot']) =>
  createRuntime(snapshot, false, undefined, options);

describe('live actor equipment ownership', () => {
  it('keeps naked factory spawns out of the equipped-owner traversal', () => {
    const runtime = createRuntime(undefined, false, undefined, options);
    const id = runtime.zombies.add(type, [100, 3, 100]);
    expect(runtime.zombies.store.get(id)!.worn).toEqual({});
    expect([...runtime.zombies.itemOwners()]).toEqual([]);
  });
  it('skips repeated forest validation for empty worn maps without losing ownership or slot refusals', () => {
    const source = createRuntime(undefined, false, undefined, options);
    const id = source.zombies.add(type, [100, 3, 100]);
    const saved = capture(source);
    const empty = structuredClone(saved);
    empty.world.actors.actors = [];
    const target = restore(empty);
    const validation = vi.spyOn(target.inventory, 'validateActorItems');
    try {
      target.zombies.restoreState(saved.world.actors, (kind) => registry.actors.get(kind));
      expect(validation).not.toHaveBeenCalled();
    } finally {
      validation.mockRestore();
    }
    const missing = structuredClone(saved.world.actors);
    Reflect.deleteProperty(missing.actors.find((entry) => entry.id === id)!.actor, 'worn');
    expect(() => restore(empty).zombies.restoreState(missing, (kind) => registry.actors.get(kind))).toThrow(
      wornRefusals.ownership,
    );
    const badSlot = structuredClone(saved.world.actors);
    badSlot.actors.find((entry) => entry.id === id)!.actor.worn.fixture_missing_slot = undefined;
    expect(() => restore(empty).zombies.restoreState(badSlot, (kind) => registry.actors.get(kind))).toThrow(
      wornRefusals.slot,
    );
  });

  it('uses the same whole-map eligibility for garments and sling-dependent occupants', () => {
    const gun = {
      ...[...base.items.values()].find((item) => item.firearm && item.twoHanded)!,
      id: 'fixture_slung_gun',
    };
    const slingSlot = 'fixture_slung';
    const content = {
      ...registry,
      items: new Map(registry.items).set(gun.id, gun),
      wearSlots: new Map(registry.wearSlots).set(slingSlot, {
        ...registry.wearSlots.get(slot)!,
        id: slingSlot,
        capability: ['slungLongGun'] as 'slungLongGun'[],
      }),
    };
    expect(() => validateWornState(content, { [slot]: { type: garment.id } })).not.toThrow();
    expect(() => validateWornState(content, { [slot]: { type: stock.id } })).toThrow('wrong wear slot');
    expect(() => validateWornState(content, { [slingSlot]: { type: gun.id } })).toThrow('needsSling');
  });
  it('round-trips the exact nested forest through the save envelope without drawing new items', async () => {
    const { snapshot, id, coat, tool } = fixture();
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const runtime = restore(decoded.snapshot);
    const actor = runtime.zombies.store.get(id)!;
    expect(snapshotItem(actor.worn[slot]!)).toEqual(coat);
    expect(runtime.inventory.itemByUid(tool.uid)).toEqual(tool);
    expect(runtime.inventory.locate(actor.worn[slot]!)).toEqual({ kind: 'actorWorn', actorId: id, slot });
    expect(runtime.inventory.factory.next).toBe(snapshot.character.inventory.nextItemUid);
    expect(capture(runtime).world.actors).toEqual(snapshot.world.actors);
    const forest = [
      ...savedItemTree(snapshot.character.inventory, snapshot.world.vehicles, undefined, {
        rubble: snapshot.world.rubble,
        actors: snapshot.world.actors.actors,
      }),
    ];
    expect(forest.filter(({ item }) => item.uid === tool.uid)).toHaveLength(1);
    expect(forest.filter(({ item }) => item.uid === coat.uid)).toHaveLength(1);
    advance(runtime, 2);
    const later = await decodeSave(await encodeFixture(capture(runtime)), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const aged = runtime.zombies.store
      .get(id)!
      .worn[slot]!.pockets![0]!.find(({ item }) => item.type === food.id)!.item;
    const reloaded = restore(later.snapshot);
    expect(reloaded.inventory.currentFood(reloaded.inventory.itemByUid(aged.uid)!)).toEqual(
      runtime.inventory.currentFood(aged),
    );
  });

  it.each(['player', 'deadBody'] as const)('refuses duplicate UIDs between actor and %s owners', async (owner) => {
    const { snapshot, id } = fixture();
    const coat = snapshot.world.actors.actors.find((entry) => entry.id === id)!.actor.worn[slot]!;
    const invalid = structuredClone(snapshot);
    if (owner === 'player') {
      invalid.character.inventory.hands.left = structuredClone(coat);
    } else {
      invalid.character.inventory.deadBodies.find(
        (entry) => 'type' in entry.look && entry.look.type === corpse.id,
      )!.worn = {
        [slot]: structuredClone(coat),
      };
    }
    expect(() =>
      Inventory.restoreState(registry, invalid.character.inventory, undefined, {
        vehicles: invalid.world.vehicles,
        actors: invalid.world.actors.actors,
      }),
    ).toThrow('Duplicate item id');
    await expect(encodeFixture(invalid)).rejects.toThrow('Duplicate item id');
  });

  it('rejects missing ownership, unknown item/slot, incompatible slot, invalid kind and an exhausted allocator on load', () => {
    const { snapshot, id } = fixture();
    const cases: [(s: typeof snapshot) => void, RegExp][] = [
      [
        (s) => {
          Reflect.deleteProperty(s.world.actors.actors.find((entry) => entry.id === id)!.actor, 'worn');
        },
        wornRefusals.ownership,
      ],
      [
        (s) => {
          s.world.actors.actors.find((entry) => entry.id === id)!.actor.worn[slot]!.type = 'fixture_missing_item';
        },
        wornRefusals.item,
      ],
      [
        (s) => {
          const { worn } = s.world.actors.actors.find((entry) => entry.id === id)!.actor;
          worn.fixture_missing_slot = worn[slot]!;
          delete worn[slot];
        },
        wornRefusals.slot,
      ],
      [
        (s) => {
          s.world.actors.actors.find((entry) => entry.id === id)!.actor.worn[slot]!.type = stock.id;
        },
        wornRefusals.occupancy,
      ],
      [
        (s) => {
          s.world.actors.actors.find((entry) => entry.id === id)!.actor.type = 'fixture_invalid_kind';
        },
        wornRefusals.owner,
      ],
      [
        (s) => {
          s.character.inventory.nextItemUid = s.world.actors.actors
            .find((entry) => entry.id === id)!
            .actor.worn[slot]!.pockets![0]!.find(({ item }) => item.type === food.id)!.item.uid;
        },
        wornRefusals.allocator,
      ],
    ];
    const invalidKind = { ...type, id: 'fixture_invalid_kind', model: 'fused-mass' as const };
    const content = { ...registry, actors: new Map(registry.actors).set(invalidKind.id, invalidKind) };
    for (const [change, issue] of cases) {
      const invalid = structuredClone(snapshot);
      change(invalid);
      expect(() =>
        Inventory.restoreState(content, invalid.character.inventory, undefined, {
          vehicles: invalid.world.vehicles,
          actors: invalid.world.actors.actors,
        }),
      ).toThrow(issue);
    }
  });

  it('keeps enemy equipment and pocket stock out of player tools, reach, handling and search', () => {
    const { snapshot, id, tool } = fixture();
    const runtime = restore(snapshot);
    const { inventory } = runtime;
    const coat = runtime.zombies.store.get(id)!.worn[slot]!;
    const carried = inventory.carriedTools();
    expect(carried.some((item) => item.uid === coat.uid || item.uid === tool.uid)).toBe(false);
    const snapshotReach = reach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [100, 3, 100],
      blockSize: 0.5,
      clock: runtime.sim.clock,
    });
    expect(snapshotReach.entries.some(({ item }) => item.uid === coat.uid || item.uid === tool.uid)).toBe(false);
    const queue = new HandlingQueue(inventory);
    for (const item of [coat, inventory.itemByUid(tool.uid)!]) {
      expect(queue.enqueue(item, { kind: 'hand', side: 'left' }).ok).toBe(false);
      expect(inventory.move(item, { kind: 'hand', side: 'left' }).ok).toBe(false);
    }
    expect(snapshotItem(coat)).toEqual(snapshot.world.actors.actors.find((entry) => entry.id === id)!.actor.worn[slot]);
  });

  const searchDowned = (looseType?: string) => {
    const { snapshot, id, tool } = fixture(looseType);
    const runtime = restore(snapshot);
    const actor = runtime.zombies.store.get(id)!;
    const coat = actor.worn[slot]!;
    const actorFigureFiles = withFixtureFigures(stackActorFigureFiles(base), options.fixtureFigures);
    const { center } = posedHumanoidRegionBoxes(actorPoseInputFor(actor, id, { blockSize: 0.5, actorFigureFiles }))
      .torso[0]!;
    runtime.zombies.swing([center[0], center[1], center[2] + 1], [0, 0, -1], { ...FISTS_MELEE, reach: 4 });
    const inReach = (uid: number) => runtime.session.reach().entries.some(({ item }) => item.uid === uid);
    const downed = actor.incapacitated === true && runtime.zombies.store.get(id) === actor;
    const reachedBefore = inReach(coat.uid);
    const refusal = runtime.session.searchDownedActor(id);
    const { failed } = runtime.handling.tick(runtime.handling.remaining);
    const kitInReach = inReach(coat.uid) && inReach(tool.uid) && inReach(actor.carry[0]!.uid);
    return { runtime, id, actor, coat, downed, reachedBefore, refusal, failed, kitInReach };
  };

  it('searches an incapacitated, not dead actor: its kit is in reach, leaves its ownership when taken and stays searched', async () => {
    const { runtime, id, actor, coat, downed, reachedBefore, refusal, failed, kitInReach } = searchDowned();
    expect(downed).toBe(true);
    expect(reachedBefore).toBe(false);
    expect(refusal).toBeUndefined();
    expect(failed).toEqual([]);
    expect(actor.searched).toBe(true);
    expect(kitInReach).toBe(true);

    const decoded = await decodeSave(await encodeFixture(capture(runtime)), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const reloaded = restore(decoded.snapshot);
    const kept = reloaded.zombies.store.get(id)!;
    expect(kept.searched).toBe(true);
    const taken = reloaded.inventory.move(kept.worn[slot]!, { kind: 'hand', side: 'right' });
    expect(taken.ok, taken.ok ? undefined : taken.reason).toBe(true);
    expect(kept.worn[slot]).toBeUndefined();
    expect([...reloaded.inventory.items()].filter(({ item }) => item.uid === coat.uid)).toHaveLength(1);
    expect(reloaded.zombies.finishDowned(id, false)).toBeUndefined();
    const record = [...reloaded.inventory.deadBodies.values()].find((candidate) => candidate.sourceActorId === id)!;
    expect(record.searched).toBe(true);
  });

  it('offers no fitting from a searched downed actor’s loose kit, whose root cannot take a failed fit back', () => {
    const { runtime, actor, kitInReach } = searchDowned('weapon_sling');
    expect(actor.searched && kitInReach).toBe(true);
    const sling = actor.carry[0]!;
    const shotgun = runtime.inventory.create('pump_shotgun');
    expect(runtime.inventory.add(shotgun, { kind: 'hand', side: 'right' })).toBe(true);
    const fitting = runtime.session.firearmAttachments;
    expect(fitting.candidates(shotgun.uid, SLING_SLOT)).not.toContain(sling);
    expect(runtime.inventory.move(sling, { kind: 'pile', pos: [100, 3, 100] }).ok).toBe(true);
    expect(fitting.candidates(shotgun.uid, SLING_SLOT)).toContain(sling);
  });

  it.each(['vitals', 'finish'] as const)(
    '%s conserves and detaches kit, then reload still searches and takes it',
    async (way) => {
      const { snapshot, id, coat } = fixture();
      const runtime = restore(snapshot);
      const actor = runtime.zombies.store.get(id)!;
      const ownedGarment = actor.worn[slot]!;
      const loose = actor.carry[0]!;
      if (way === 'finish') {
        const actorFigureFiles = withFixtureFigures(stackActorFigureFiles(base), options.fixtureFigures);
        const { center } = posedHumanoidRegionBoxes(actorPoseInputFor(actor, id, { blockSize: 0.5, actorFigureFiles }))
          .torso[0]!;
        runtime.zombies.swing([center[0], center[1], center[2] + 1], [0, 0, -1], { ...FISTS_MELEE, reach: 4 });
        expect(actor.incapacitated).toBe(true);
        expect(restore(capture(runtime)).zombies.store.get(id)!.worn).toEqual(actor.worn);
      }
      const position = [...actor.body.pos];
      const allocator = runtime.inventory.factory.next;
      if (way === 'finish') {
        expect(runtime.zombies.finishDowned(id, false)).toBeUndefined();
      } else {
        runtime.zombies.injureVitals(id, Number.MAX_SAFE_INTEGER);
      }
      const record = [...runtime.inventory.deadBodies.values()].find((candidate) => candidate.sourceActorId === id)!;
      expect(record).toBeDefined();
      expect(runtime.zombies.store.get(id)).toBeUndefined();
      expect(actor.worn).toEqual({});
      expect(actor.carry).toEqual([]);
      expect(record.body.pos).toEqual(position);
      expect(record.worn[slot]).toBe(ownedGarment);
      expect(record.carry).toEqual([loose]);
      expect(record.carry[0]).toBe(loose);
      expect(snapshotItem(record.worn[slot]!)).toEqual(coat);
      expect(runtime.inventory.factory.next).toBe(allocator);
      const decoded = await decodeSave(await encodeFixture(capture(runtime)), {
        version: formatVersion,
        contentLookup: (...query) => contentLookup(registry, ...query),
      });
      const reloaded = restore(decoded.snapshot);
      const owned = reloaded.inventory.deadBodies.get(record.id)!;
      expect(owned.worn[slot]!.uid).toBe(ownedGarment.uid);
      expect(reloaded.session.searchDeadBody(owned.id)).toBeUndefined();
      expect(reloaded.handling.tick(reloaded.handling.remaining).failed).toEqual([]);
      expect(owned.searched).toBe(true);
      const taken = reloaded.inventory.move(owned.worn[slot]!, { kind: 'hand', side: 'right' });
      expect(taken.ok, taken.ok ? undefined : taken.reason).toBe(true);
      expect(owned.worn[slot]).toBeUndefined();
      expect([...reloaded.inventory.items()].filter(({ item }) => item.uid === ownedGarment.uid)).toHaveLength(1);
    },
  );
});
