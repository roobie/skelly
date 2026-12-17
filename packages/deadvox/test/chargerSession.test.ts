import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { pickFurnitureHit } from '@skelly/engine/internal/core/furniturePick.ts';
import {
  CHARGER_START_PART,
  chargerStartBoxes,
  POWER_SWITCH_PART,
  powerSwitchBoxes,
  type WorldBox,
} from '@skelly/engine/internal/core/powerInstruments.ts';
import type { FurnitureDef } from '@skelly/engine/internal/core/schema.ts';
import { simTimestamp } from '@skelly/engine/internal/core/time.ts';
import { batteryCharge, batteryEnergy, claimed } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { chargerPanel } from '@skelly/presentation/internal/ui/chargerPanel.ts';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { createChargerSession } from './fixtures/chargerSession.ts';

const base = baseRegistry();
const figures = stackActorFigureFiles(base);
const load = (runtime: ReturnType<typeof createChargerSession>) => {
  const { session, entity, batteryType } = runtime;
  const cell = session.inventory.create(batteryType);
  cell.charges = 0;
  if (!session.inventory.add(cell, { kind: 'hand', side: 'right' })) {
    throw new Error('Could not hold fixture cell');
  }
  const moved = session.inventory.move(cell, { kind: 'furniture', entity: entity!, pocket: 0 });
  if (!moved.ok) {
    throw new Error(moved.reason);
  }
  const refusal = session.chargerControl(entity!.uid, 'start');
  if (refusal) {
    throw new Error(refusal);
  }
  return cell;
};

