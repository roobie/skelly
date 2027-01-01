import type { InteractionTarget } from '@skelly/engine/internal/core/interactionPick.ts';
import { liquidSurfaceLoss } from '@skelly/engine/internal/core/liquidSurfacePick.ts';
import { FILLER_PART } from '@skelly/engine/internal/core/powerInstruments.ts';
import { raycast } from '@skelly/engine/internal/core/raycast.ts';
import type { SitePower } from '@skelly/engine/internal/core/sitePower.ts';
import { simTimestamp } from '@skelly/engine/internal/core/time.ts';
import { type AimedSurface, createPourJobs } from '@skelly/engine/internal/game/pourJobs.ts';
import { selectPrimaryAction } from '@skelly/engine/internal/game/primaryAction.ts';
import { HandlingQueue, Inventory, type Item } from '@skelly/engine/inventory';
import { bindReach } from '@skelly/engine/sim';
import { coreMessage } from '@skelly/engine/text';
import { World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { medium, withBlocks } from './liquidSourceBlockFixture.ts';

const RATE = 4;
const STEP = 2;
/** Two whole steps and half of a third. */
const CAPACITY = 5;
const STEP_SECONDS = STEP / RATE;

/** A vessel accepting `accepts`, holding `initial` of the first of them. */
const vessel = (id: string, accepts = ['fixture_brew'], initial = 0) => ({
  id,
  name: id,
  category: 'tool',
  size: [1, 1],
  weight: 10,
  vessel: {
    capacityMicrolitres: CAPACITY,
    accepts,
    initialContents: initial ? { kind: 'filled', liquid: accepts[0], volumeMicrolitres: initial } : { kind: 'empty' },
    pour: { incrementMicrolitres: STEP, microlitresPerSimSecond: RATE },
  },
});
const items = buildFixtureRegistry([
  {
    source: 'fixture-fill.json',
    data: {
      liquids: [
        { id: 'fixture_brew', name: 'Fixture brew', densityGramsPerMillilitre: 1 },
        { id: 'fixture_oil', name: 'Fixture oil', densityGramsPerMillilitre: 1 },
      ],
      items: [
        vessel('fixture_flask'),
        vessel('fixture_supply', ['fixture_brew'], CAPACITY),
        vessel('fixture_oil_flask', ['fixture_oil']),
        vessel('fixture_both', ['fixture_oil', 'fixture_brew'], 1),
        // A vessel that also opens tins, and a tin for it to open.
        { ...vessel('fixture_opener'), tool: { qualities: { opening: 1 } } },
        {
          id: 'fixture_tin',
          name: 'fixture_tin',
          category: 'tool',
          size: [1, 1],
          weight: 10,
          unpack: { item: 'fixture_flask', count: 1, simSeconds: 1, qualities: { opening: 1 } },
        },
      ],
    },
  },
]);
const terrain = withBlocks([medium('fixture_pool', { collectsLiquid: 'fixture_brew' })]);
const issues = [...items.issues, ...terrain.issues];
if (issues.length > 0) {
  throw new Error(JSON.stringify(issues));
}
const base = baseRegistry();
/** A vessel that is also a melee weapon, with a base weapon's authored blow. */
const blade = {
  ...items.registry.items.get('fixture_flask')!,
  id: 'fixture_blade',
  weapon: [...base.items.values()].find((def) => def.weapon?.melee)!.weapon,
};
const registry = {
  ...base,
  items: new Map([...base.items, ...items.registry.items, [blade.id, blade]]),
  liquids: new Map([...base.liquids, ...items.registry.liquids]),
};
const POOL = terrain.registry.blockIds.get('fixture_pool')!;
const SURFACE: AimedSurface = {
  cell: [1, 0, 0],
  block: 'fixture_pool',
  liquid: 'fixture_brew',
  point: [1.5, 1, 0.5],
  yaw: 0,
  pitch: 0,
};
const LOST = 'fixture: the pool is lost';

const volume = (item: Item) => (item.liquidContents?.kind === 'filled' ? item.liquidContents.volumeMicrolitres : 0);

const fixture = (power?: SitePower) => {
  const inventory = new Inventory(registry);
  const queue = new HandlingQueue(inventory);
  const world = new World();
  world.setBlock(...SURFACE.cell, POOL);
  const body = { refusal: undefined as string | undefined };
  const jobs = createPourJobs({
    inventory,
    power,
    reach: bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [0, 0, 0],
      blockSize: 1,
      clock: BASE_CLOCK,
    }),
    now: () => simTimestamp(0),
    bodyRefusal: () => body.refusal,
    handRefusal: () => undefined,
    terrain: {
      aim: () => SURFACE,
      refusal: (surface) => {
        const loss = liquidSurfaceLoss(surface, {
          origin: [0.5, 2.5, 0.5],
          maxDistance: 5,
          blocks: terrain.registry.blocks,
          blockAt: (x, y, z) => world.getBlock(x, y, z),
          obstructionAlong: (origin, direction, maxDistance) =>
            raycast(origin, direction, maxDistance, () => false)?.distance,
        });
        return loss && LOST;
      },
    },
  });
  jobs.bind(queue);
  const hold = (type: string, side: 'left' | 'right' = 'right', condition = 1) => {
    const item = inventory.create(type, 1, condition);
    if (!inventory.add(item, { kind: 'hand', side })) {
      throw new Error('Fixture admission failed');
    }
    return item;
  };
  /** Lets queued time pass, answering the refusals. */
  const pass = (simSeconds: number) => queue.tick(simSeconds).failed.map(({ reason }) => reason);
  return { inventory, queue, world, body, jobs, hold, pass, press: () => jobs.pressFill('right', SURFACE) };
};
/** A fill with one step finished and half of the next behind it. */
const midFill = () => {
  const f = fixture();
  const flask = f.hold('fixture_flask');
  const refusal = f.press();
  f.pass(1.5 * STEP_SECONDS);
  if (refusal !== undefined || volume(flask) !== STEP) {
    throw new Error(`Fixture fill did not get half way through its second step: ${refusal}`);
  }
  return { ...f, flask };
};

