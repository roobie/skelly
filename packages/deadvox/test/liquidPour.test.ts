import { decodeInputReplay, encodeInputReplay, InputReplayRecorder } from '@skelly/engine/input';
import { snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { gameSeconds, gameToSimSeconds, simTimestamp } from '@skelly/engine/internal/core/time.ts';
import { createPourJobs } from '@skelly/engine/internal/game/pourJobs.ts';
import {
  applyReplayActionPayload,
  isReplayActionPayload,
  type ReplayCommandOwners,
} from '@skelly/engine/internal/game/replayCommands.ts';
import { HandlingQueue, Inventory, type Item, toggleLight } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { bindReach, Survival } from '@skelly/engine/sim';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { noTerrain } from './fixtures/noTerrain.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { Simulation } from './simulationFixture.ts';
import {
  blockId,
  capture,
  createRuntime,
  encodeFixture,
  formatVersion,
  formatWorldOptions,
} from './snapshotTestSupport.ts';

const vessel = (id: string, amount: number, capacityMicrolitres = 12) => ({
  id,
  name: id,
  category: 'tool',
  size: [1, 1],
  weight: 10,
  vessel: {
    capacityMicrolitres,
    accepts: ['fixture_fuel'],
    initialContents: amount ? { kind: 'filled', liquid: 'fixture_fuel', volumeMicrolitres: amount } : { kind: 'empty' },
    pour: { incrementMicrolitres: 2, microlitresPerSimSecond: 4 },
  },
});
const built = buildFixtureRegistry([
  {
    source: 'fixture-pour.json',
    data: {
      liquids: [{ id: 'fixture_fuel', name: 'Fixture fuel', densityGramsPerMillilitre: 1 }],
      items: [
        vessel('fixture_source', 12),
        vessel('fixture_receiver', 0),
        vessel('fixture_small', 0, 3),
        {
          ...vessel('fixture_lamp', 1),
          light: {
            radius: 2,
            seenFrom: 10,
            color: '#ffffff',
            intensity: 1,
            liquidFuel: { accepts: ['fixture_fuel'], microlitresPerGameSecond: 1 },
            burning: { ignition: 'manual', douse: true, sprint: 'douse', stow: 'douse', drop: 'stay', relight: true },
          },
        },
      ],
    },
  },
]);
if (built.issues.length > 0) {
  throw new Error(JSON.stringify(built.issues));
}
const base = baseRegistry();
const registry = {
  ...base,
  dayCycle: { ...base.dayCycle!, clockRatio: 1 },
  items: new Map([...base.items, ...built.registry.items]),
  liquids: new Map([...base.liquids, ...built.registry.liquids]),
};
const volume = (item: Item) => (item.liquidContents?.kind === 'filled' ? item.liquidContents.volumeMicrolitres : 0);
const admit = (inventory: Inventory, type: string, side?: 'left' | 'right') => {
  const item = inventory.create(type);
  if (!inventory.add(item, side ? { kind: 'hand', side } : { kind: 'pile', pos: [0, 0, 0] })) {
    throw new Error('Fixture admission failed');
  }
  return item;
};
const fixture = (receiverType = 'fixture_receiver', held = true) => {
  const inventory = new Inventory(registry);
  const queue = new HandlingQueue(inventory);
  const sim = new Simulation({ seed: 1 });
  const reach = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position: [0, 0, 0],
    blockSize: 1,
    clock: BASE_CLOCK,
  });
  const pours = createPourJobs({
    inventory,
    power: undefined,
    reach,
    now: () => simTimestamp(sim.time),
    bodyRefusal: () => sim.body.actionRefusal,
    handRefusal: () => undefined,
    terrain: noTerrain,
  });
  pours.bind(queue);
  const survival = new Survival(sim, inventory, queue, {
    reach,
    feet: () => ({ kind: 'pile', pos: [0, 0, 0] }),
    pour: pours.pour,
    notice: () => undefined,
    read: () => undefined,
    readingLight: () => undefined,
  });
  const source = admit(inventory, 'fixture_source', 'right');
  const receiver = admit(inventory, receiverType, held ? 'left' : undefined);
  return { inventory, queue, sim, survival, pours, source, receiver };
};
const increment = (queue: HandlingQueue) => {
  if (!queue.busy) {
    throw new Error('Expected a pending increment');
  }
  return queue.tick(queue.jobs[0]!.duration - queue.jobs[0]!.elapsed);
};
const finish = (queue: HandlingQueue) => {
  for (let step = 0; queue.busy && step < 100; step++) {
    increment(queue);
  }
  if (queue.busy) {
    throw new Error('Pour did not terminate');
  }
};

