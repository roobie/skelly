import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { decodeSave } from '@skelly/engine/save';
import { runningCraftPresentation } from '@skelly/presentation/internal/ui/craftReadout.ts';
import { contentLookup as lookupSaveContent } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import {
  better,
  fuelled,
  HOG,
  HUM_METRES,
  hog,
  MILL,
  machine,
  machineContent,
  machineSession,
  spare,
} from './fixtures/machineSession.ts';
import { generator } from './powerCableFixture.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

describe('a powered workstation as a crafting station', () => {
  it('counts only while it has power, though the player has not moved', () => {
    const f = machineSession();
    f.press(generator, false);
    expect(f.session.crafting.start(MILL)).toMatchObject({ key: 'machineNoPower' });
    f.press(generator, true);
    expect(f.session.crafting.start(MILL)).toBeUndefined();
  });

  it('says which piece is switched off', () => {
    const f = machineSession();
    f.press(machine, false);
    const { name } = machineContent.furniture.get(machine.type)!;
    expect(f.session.crafting.start(MILL)).toMatchObject({ key: 'machineOff', slots: { piece: name } });
  });

  it('refuses a start the grid cannot carry, taking no inputs and leaving the other consumers powered', () => {
    const f = machineSession();
    f.press(hog, true);
    const others = () =>
      [...f.session.entities.records].filter((entity) => f.session.power!.control(entity)?.supply === 'powered');
    const before = others().map((entity) => entity.uid);
    expect(before).toContain(f.piece(hog).uid);
    const stock = f.sticks();

    expect(f.session.crafting.start(MILL)).toMatchObject({ key: 'machineOverloaded' });

    expect(f.work()).toBeUndefined();
    expect(f.sticks()).toBe(stock);
    expect(others().map((entity) => entity.uid)).toEqual(before);
  });
});

it('reports a powered workstation that is not a consumer or that lends tool qualities', () => {
  const { issues } = buildFixtureRegistry([
    ...baseContentSources(),
    {
      source: 'bad-machine-fixture',
      data: {
        powerDevices: [{ id: HOG, kind: 'switch', priority: 0 }],
        furniture: [
          {
            id: HOG,
            name: HOG,
            size: [1, 1, 1],
            color: '#777777',
            material: 'steel',
            massKg: 80,
            breach: { minimumStrength: 0.1, durability: 100 },
            workstation: { id: HOG, qualities: { sawing: 1 }, workFactorBonus: 0 },
            power: { device: HOG, fuelLitres: 0, enabled: true },
          },
        ],
      },
    },
  ]);

  expect(issues.map(({ message }) => message)).toEqual(
    expect.arrayContaining([
      'a powered workstation draws on a consumer',
      'a powered workstation lends no tool qualities',
    ]),
  );
});

type Session = ReturnType<typeof machineSession>;

/** Runs `gameSeconds` of the world, in frames of `c` simulation seconds as compression `c` steps them. */
const run = (f: Session, gameSeconds: number, c = 1) => {
  f.session.sim.scheduler.advance(gameSeconds / f.session.sim.clock.ratio, c);
};
const started = (f: Session = machineSession()) => {
  const refused = f.session.crafting.start(MILL);
  if (refused !== undefined) {
    throw new Error(`The fixture's job did not start: ${JSON.stringify(refused)}`);
  }
  return f;
};
const elapsed = (f: Session) => f.work()!.work!.elapsed;
const stopped = (f: Session) => f.session.sim.actions.job!.stopped;
const continueWork = (f: Session) => f.session.crafting.act(f.work()!.uid, 'continue');
const demand = (f: Session) => {
  const { id } = f.session.power!.control(f.piece(machine))!;
  return f.session.power!.network.load(id).demand;
};
const planks = (f: Session) => [...f.session.inventory.items()].some(({ item }) => item.type === 'wooden_plank');