describe('placed charger session', () => {
  const { consumerSupply, charger } = claimed(base.ui, 'interface')!.screenText;

  it('offers only Collect for a detached view of a pocket holding a non-cell, instead of throwing', () => {
    const { session, entity } = createChargerSession(base, figures);
    const stray = session.inventory.create('rag');
    // A detached copy: the live session never holds this state, only a view built from a malformed input does.
    const malformed = { ...entity!, pockets: [[{ item: stray, x: 0, y: 0, rotated: false }]] };
    const panel = chargerPanel(malformed, session.power, session.reach())!;
    expect(panel.actions.map(({ payload }) => payload.kind)).toEqual(['inventory.to-hands']);
  });

  it('admits only one rechargeable cell to the pocket', () => {
    const { session, entity, batteryType } = createChargerSession(base, figures);
    const into = { kind: 'furniture' as const, entity: entity!, pocket: 0 };
    const rag = session.inventory.create('rag');
    expect(session.inventory.add(rag, { kind: 'hand', side: 'left' })).toBe(true);
    expect(session.inventory.move(rag, into).ok).toBe(false);
    const cells = session.inventory.create(batteryType, 2);
    expect(session.inventory.add(cells, { kind: 'hand', side: 'right' })).toBe(true);
    expect(session.inventory.move(cells, into, 2).ok).toBe(false);
    expect(session.inventory.move(cells, into, 1).ok).toBe(true);
  });

  it('distinguishes a shed job from a blackout without hiding remaining work or Stop', () => {
    const runtime = createChargerSession(base, figures, { outputWatts: 50 });
    load(runtime);
    const { session, entity } = runtime;
    expect(session.power!.control(entity!)).toMatchObject({ enabled: true, supply: 'overloaded' });
    const panel = chargerPanel(entity!, session.power, session.reach())!;
    expect(panel.actions[0]!.payload.kind).toBe('charger.stop');
    expect(panel.remaining).toBeTruthy();
    expect(panel.status).toBe(consumerSupply.overloaded);
  });

  it('explains missing wiring after moving a charging cell, before and after an explicit restart', () => {
    const runtime = createChargerSession(base, figures);
    const { session, entity, registry } = runtime;
    const cell = load(runtime);
    runtime.advance(0.5);
    expect(session.liftFurniture(entity!.uid)).toBeUndefined();
    const partial = batteryEnergy(registry, cell);
    expect(partial).toBeGreaterThan(0);
    expect(session.placeFurniture([1, 1, -1])).toBeUndefined();
    expect(entity!.charging).toBeUndefined();
    expect(entity!.pockets!.flat().map(({ item }) => item)).toContain(cell);
    expect(batteryEnergy(registry, cell)).toBe(partial);
    expect(session.power!.control(entity!)).toMatchObject({ enabled: true, supply: 'unwired' });
    const panel = () => chargerPanel(entity!, session.power, session.reach())!;
    expect(panel().actions[0]!.payload.kind).toBe('charger.start');
    expect(panel().status).toBe(consumerSupply.unwired);
    expect(session.chargerControl(entity!.uid, 'start')).toBeUndefined();
    expect(panel().status).toBe(consumerSupply.unwired);
    expect(session.powerControl(entity!.uid, false)).toBeUndefined();
    expect(panel().status).toBe(consumerSupply.off);
    expect(session.powerControl(entity!.uid, true)).toBeUndefined();
    expect(panel().status).toBe(consumerSupply.unwired);
    expect(panel().actions[0]!.payload.kind).toBe('charger.stop');
  });

  describe('CHARGE lamp', () => {
    type Runtime = ReturnType<typeof createChargerSession>;
    /**
     * What the lamp shows and the plant lights: the reading's lamp and the count of lit lights. The fixture's supply has
     * no lamp, so every light the plant shows is the charger's own CHARGE lamp.
     */
    const lamp = ({ session, entity }: Runtime) => {
      const reading = session.power!.instruments(entity!);
      if (reading?.kind !== 'charger') {
        throw new Error('The charger has no charger reading');
      }
      return { lit: reading.charging, lights: session.power!.lights().length };
    };
    const advances = (runtime: Runtime, cell: ReturnType<typeof load>) => {
      const before = batteryEnergy(runtime.registry, cell);
      runtime.advance(0.5);
      return batteryEnergy(runtime.registry, cell) > before;
    };
    /** A refusal where the setup must succeed is a broken precondition, not a result. */
    const must = (refusal: string | undefined) => {
      if (refusal) {
        throw new Error(refusal);
      }
    };
    /** A job charging with its lamp lit, ready to be interrupted. */
    const charging = () => {
      const runtime = createChargerSession(base, figures);
      const cell = load(runtime);
      runtime.advance(0.5);
      if (!(runtime.entity!.charging && lamp(runtime).lit && advances(runtime, cell))) {
        throw new Error('The charger must be charging before it is interrupted');
      }
      return { runtime, cell };
    };
    // What each interruption leaves behind: a blackout and a switch-off keep the job pending, only Stop ends it.
    const interruptions: readonly [string, (runtime: Runtime) => void, { job: boolean; supply: string }][] = [
      ['a blackout', (runtime) => runtime.blackout(true), { job: true, supply: 'noSupply' }],
      [
        'the charger switched off',
        ({ session, entity }) => must(session.powerControl(entity!.uid, false)),
        { job: true, supply: 'off' },
      ],
      [
        'the job stopped',
        ({ session, entity }) => must(session.chargerControl(entity!.uid, 'stop')),
        { job: false, supply: 'idle' },
      ],
    ];

    it('is lit until the cell fills and dark in the very frame it does', () => {
      const { runtime, cell } = charging();
      const full = () => {
        const { energy, capacity } = batteryCharge(runtime.registry, cell)!;
        return energy >= capacity;
      };
      const frames: { full: boolean; jobSet: boolean; lit: boolean; lights: number }[] = [];
      for (let frame = 0; runtime.entity!.charging && frame < 6000; frame += 1) {
        runtime.advance(1 / 60);
        frames.push({ full: full(), jobSet: runtime.entity!.charging !== undefined, ...lamp(runtime) });
      }
      const filled = frames.findIndex(({ full: isFull }) => isFull);
      expect(filled, 'the cell fills within the run').toBeGreaterThan(0);
      expect(frames.slice(0, filled).every(({ jobSet, lit, lights }) => jobSet && lit && lights === 1)).toBe(true);
      expect(frames[filled]).toEqual({ full: true, jobSet: false, lit: false, lights: 0 });
      expect(advances(runtime, cell)).toBe(false);
    });

    it('is dark while the plant sheds the charger, as the cell does not charge', () => {
      const runtime = createChargerSession(base, figures, { outputWatts: 50 });
      const cell = load(runtime);
      runtime.advance(0.5);
      expect(runtime.entity!.charging).toBeDefined();
      expect(runtime.session.power!.control(runtime.entity!)).toMatchObject({ enabled: true, supply: 'overloaded' });
      expect(lamp(runtime)).toEqual({ lit: false, lights: 0 });
      expect(advances(runtime, cell)).toBe(false);
    });

    it.each(interruptions)('is dark with %s, as the cell does not charge', (_name, interrupt, left) => {
      const { runtime, cell } = charging();
      interrupt(runtime);
      runtime.advance(0.1);
      expect(runtime.entity!.charging !== undefined, 'whether the job is still set').toBe(left.job);
      expect(runtime.session.power!.control(runtime.entity!)!.supply).toBe(left.supply);
      expect(lamp(runtime)).toEqual({ lit: false, lights: 0 });
      expect(advances(runtime, cell)).toBe(false);
    });

    it('is dark for a job pending on a charger set down off its wiring', () => {
      const { runtime, cell } = charging();
      const { session, entity } = runtime;
      must(session.liftFurniture(entity!.uid));
      must(session.placeFurniture([1, 1, -1]));
      expect(entity!.charging, 'lifting stops the job').toBeUndefined();
      expect(session.chargerControl(entity!.uid, 'start')).toBeUndefined();
      runtime.advance(0.1);
      expect(entity!.charging, 'the job is pending, not stopped').toBeDefined();
      expect(session.power!.control(entity!)).toMatchObject({ enabled: true, supply: 'unwired' });
      expect(lamp(runtime)).toEqual({ lit: false, lights: 0 });
      expect(advances(runtime, cell)).toBe(false);
    });
  });

  describe('a charger found charging', () => {
    // A column arrives anywhere in view, so the charger stands well beyond the player's reach unless the test walks up.
    const beyondReach: Vec3 = [12, 1, 0];
    const besidePlayer: Vec3 = [1, 1, 0];
    const arrival = (at: Vec3, restore?: ReturnType<ReturnType<typeof createChargerSession>['snapshot']>) =>
      createChargerSession(base, figures, { found: true, at, ...(restore ? { restore } : {}) });
    const furnished = ({ session }: ReturnType<typeof createChargerSession>) =>
      [...session.entities.records].find((entry) => base.furniture.get(entry.type)?.charger)!;

    it('charges from the moment its column arrives, with no player at it', () => {
      const runtime = arrival(beyondReach);
      const entity = furnished(runtime);
      expect(runtime.session.inventory.canReachEntity(entity), 'the player cannot reach it').toBe(false);
      expect(entity.charging).toBeDefined();
      expect(runtime.session.power!.instruments(entity)).toMatchObject({ kind: 'charger', job: true, wired: true });
      runtime.advance(0.5);
      expect(runtime.session.power!.instruments(entity)).toMatchObject({ charging: true });
    });

    it('stays stopped once the player stopped it, through a save and the same column arriving again', () => {
      const runtime = arrival(besidePlayer);
      const entity = furnished(runtime);
      expect(runtime.session.chargerControl(entity.uid, 'stop')).toBeUndefined();
      const restored = arrival(besidePlayer, runtime.snapshot());
      const again = furnished(restored);
      restored.session.onColumn(0, 0, {
        furnitureIn: () => {
          throw new Error('A column the save already rolled is furnished once');
        },
        lootPointsIn: () => [],
        supplySourcesIn: () => [],
        actorsIn: () => [],
      });
      expect(again.charging).toBeUndefined();
      restored.advance(0.5);
      expect(restored.session.power!.instruments(again)).toMatchObject({ charging: false, job: false });
    });
  });

  describe('working it from the world', () => {
    type Runtime = ReturnType<typeof createChargerSession>;
    const pick = (
      { session, entity }: Runtime,
      boxes: (piece: NonNullable<Runtime['entity']>, def: FurnitureDef) => WorldBox[],
      from: 'above' | 'below',
    ) => {
      const [box] = boxes(entity!, session.entities.defOf(entity!));
      const centre = box!.min.map((value, axis) => (value + box!.max[axis]!) / 2) as Vec3;
      const away = from === 'above' ? 2 : -0.5;
      const aim = from === 'above' ? -1 : 1;
      return pickFurnitureHit({
        entities: session.entities,
        origin: [centre[0], centre[1] + away, centre[2]],
        direction: [0, aim, 0],
        maxDistance: 4,
        blockSize: 0.5,
        isSolid: () => false,
      });
    };

    it('works the rocker and START where they are aimed at, and opens the body for anything else', () => {
      const runtime = createChargerSession(base, figures, { searched: false });
      const { session, entity } = runtime;
      const { power } = session;
      const aimedAtRocker = pick(runtime, powerSwitchBoxes, 'above');
      const aimedAtStart = pick(runtime, chargerStartBoxes, 'above');
      expect(aimedAtRocker).toMatchObject({ entity, part: POWER_SWITCH_PART });
      expect(aimedAtStart).toMatchObject({ entity, part: CHARGER_START_PART });
      // The same aim through the body is hidden by the casing, so it is the ordinary use that opens the piece.
      const throughBody = pick(runtime, powerSwitchBoxes, 'below');
      expect(throughBody?.entity).toBe(entity);
      expect(throughBody?.part).toBeUndefined();
      expect(power!.controlAt(entity!, throughBody?.part)).toBeUndefined();
      expect(power!.startAt(entity!, throughBody?.part)).toBeUndefined();
      expect(entity!.searched).toBeFalsy();
      expect(session.search(entity!)).toBeUndefined();
      runtime.advance(5);
      expect(entity!.searched).toBe(true);

      expect(power!.controlAt(entity!, aimedAtRocker!.part)).toMatchObject({ enabled: true });
      expect(session.powerControl(entity!.uid, false)).toBeUndefined();
      expect(power!.control(entity!)).toMatchObject({ enabled: false });
      expect(power!.controlAt(entity!, aimedAtStart!.part)).toBeUndefined();
    });

    it('hides a control from the same ray once a loaded cell stands over it', () => {
      const runtime = createChargerSession(base, figures);
      const { session, entity, batteryType } = runtime;
      const def = session.entities.defOf(entity!) as { stockAppearance: FurnitureDef['stockAppearance'] };
      expect(pick(runtime, powerSwitchBoxes, 'above')?.part, 'an empty cradle shows the rocker').toBe(
        POWER_SWITCH_PART,
      );
      // A tall cell standing over the rocker: the box the rocker fills, a block higher.
      const [rocker] = powerSwitchBoxes(entity!, session.entities.defOf(entity!));
      const over = {
        position: rocker!.min.map((value, axis) => value - entity!.pos[axis]!),
        size: rocker!.max.map((value, axis) => value - rocker!.min[axis]! + (axis === 1 ? 1 : 0)),
      };
      const look = def.stockAppearance!;
      def.stockAppearance = {
        ...look,
        steps: look.steps.map((step, index) =>
          index === look.steps.length - 1 ? { ...step, shape: [...step.shape!, over as never] } : step,
        ),
      };
      const cell = session.inventory.create(batteryType);
      cell.charges = 0;
      expect(session.inventory.add(cell, { kind: 'hand', side: 'right' })).toBe(true);
      expect(session.inventory.move(cell, { kind: 'furniture', entity: entity!, pocket: 0 }).ok).toBe(true);
      const loaded = pick(runtime, powerSwitchBoxes, 'above');
      expect(loaded?.entity, 'the ray meets the piece').toBe(entity);
      expect(loaded?.part, 'but not the rocker the cell stands over').toBeUndefined();
    });

    it('presses START only while it can do something, and stops a running job, with a loaded cell clear of both controls', () => {
      const runtime = createChargerSession(base, figures);
      const { session, entity, batteryType, registry } = runtime;
      const { power } = session;
      expect(power!.startAt(entity!, CHARGER_START_PART), 'an empty cradle').toBeUndefined();
      expect(session.chargerControl(entity!.uid, 'start')).toBe(coreMessage(registry, 'chargerEmpty'));

      const cell = session.inventory.create(batteryType);
      cell.charges = 0;
      expect(session.inventory.add(cell, { kind: 'hand', side: 'right' })).toBe(true);
      expect(session.inventory.move(cell, { kind: 'furniture', entity: entity!, pocket: 0 }).ok).toBe(true);
      expect(power!.startAt(entity!, CHARGER_START_PART)).toBe('start');
      // A loaded cell does not hide either control from a ray.
      expect(pick(runtime, powerSwitchBoxes, 'above')?.part).toBe(POWER_SWITCH_PART);
      expect(pick(runtime, chargerStartBoxes, 'above')?.part).toBe(CHARGER_START_PART);
      expect(session.chargerControl(entity!.uid, 'start')).toBeUndefined();
      expect(power!.startAt(entity!, CHARGER_START_PART)).toBe('stop');
      expect(session.chargerControl(entity!.uid, 'stop')).toBeUndefined();
      expect(entity!.charging).toBeUndefined();
      expect(power!.startAt(entity!, CHARGER_START_PART)).toBe('start');
    });

    it('offers no START for a full cell and refuses it as full, not as the wrong battery', () => {
      const runtime = createChargerSession(base, figures);
      const { session, entity, batteryType, registry } = runtime;
      const full = session.inventory.create(batteryType);
      full.batteryMicrojoules = 9_000_000_000;
      expect(session.inventory.add(full, { kind: 'hand', side: 'right' })).toBe(true);
      expect(session.inventory.move(full, { kind: 'furniture', entity: entity!, pocket: 0 }).ok).toBe(true);
      expect(session.power!.startAt(entity!, CHARGER_START_PART)).toBeUndefined();
      expect(session.chargerControl(entity!.uid, 'start')).toBe(coreMessage(registry, 'batteryFull'));
      expect(entity!.charging).toBeUndefined();
    });

    it('refuses a cell the charger does not take and sets no job', () => {
      const runtime = createChargerSession(base, figures);
      const { session, entity, registry } = runtime;
      const id = session.power!.chargerId(entity!)!;
      const stray = session.inventory.create('rag');
      expect(session.inventory.add(stray, { kind: 'hand', side: 'right' })).toBe(true);
      expect(session.power!.chargers!.start(simTimestamp(session.sim.time), id, stray)).toEqual({
        ok: false,
        reason: coreMessage(registry, 'wrongBattery'),
      });
      expect(entity!.charging).toBeUndefined();
    });
  });

  it('saves power and the active cell at the same boundary between scheduled power ticks', () => {
    const runtime = createChargerSession(base, figures);
    const cell = load(runtime);
    runtime.advance(1.5);
    const saved = runtime.snapshot();
    expect(batteryEnergy(runtime.registry, cell)).toBeGreaterThan(0);
    expect(runtime.entity!.charging!.atGameMilliseconds).toBe(saved.world.power!.atGameMilliseconds);
    expect(() => createChargerSession(base, figures, { restore: saved })).not.toThrow();
  });
  it('takes a snapshot between power ticks without moving the network, and a restore continues as the uninterrupted run', () => {
    const uninterrupted = createChargerSession(base, figures);
    const saving = createChargerSession(base, figures);
    for (const runtime of [uninterrupted, saving]) {
      load(runtime);
      runtime.advance(0.5);
    }
    const { network } = saving.session.power!;
    const before = network.snapshot();
    const first = saving.snapshot();
    expect(network.snapshot()).toEqual(before);
    expect(first.world.power).toEqual(saving.session.power!.snapshot());
    expect(saving.snapshot()).toEqual(first);
    const restored = createChargerSession(base, figures, { restore: first });
    for (const runtime of [uninterrupted, saving, restored]) {
      runtime.advance(2);
    }
    const expected = uninterrupted.snapshot();
    expect(saving.snapshot()).toEqual(expected);
    expect(restored.snapshot()).toEqual(expected);
  });
  it('keeps charging while hands and movement work, saves a blackout, resumes and collects the same cell once', () => {
    const runtime = createChargerSession(base, figures);
    const { session, entity } = runtime;
    const cell = load(runtime);
    const rag = session.inventory.create('rag');
    expect(session.inventory.add(rag, { kind: 'hand', side: 'right' })).toBe(true);
    runtime.advance(0.5);
    runtime.blackout(true);
    const partial = batteryEnergy(runtime.registry, cell);
    expect(partial).toBeGreaterThan(0);
    runtime.move(1);
    const before = [...session.body.pos];
    runtime.advance(0.5);
    expect(session.body.pos).not.toEqual(before);
    expect(session.inventory.hands.right).toBe(rag);
    expect(batteryEnergy(runtime.registry, cell)).toBe(partial);
    const saved = runtime.snapshot();
    const restored = createChargerSession(base, figures, { restore: saved });
    expect(restored.entity!.uid).toBe(entity!.uid);
    const restoredCell = restored.session.inventory.itemByUid(cell.uid)!;
    expect(batteryEnergy(restored.registry, restoredCell)).toBe(partial);
    const panel = () => chargerPanel(restored.entity!, restored.session.power, restored.session.reach())!;
    expect(panel().actions[0]!.payload.kind).toBe('charger.stop');
    expect(panel().status).toBe(consumerSupply.noSupply);
    restored.move(-1);
    restored.advance(0.5);
    restored.move(0);
    restored.blackout(false);
    restored.advance(20);
    expect(restored.entity!.charging).toBeUndefined();
    expect(panel().status).toBe(charger.ready);
    expect(batteryEnergy(restored.registry, restoredCell)).toBe(9_000_000_000);
    const id = restored.session.power!.chargerId(restored.entity!)!;
    const target = { kind: 'hand' as const, side: 'left' as const };
    expect(
      restored.session.power!.chargers!.collect(simTimestamp(restored.session.sim.time), id, target),
    ).toMatchObject({ ok: true });
    expect(restored.session.power!.chargers!.collect(simTimestamp(restored.session.sim.time), id, target).ok).toBe(
      false,
    );
    expect(restored.session.inventory.itemByUid(cell.uid)).toBe(restoredCell);
  });

  it('refuses an unreachable cell and returns partial charge on stop through ordinary handling', () => {
    const runtime = createChargerSession(base, figures);
    const { session, entity } = runtime;
    const far = session.inventory.create(runtime.batteryType);
    far.charges = 0;
    expect(session.inventory.add(far, { kind: 'pile', pos: [100, 1, 100] })).toBe(true);
    const id = session.power!.chargerId(entity!)!;
    expect(session.power!.chargers!.start(simTimestamp(0), id, far).ok).toBe(false);
    const cell = load(runtime);
    runtime.advance(0.5);
    expect(session.chargerControl(entity!.uid, 'stop')).toBeUndefined();
    const energy = batteryEnergy(runtime.registry, cell);
    expect(energy).toBeGreaterThan(0);
    const queued = session.queue.enqueue(cell, { kind: 'hand', side: 'right' });
    expect(queued.ok).toBe(true);
    runtime.advance(2);
    expect(session.inventory.hands.right).toBe(cell);
    expect(batteryEnergy(runtime.registry, cell)).toBe(energy);
  });

  it('settles before destruction and drops the owned cell without a live endpoint or reservation', () => {
    const runtime = createChargerSession(base, figures);
    const { session, entity } = runtime;
    const cell = load(runtime);
    runtime.advance(0.5);
    expect(session.bashFurniture(entity, { strength: 100, kind: 'blunt' })).toBe('ruined');
    expect(session.entities.byUid(entity!.uid)).toBeUndefined();
    expect(session.power!.chargerId(entity!)).toBeUndefined();
    expect(session.inventory.itemByUid(cell.uid)).toBe(cell);
    expect(entity!.charging).toBeUndefined();
    expect(() => createChargerSession(base, figures, { restore: runtime.snapshot() })).not.toThrow();
  });
});