describe('filling a held vessel from the terrain', () => {
  it('takes a step at a time, a shorter last one, and stops quietly when full', () => {
    const f = fixture();
    const flask = f.hold('fixture_flask');
    expect(f.press()).toBeUndefined();
    const seen = [volume(flask)];
    for (const duration of [STEP_SECONDS, STEP_SECONDS, STEP_SECONDS / 2]) {
      expect(f.queue.jobs[0]!.duration).toBe(duration);
      expect(f.pass(duration)).toEqual([]);
      seen.push(volume(flask));
    }
    expect(seen).toEqual([0, STEP, 2 * STEP, CAPACITY]);
    expect(f.queue.busy).toBe(false);
  });

  it('gauges the whole fill across its steps', () => {
    const { queue, jobs } = midFill();
    expect(jobs.progress(queue.jobs[0]!)).toEqual({
      elapsedSimSeconds: 1.5 * STEP_SECONDS,
      durationSimSeconds: CAPACITY / RATE,
    });
  });

  it('keeps only the finished steps when the hand lets go in the middle of one', () => {
    const { flask, queue, jobs, pass } = midFill();
    jobs.releaseUnheld(() => false);
    pass(10);
    expect(queue.busy).toBe(false);
    expect(volume(flask)).toBe(STEP);
  });

  it('ends once the vessel has left the hand, with the use still held', () => {
    const { flask, inventory, queue, jobs } = midFill();
    expect(inventory.move(flask, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    jobs.releaseUnheld(() => true);
    expect(queue.busy).toBe(false);
    expect(volume(flask)).toBe(STEP);
  });

  it('gives a vessel of the same type that replaced the pinned one nothing', () => {
    const { flask, inventory, pass, hold } = midFill();
    expect(inventory.move(flask, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    const twin = hold('fixture_flask');
    expect(pass(10)).toEqual([coreMessage(registry, 'gone')]);
    expect([volume(flask), volume(twin)]).toEqual([STEP, 0]);
  });

  it.each([
    ['the pool is drained', (f: ReturnType<typeof fixture>) => f.world.setBlock(...SURFACE.cell, 0), LOST],
    ['the body can no longer act', (f: ReturnType<typeof fixture>) => Object.assign(f.body, { refusal: 'out' }), 'out'],
  ])('commits nothing of the running step once %s', (_, change, reason) => {
    const f = midFill();
    change(f);
    expect(f.pass(10)).toEqual([reason]);
    expect(volume(f.flask)).toBe(STEP);
    expect(f.queue.busy).toBe(false);
  });

  it('takes less than it timed when room shrank during the step', () => {
    const { flask, inventory, pass, hold } = midFill();
    const supply = hold('fixture_supply', 'left');
    expect(inventory.transferLiquid(supply.uid, flask.uid, CAPACITY - STEP - 1).ok).toBe(true);
    expect(pass(STEP_SECONDS)).toEqual([]);
    expect([volume(flask), volume(supply)]).toEqual([CAPACITY, STEP + 1]);
  });

  it('takes no more than it timed when room grew during the step', () => {
    const { flask, inventory, pass, queue } = midFill();
    pass(STEP_SECONDS / 2);
    // The short last step is under way.
    expect(queue.jobs[0]!.duration).toBe(STEP_SECONDS / 2);
    expect(inventory.drawLiquids([{ uid: flask.uid, liquid: 'fixture_brew', volumeMicrolitres: STEP }]).ok).toBe(true);
    pass(queue.jobs[0]!.duration - queue.jobs[0]!.elapsed);
    expect(volume(flask)).toBe(2 * STEP - STEP + (CAPACITY - 2 * STEP));
  });

  it.each([
    ['is full', 'fixture_supply', 'liquidReceiverFull'],
    ['holds another liquid', 'fixture_both', 'liquidMixed'],
    ['does not take this liquid', 'fixture_oil_flask', 'liquidWrongKind'],
    ['is broken', 'fixture_flask', 'broken'],
  ] as const)('refuses, writing and queueing nothing, a vessel that %s', (_, type, message) => {
    const f = fixture();
    f.hold(type, 'right', message === 'broken' ? 0 : 1);
    const before = f.inventory.snapshotState();
    expect(f.press()).toBe(coreMessage(registry, message, { liquid: 'fixture brew' }));
    expect(f.queue.busy).toBe(false);
    expect(f.inventory.snapshotState()).toEqual(before);
  });

  it('leaves the press to a broken melee vessel, though no use of it remains', () => {
    const f = fixture();
    f.hold('fixture_blade', 'right', 0);
    expect(selectPrimaryAction(f.inventory, 'right').kind).toBe('none');
    expect(f.jobs.fillAdmission('right', SURFACE)).toBeUndefined();
    expect(f.press()).toBeUndefined();
    expect(f.queue.busy).toBe(false);
  });

  it('answers for an aimed filler before the water behind it, its refusal included', () => {
    const tank = { capacityMicrolitres: CAPACITY, accepts: ['fixture_brew'], contents: { kind: 'empty' as const } };
    const f = fixture({ tank: () => tank } as unknown as SitePower);
    const entity = f.inventory.furnish({ type: 'fuel_generator', pos: [1, 0, 1], size: [1, 1, 1], facing: 'n' })!;
    const filler: InteractionTarget = { kind: 'furniture', entity, part: FILLER_PART, distanceBlocks: 1 };
    f.hold('fixture_flask');
    // The flask is empty, so the filler refuses; the press must not move on to the pool.
    expect(f.jobs.handLiquid('right', filler)).toMatchObject({ kind: 'pour', refusal: expect.any(String) });
    expect(f.jobs.handLiquid('right', undefined)).toMatchObject({ kind: 'fill', refusal: undefined });
  });

  it('leaves the press to the paired action of a vessel that would otherwise fill', () => {
    const f = fixture();
    f.hold('fixture_opener');
    expect(f.jobs.fillAdmission('right', SURFACE)).toEqual({ refusal: undefined });
    f.hold('fixture_tin', 'left');
    expect(f.jobs.fillAdmission('right', SURFACE)).toBeUndefined();
    expect(f.press()).toBeUndefined();
    expect(f.queue.busy).toBe(false);
  });
});
