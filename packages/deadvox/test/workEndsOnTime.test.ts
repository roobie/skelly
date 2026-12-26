// Work shown as N game minutes must move the clock N game minutes to its effect, however fast time runs.
import { advanceLiveFrame } from '@skelly/engine/internal/game/frameDriver.ts';
import { realSeconds } from '@skelly/engine/sim';
import type { ActionRefusal } from '@skelly/engine/text';
import { describe, expect, it } from 'vitest';
import { Simulation } from './simulationFixture.ts';

const CAPS = { wait: 30, rest: 30, sleep: 30, craft: 30, reading: 30, treatment: 30 };
/** Where work starts, so it begins between two of the large steps. */
const LEAD_SIM_SECONDS = 3.1;
const BOUND_GAME_SECONDS = 1;

const make = () => {
  const sim = new Simulation({ seed: 1, compressionCaps: CAPS });
  sim.scheduler.advance(LEAD_SIM_SECONDS);
  return sim;
};

/** Runs live frames until `ended` says when the effect happened, and returns the game seconds since now. */
const gameSecondsToEffect = (sim: Simulation, ended: () => number | undefined): number => {
  const from = sim.calendar;
  for (let frame = 0; frame < 20_000 && ended() === undefined; frame++) {
    advanceLiveFrame(sim, realSeconds(1 / 60));
  }
  return ended()! - from;
};

interface Work {
  readonly kind: string;
  /** Starts the work; `shown` is the game seconds it is shown as taking. */
  readonly start: (sim: Simulation, effect: () => void) => { refusal: ActionRefusal | undefined; shown: number };
}

const treatment = (seconds: number): Work => ({
  kind: `treatment of ${seconds} s`,
  start: (sim, effect) => {
    sim.actions.treatment = {
      validate: () => undefined,
      finish: () => {
        effect();
        return true;
      },
    };
    return { refusal: sim.actions.beginTreatment('torso', 1, 'rag', seconds), shown: seconds * sim.clock.ratio };
  },
});

const WORK: readonly Work[] = [
  treatment(100.3),
  treatment(12.7),
  {
    kind: 'reading',
    start: (sim, effect) => {
      sim.actions.reading = { owns: () => true, validate: () => undefined, duration: () => 1003, finish: effect };
      return { refusal: sim.actions.beginReading(1), shown: 1003 };
    },
  },
  {
    kind: 'forcing',
    start: (sim, effect) => {
      sim.actions.forcing = {
        validate: () => undefined,
        strike: () => undefined,
        finish: () => {
          effect();
          return undefined as string | undefined;
        },
      };
      const times = { method: 'fixture', durationSimSeconds: 10.4, strikeIntervalSimSeconds: 3 };
      return { refusal: sim.actions.beginForcing(7, 11, times), shown: 10.4 * sim.clock.ratio };
    },
  },
  {
    kind: 'cutting',
    start: (sim, effect) => {
      let left = 3;
      sim.actions.cutting = {
        validate: () => undefined,
        strikesLeft: () => left,
        strike: () => {
          left -= 1;
          if (left > 0) {
            return 'going';
          }
          effect();
          return 'cut';
        },
      };
      return { refusal: sim.actions.beginCutting([0, 0, 0], 11, 4.3), shown: 3 * 4.3 * sim.clock.ratio };
    },
  },
];

const restUntilAlarm = (sim: Simulation, gameSeconds: number) => {
  sim.needs.fatigue = 50;
  const wakeAtGameTimestamp = sim.calendar + gameSeconds;
  return {
    refusal: sim.actions.startRest('sleep', -10, 1, { wakeAtGameTimestamp }),
    ended: () => (sim.actions.job === undefined ? sim.calendar : undefined),
  };
};

/** A treatment whose effect notes the game time it happens at. */
const notedTreatment = (sim: Simulation, note: (calendar: number) => void) => ({
  validate: () => undefined,
  finish: (): true => {
    note(sim.calendar);
    return true;
  },
});