describe('progressive explicit pouring', () => {
  it.each([true, false])('keeps exactly the selected endpoints and their owners (held receiver: %s)', (held) => {
    const { inventory, queue, survival, source, receiver, pours } = fixture('fixture_receiver', held);
    const spare = admit(inventory, 'fixture_source');
    const spareBefore = structuredClone(spare.liquidContents);
    const locations = [inventory.locate(source), inventory.locate(receiver)];
    const total = volume(source) + volume(receiver);
    expect(held ? survival.use(source) : pours.pour(source.uid, receiver.uid)).toBeUndefined();
    increment(queue);
    expect(volume(receiver)).toBeGreaterThan(0);
    expect(volume(source)).toBeGreaterThan(0);
    expect(volume(source) + volume(receiver)).toBe(total);
    finish(queue);
    expect(volume(source)).toBe(0);
    expect(volume(receiver)).toBe(total);
    expect(spare.liquidContents).toEqual(spareBefore);
    expect([inventory.locate(source), inventory.locate(receiver)]).toEqual(locations);
    expect(pours.pour(receiver.uid, source.uid)).toEqual(held ? undefined : expect.any(String));
    if (held) {
      finish(queue);
      expect(volume(source)).toBe(total);
      expect(volume(receiver)).toBe(0);
    }
  });

  it('cancellation and the save-copy boundary retain only committed increments', () => {
    const { inventory, queue, source, receiver, pours } = fixture();
    expect(pours.pour(source.uid, receiver.uid)).toBeUndefined();
    increment(queue);
    const before = inventory.snapshotState();
    expect(queue.snapshotCancelled().jobs).toEqual([]);
    expect(queue.busy).toBe(true);
    queue.tick(queue.remaining / 2);
    queue.cancel();
    queue.tick(100);
    expect(inventory.snapshotState()).toEqual(before);
    expect(volume(receiver)).toBeGreaterThan(0);
    expect(volume(source)).toBeGreaterThan(0);
  });

  it.each(['reach', 'ignition', 'full', 'moved'] as const)(
    'revalidates %s after admission and preserves committed liquid without substituting stock',
    (change) => {
      const { inventory, queue, source, receiver, pours } = fixture('fixture_lamp', false);
      const spare = admit(inventory, 'fixture_source');
      expect(pours.pour(source.uid, receiver.uid)).toBeUndefined();
      increment(queue);
      expect(volume(receiver)).toBeGreaterThan(1);
      if (change === 'reach') {
        inventory.canReach = () => false;
      }
      if (change === 'ignition') {
        expect(toggleLight(registry, receiver, 0)).toBeUndefined();
      }
      if (change === 'full') {
        expect(inventory.transferLiquid(spare.uid, receiver.uid).ok).toBe(true);
      }
      if (change === 'moved') {
        expect(inventory.move(source, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
      }
      const before = inventory.snapshotState();
      expect(increment(queue).failed).toHaveLength(1);
      expect(queue.busy).toBe(false);
      expect(inventory.snapshotState()).toEqual(before);
    },
  );

  it('bounds the final increment by receiver room and leaves later queued handling in order', () => {
    const { inventory, queue, source, receiver, pours } = fixture('fixture_small');
    const total = volume(source);
    let observed = 0;
    queue.registerAction('fixture.after', () => {
      observed = volume(receiver);
    });
    expect(pours.pour(source.uid, receiver.uid)).toBeUndefined();
    queue.enqueueAction('fixture.after', 'After', 1);
    finish(queue);
    expect(observed).toBe(registry.items.get(receiver.type)!.vessel!.capacityMicrolitres);
    expect(volume(source) + volume(receiver)).toBe(total);
    expect(inventory.itemByUid(source.uid)).toBe(source);
  });

  it('fills, burns a set-down lamp, douses and decants into the selected bottle before reloading', async () => {
    const runtime = createRuntime(undefined, false, undefined, { registry });
    const { inventory, survival, session, sim } = runtime;
    const ground = { kind: 'pile', pos: session.feet() } as const;
    const [x, y, z] = ground.pos;
    runtime.world.setBlock(x, y - 1, z, blockId('stone'));
    for (const item of Object.values(inventory.hands)) {
      const moved = inventory.move(item, ground);
      expect(moved.ok, JSON.stringify(moved)).toBe(true);
    }
    const bottle = admit(inventory, 'fixture_source', 'right');
    const lamp = admit(inventory, 'fixture_lamp', 'left');
    const identities = () => [...inventory.items()].map(({ item }) => [item.uid, item.type]);
    const initialIdentities = identities();
    const unchangedShells = () => {
      expect(identities()).toEqual(expect.arrayContaining(initialIdentities));
      expect(identities()).toHaveLength(initialIdentities.length);
      expect(lamp.slots).toBeUndefined();
      expect(bottle.slots).toBeUndefined();
    };
    const initialOil = volume(bottle) + volume(lamp);
    expect(survival.use(bottle)).toBeUndefined();
    finish(session.queue);
    expect(volume(lamp)).toBeGreaterThan(1);
    expect(volume(lamp) + volume(bottle)).toBe(initialOil);
    unchangedShells();
    sim.paused = false;
    session.frame(1 / 60);
    expect(survival.use(lamp)).toBeUndefined();
    expect(lamp.on).toBe(true);
    expect(inventory.move(lamp, ground).ok).toBe(true);
    const burnSpan = gameToSimSeconds(sim.clock, gameSeconds(3));
    const frames = Math.ceil(burnSpan * 60);
    for (let frame = 0; frame < frames; frame++) {
      session.frame(burnSpan / frames);
    }
    expect(inventory.locate(lamp)?.kind).toBe('pile');
    expect(lamp.on).toBe(true);
    expect(volume(lamp) + volume(bottle)).toBeLessThan(initialOil);
    expect(volume(lamp)).toBeGreaterThan(0);
    unchangedShells();
    expect(inventory.move(lamp, { kind: 'hand', side: 'left' })).toMatchObject({ ok: true });
    expect(survival.use(lamp)).toBeUndefined();
    expect(lamp.on).toBe(false);
    const remainingOil = volume(lamp) + volume(bottle);
    expect(inventory.move(bottle, ground).ok).toBe(true);
    expect(session.pours.pour(lamp.uid, bottle.uid)).toBeUndefined();
    finish(session.queue);
    expect(lamp.liquidContents).toEqual({ kind: 'empty' });
    expect(volume(bottle)).toBe(remainingOil);
    expect(inventory.locate(bottle)?.kind).toBe('pile');
    expect(inventory.locate(lamp)).toEqual({ kind: 'hand', side: 'left' });
    unchangedShells();
    const snapshot = capture(runtime);
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const restored = createRuntime(decoded.snapshot, false, runtime.columns, {
      registry,
      start: sim.clock.start,
    });
    for (const original of [lamp, bottle]) {
      expect(snapshotItem(restored.inventory.itemByUid(original.uid)!)).toEqual(snapshotItem(original));
    }
    expect(capture(restored).character.inventory).toEqual(snapshot.character.inventory);
  });

  it('captures explicit endpoint payloads and replays the same committed balances', async () => {
    const live = createRuntime(undefined, false, undefined, { registry });
    for (const item of Object.values(live.inventory.hands)) {
      expect(live.inventory.move(item, { kind: 'pile', pos: [...live.player.body.pos] }).ok).toBe(true);
    }
    const source = admit(live.inventory, 'fixture_source', 'right');
    const receiver = admit(live.inventory, 'fixture_receiver', 'left');
    const start = capture(live);
    const payload = { kind: 'liquid.pour', sourceUid: source.uid, receiverUid: receiver.uid } as const;
    expect(isReplayActionPayload(payload)).toBe(true);
    expect(isReplayActionPayload({ ...payload, receiverUid: undefined })).toBe(false);
    const recorder = new InputReplayRecorder(start);
    recorder.queueAction(payload.kind, 'down', 'inventory', { payload });
    recorder.recordTick({
      active: true,
      inputLocked: true,
      intent: {
        forward: 0,
        right: 0,
        jump: false,
        sprint: false,
        walk: false,
        useDominant: false,
        useDominantHeld: false,
        useOff: false,
      },
      yaw: 0,
      pitch: 0,
      walking: false,
      descending: false,
      worldReady: true,
    });
    expect(live.session.pours.pour(source.uid, receiver.uid)).toBeUndefined();
    finish(live.session.queue);
    const bytes = await encodeInputReplay(start, recorder.copyInputs(), formatWorldOptions, capture(live));
    const decoded = await decodeInputReplay(bytes, {
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const replay = createRuntime(decoded.snapshot, false, undefined, { registry });
    const { actions } = decoded.inputs;
    expect(actions).toHaveLength(1);
    expect(actions[0]!.payload).toEqual(payload);
    expect(
      applyReplayActionPayload(actions[0]!.payload!, {
        pour: (from, to) => replay.session.pours.pour(from, to),
      } as ReplayCommandOwners),
    ).toBeUndefined();
    finish(replay.session.queue);
    expect(replay.inventory.snapshotState()).toEqual(live.inventory.snapshotState());
  });
});
