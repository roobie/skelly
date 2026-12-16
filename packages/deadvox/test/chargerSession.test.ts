import { CHARGER_START_PART, POWER_SWITCH_PART } from '@skelly/engine/internal/core/powerInstruments.ts';
import { simTimestamp } from '@skelly/engine/internal/core/time.ts';
import { batteryEnergy, claimed } from '@skelly/engine/inventory';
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
    const runtime = createChargerSession(base, figures, undefined, 50);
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
    const lit = ({ session, entity }: ReturnType<typeof createChargerSession>) => {
      const reading = session.power!.instruments(entity!);
      if (reading?.kind !== 'charger') {
        throw new Error('The charger has no charger reading');
      }
      return reading.charging;
    };
    const advances = (runtime: ReturnType<typeof createChargerSession>, cell: ReturnType<typeof load>) => {
      const before = batteryEnergy(runtime.registry, cell);
      runtime.advance(0.5);
      return batteryEnergy(runtime.registry, cell) > before;
    };
    const interruptions: readonly [string, (runtime: ReturnType<typeof createChargerSession>) => void][] = [
      ['a blackout', (runtime) => runtime.blackout(true)],
      ['the charger switched off', ({ session, entity }) => session.powerControl(entity!.uid, false)],
      [
        'the charger lifted off its wiring',
        ({ session, entity }) => {
          session.liftFurniture(entity!.uid);
          session.placeFurniture([1, 1, -1]);
        },
      ],
      ['the job stopped', ({ session, entity }) => session.chargerControl(entity!.uid, 'stop')],
    ];

    it('is lit exactly while the cell charges, over a run to completion', () => {
      const runtime = createChargerSession(base, figures);
      const cell = load(runtime);
      runtime.advance(0.5);
      expect(lit(runtime)).toBe(true);
      expect(advances(runtime, cell)).toBe(true);
      runtime.advance(20);
      expect(runtime.entity!.charging).toBeUndefined();
      expect(lit(runtime)).toBe(false);
      expect(advances(runtime, cell)).toBe(false);
    });

    it('is dark while the plant sheds the charger, as the cell does not charge', () => {
      const runtime = createChargerSession(base, figures, undefined, 50);
      const cell = load(runtime);
      runtime.advance(0.5);
      expect(runtime.entity!.charging).toBeDefined();
      expect(lit(runtime)).toBe(false);
      expect(advances(runtime, cell)).toBe(false);
    });

    it.each(interruptions)('is dark with %s, as the cell does not charge', (_name, interrupt) => {
      const runtime = createChargerSession(base, figures);
      const cell = load(runtime);
      runtime.advance(0.5);
      interrupt(runtime);
      expect(lit(runtime)).toBe(false);
      expect(advances(runtime, cell)).toBe(false);
    });
  });

  it('works the charger from its rocker and START only, so any other part keeps the ordinary use that opens it', () => {
    const runtime = createChargerSession(base, figures);
    const { power } = runtime.session;
    const { entity } = runtime;
    expect(power!.controlAt(entity!, POWER_SWITCH_PART)).toMatchObject({ enabled: true });
    expect(power!.controlAt(entity!, undefined)).toBeUndefined();
    expect(power!.controlAt(entity!, CHARGER_START_PART)).toBeUndefined();
    expect(power!.startAt(entity!, undefined)).toBeUndefined();
    expect(power!.startAt(entity!, CHARGER_START_PART)).toBe('start');
    load(runtime);
    expect(power!.startAt(entity!, CHARGER_START_PART)).toBe('stop');
  });

  it('saves power and the active cell at the same boundary between scheduled power ticks', () => {
    const runtime = createChargerSession(base, figures);
    const cell = load(runtime);
    runtime.advance(1.5);
    const saved = runtime.snapshot();
    expect(batteryEnergy(runtime.registry, cell)).toBeGreaterThan(0);
    expect(runtime.entity!.charging!.atGameMilliseconds).toBe(saved.world.power!.atGameMilliseconds);
    expect(() => createChargerSession(base, figures, saved)).not.toThrow();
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
    const restored = createChargerSession(base, figures, first);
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
    const restored = createChargerSession(base, figures, saved);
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
    expect(() => createChargerSession(base, figures, runtime.snapshot())).not.toThrow();
  });
});