describe('work ends when its time is up while time is sped up', () => {
  it.each(WORK)('$kind takes effect at the time shown', ({ start }) => {
    const sim = make();
    let effectAt: number | undefined;
    const { refusal, shown } = start(sim, () => {
      effectAt = sim.calendar;
    });
    expect(refusal).toBeUndefined();
    expect(Math.abs(gameSecondsToEffect(sim, () => effectAt) - shown)).toBeLessThan(BOUND_GAME_SECONDS);
  });

  it('a rest rings its alarm at the set time when that falls inside a step', () => {
    const sim = make();
    const { refusal, ended } = restUntilAlarm(sim, 1003.5);
    expect(refusal).toBeUndefined();
    expect(Math.abs(gameSecondsToEffect(sim, ended) - 1003.5)).toBeLessThan(BOUND_GAME_SECONDS);
  });

  it('the needs count the whole rest as sleep up to the alarm', () => {
    const sim = make();
    const gameSeconds = 1003.5;
    const { refusal, ended } = restUntilAlarm(sim, gameSeconds);
    expect(refusal).toBeUndefined();
    gameSecondsToEffect(sim, ended);
    const fatigue = 50 - (10 * gameSeconds) / 3600;
    expect(Math.abs(sim.needs.fatigue - fatigue)).toBeLessThan((10 * BOUND_GAME_SECONDS) / 3600);
  });

  it('work a forecast never finishes does not wind the steps down to nothing', () => {
    const sim = make();
    sim.actions.craft = {
      admit: () => undefined,
      handle: () => undefined,
      begin: () => 1,
      owns: () => true,
      validate: () => undefined,
      settle: () => undefined,
      resume: () => undefined,
      advance: () => false,
      remaining: () => ({ gameSeconds: 1e-6 }),
      finish: () => undefined,
      cancel: () => undefined,
    };
    expect(sim.actions.startCraft(1)).toBeUndefined();
    const ticks = () => sim.scheduler.tickCounts().get('long-action')!;
    const before = ticks();
    sim.scheduler.advance(10, 30);
    // The forecast drives ticks, one a physics step and no finer.
    expect(ticks() - before).toBeGreaterThan(5 * 60);
    expect(ticks() - before).toBeLessThanOrEqual(10 * 60 + 1);
  });

  it('a remainder shorter than a physics step is not charged a whole one on a fast clock', () => {
    const sim = new Simulation({ seed: 1, compressionCaps: CAPS, clock: { ratio: 120, start: 43_200 } });
    let effectAt: number | undefined;
    sim.actions.treatment = notedTreatment(sim, (calendar) => {
      effectAt = calendar;
    });
    const from = sim.calendar;
    expect(sim.actions.beginTreatment('torso', 1, 'rag', 1.005)).toBeUndefined();
    for (let frame = 0; frame < 1000 && effectAt === undefined; frame++) {
      sim.scheduler.advance(1 / 240);
    }
    expect(Math.abs(effectAt! - from - 1.005 * 120)).toBeLessThan(BOUND_GAME_SECONDS);
  });

  it('work started before the scheduler has caught up with a stopped wait takes its whole time', () => {
    const sim = make();
    expect(sim.actions.startWait()).toBeUndefined();
    sim.scheduler.advance(10, 30);
    sim.actions.stop();
    let effectAt: number | undefined;
    sim.actions.treatment = notedTreatment(sim, (calendar) => {
      effectAt = calendar;
    });
    const from = sim.calendar;
    expect(sim.actions.beginTreatment('torso', 1, 'rag', 5)).toBeUndefined();
    for (let frame = 0; frame < 1000 && effectAt === undefined; frame++) {
      sim.scheduler.advance(0.1);
    }
    expect(Math.abs(effectAt! - from - 5 * sim.clock.ratio)).toBeLessThan(BOUND_GAME_SECONDS);
  });

  it('work taken up again before the scheduler has caught up takes the time it had left', () => {
    const sim = make();
    let effectAt: number | undefined;
    sim.actions.treatment = notedTreatment(sim, (calendar) => {
      effectAt = calendar;
    });
    expect(sim.actions.beginTreatment('torso', 1, 'rag', 20)).toBeUndefined();
    sim.scheduler.advance(10, 30);
    sim.actions.stop();
    expect(sim.actions.resume()).toBeUndefined();
    const from = sim.calendar;
    for (let frame = 0; frame < 1000 && effectAt === undefined; frame++) {
      sim.scheduler.advance(0.1);
    }
    expect(Math.abs(effectAt! - from - 10 * sim.clock.ratio)).toBeLessThan(BOUND_GAME_SECONDS);
  });

  // A treatment, and a cut whose last strike falls due.
  it.each([WORK[0]!, WORK[4]!])('$kind interrupted as it falls due is done on Continue at once', ({ start }) => {
    const sim = make();
    let effectAt: number | undefined;
    const { refusal, shown } = start(sim, () => {
      effectAt = sim.calendar;
    });
    expect(refusal).toBeUndefined();
    const from = sim.calendar;
    const thirst = sim.body.criticalNeeds.find(({ need }) => need === 'hydration')!.below!;
    // Thirst turns critical just before the work ends, so the needs' last step interrupts the one the work ends on.
    const untilCritical = sim.time + shown / sim.clock.ratio - 0.1 - Math.floor(LEAD_SIM_SECONDS);
    sim.needs.hydration = thirst + (sim.body.needDrainPerGameHour.hydration * untilCritical * sim.clock.ratio) / 3600;
    for (let frame = 0; frame < 20_000 && sim.compression.interruption === undefined; frame++) {
      advanceLiveFrame(sim, realSeconds(1 / 60));
    }
    expect(sim.compression.interruption).toBeDefined();
    expect(Math.abs(sim.calendar - from - shown)).toBeLessThan(BOUND_GAME_SECONDS);
    expect(effectAt).toBeUndefined();
    expect(sim.actions.resume()).toBeUndefined();
    expect(gameSecondsToEffect(sim, () => effectAt)).toBeLessThan(BOUND_GAME_SECONDS);
  });

  it('saved and restored in the middle, work ends at the same time', () => {
    const sim = make();
    let effectAt: number | undefined;
    const note = (calendar: number) => {
      effectAt = calendar;
    };
    sim.actions.treatment = notedTreatment(sim, note);
    const from = sim.calendar;
    expect(sim.actions.beginTreatment('torso', 1, 'rag', 100.3)).toBeUndefined();
    for (let frame = 0; frame < 200; frame++) {
      advanceLiveFrame(sim, realSeconds(1 / 60));
    }
    expect(effectAt).toBeUndefined();

    const restored = new Simulation({ seed: 1, compressionCaps: CAPS });
    restored.actions.treatment = notedTreatment(restored, note);
    restored.restoreState(sim.snapshotState());
    restored.actions.restoreState(sim.actions.snapshotState());
    restored.paused = false;
    gameSecondsToEffect(restored, () => effectAt);
    expect(Math.abs(effectAt! - from - 100.3 * sim.clock.ratio)).toBeLessThan(BOUND_GAME_SECONDS);
  });
});