describe('a job on a powered workstation', () => {
  it('draws only while the job runs', () => {
    const f = machineSession();
    const idle = demand(f);
    started(f);
    const busy = demand(f);
    expect(busy).toBeGreaterThan(idle);

    run(f, 300);
    f.session.sim.actions.stop();
    expect(demand(f), 'paused').toBe(idle);
    expect(continueWork(f)).toBeUndefined();
    expect(demand(f)).toBe(busy);
    run(f, 3600);
    expect(planks(f)).toBe(true);
    expect(demand(f), 'finished').toBe(idle);

    const cancelled = started(machineSession());
    cancelled.session.sim.actions.cancel();
    expect(demand(cancelled), 'cancelled').toBe(idle);
  });

  it('sped up, is done when its time is up', () => {
    const f = machineSession();
    const { sim } = f.session;
    sim.scheduler.advance(3.1);
    started(f);
    const from = sim.calendar;
    const { duration } = f.work()!.work!;
    for (let frame = 0; frame < 100_000 && !planks(f); frame++) {
      sim.scheduler.advance(1 / 60, 30);
    }
    expect(planks(f)).toBe(true);
    expect(Math.abs(sim.calendar - from - duration)).toBeLessThan(1);
  });

  it('sped up, a restored job whose power failed stops when the uninterrupted one does', async () => {
    const f = started();
    // Leave less than one large step of work, so the step to it is a shortened one.
    run(f, f.work()!.work!.duration - 100, 30);
    f.press(generator, false);
    run(f, 8, 30);
    f.session.inventory.settleMachines();
    expect(stopped(f)).toBe(false);
    const snapshot = f.session.snapshot({ worldId: 'machine-world', characterId: 'miller' });
    const { snapshot: saved } = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => lookupSaveContent(machineContent, ...query),
    });
    const stopTime = (session: Session) => {
      for (let frame = 0; frame < 10_000 && !stopped(session); frame++) {
        session.session.sim.scheduler.advance(1 / 60, 30);
      }
      expect(stopped(session)).toBe(true);
      return session.session.sim.time;
    };
    expect(stopTime(machineSession({ restore: saved }))).toBeCloseTo(stopTime(f), 6);
  });

  it('stops when the power goes, keeps its progress and inputs, and continues only when asked', () => {
    const f = started();
    const loose = f.sticks();
    run(f, 600);
    f.press(generator, false);
    run(f, 600);
    expect(stopped(f)).toBe(true);
    const done = elapsed(f);
    expect(done).toBeGreaterThan(0);
    expect(f.work()!.work!.components.length).toBeGreaterThan(0);
    expect(f.sticks()).toBe(loose);
    expect(continueWork(f)).toMatchObject({ key: 'machineNoPower' });

    f.press(generator, true);
    run(f, 600);
    expect(stopped(f), 'power coming back restarts nothing').toBe(true);
    expect(elapsed(f)).toBe(done);

    expect(continueWork(f)).toBeUndefined();
    run(f, 3600);
    expect(planks(f)).toBe(true);
  });

  it.each(['paused', 'running'] as const)('comes back from a save made while %s', async (state) => {
    const f = started();
    run(f, 600);
    if (state === 'paused') {
      f.session.sim.actions.stop();
    }
    const snapshot = f.session.snapshot({ worldId: 'machine-world', characterId: 'miller' });
    const { snapshot: saved } = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => lookupSaveContent(machineContent, ...query),
    });
    const restored = machineSession({ restore: saved });
    expect(elapsed(restored)).toBe(elapsed(f));
    expect(demand(restored)).toBe(demand(f));
    expect(stopped(restored)).toBe(state === 'paused');

    if (state === 'paused') {
      expect(continueWork(restored)).toBeUndefined();
    }
    run(restored, 3600);
    expect(planks(restored)).toBe(true);
  });

  it('credits an interrupted job with the power served up to the interruption, as a stop does', () => {
    const broken = (interrupt: (f: Session) => void) => {
      const f = started();
      // Frames that end between the power system's ticks.
      for (let frame = 0; frame < 7; frame += 1) {
        f.session.sim.frame(simSeconds(0.13));
      }
      interrupt(f);
      expect(stopped(f)).toBe(true);
      return elapsed(f);
    };
    const stop = broken((f) => f.session.sim.actions.stop());
    const hurt = broken((f) => {
      f.session.sim.hurt(1, 'test');
      f.session.sim.frame(simSeconds(0));
    });
    expect(stop).toBeGreaterThan(0);
    expect(hurt).toBeCloseTo(stop, 6);
  });

  it('gets the same progress from a generator running dry inside a long step as inside short ones', () => {
    const dry = (c: number) => {
      const f = started(machineSession({ content: fuelled(0.25) }));
      run(f, 3600, c);
      expect(stopped(f)).toBe(true);
      return elapsed(f);
    };
    const short = dry(1);
    // A quarter of a litre at a litre an hour is a quarter of an hour's work.
    expect(short).toBeCloseTo(900, 0);
    expect(dry(30)).toBeCloseTo(short, 0);
  });

  it('is the one consumer shed when a load joins the grid', () => {
    const f = started();
    const powered = () =>
      [...f.session.entities.records]
        .filter((entity) => f.session.power!.control(entity)?.supply === 'powered')
        .map((entity) => entity.uid);
    const others = powered().filter((uid) => uid !== f.piece(machine).uid);
    f.press(hog, true);
    run(f, 600);

    expect(stopped(f)).toBe(true);
    expect(new Set(powered())).toEqual(new Set([...others, f.piece(hog).uid]));
  });

  it('hums for the horde only while it works', () => {
    const f = machineSession();
    const heard = () => f.session.power!.sounds().filter(({ radiusMetres }) => radiusMetres === HUM_METRES);
    const generatorHum = heard().length;
    started(f);
    expect(heard().length).toBe(generatorHum + 1);
    f.session.sim.actions.stop();
    expect(heard().length).toBe(generatorHum);
  });

  it('shows a progress bar no further on than the power has taken the work', () => {
    const f = started();
    run(f, 1000, 30);
    const { inventory, sim } = f.session;
    const shown = runningCraftPresentation(inventory, sim.actions.job, {
      simSeconds: sim.time,
      clock: sim.clock,
      compressionActive: true,
    });
    if (shown?.kind !== 'craft') {
      throw new Error('The running job has no progress to show');
    }
    inventory.settleMachines();
    expect(shown.elapsedGameSeconds).toBeLessThanOrEqual(elapsed(f) + 1e-6);
  });

  it('continues on the best of the other machines, as a start would choose', () => {
    // Only its own machine works when the job starts, so the choice is made again at Continue.
    const f = machineSession({ extra: [spare, better] });
    f.press(spare, false);
    f.press(better, false);
    started(f);
    f.press(spare, true);
    f.press(better, true);
    f.press(machine, false);
    run(f, 600);
    expect(stopped(f)).toBe(true);

    expect(continueWork(f)).toBeUndefined();
    const moved = f.work()!.work!;
    expect(moved.kind === 'craft' && moved.machine).toBe(f.piece(better).uid);
  });

  it('continues on another machine in reach when its own has no power, and records it', () => {
    const f = started(machineSession({ extra: [spare] }));
    const own = f.work()!.work!;
    expect(own.kind === 'craft' && own.machine).toBe(f.piece(machine).uid);
    f.press(machine, false);
    run(f, 600);
    expect(stopped(f)).toBe(true);

    expect(continueWork(f)).toBeUndefined();
    const moved = f.work()!.work!;
    expect(moved.kind === 'craft' && moved.machine).toBe(f.piece(spare).uid);
  });
});
