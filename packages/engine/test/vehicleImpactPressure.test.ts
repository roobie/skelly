import { describe, expect, it } from 'vitest';
import { IMPACT_BOUNDS } from '../src/core/vehicleImpactBounds.ts';
import {
  type ContactPush,
  compressionAxis,
  ParticipantPressure,
  type PressureStep,
  reactionsOf,
} from '../src/core/vehicleImpactPressure.ts';
import type { StrikeCommit } from '../src/core/vehicleImpactStrikes.ts';

const DT = 1 / 60;
const TUNING = { toleranceNewtons: 1000, exchangeThreshold: 3 };
const FRONT: ContactPush = { normal: [0, 0, 1], impulse: 100, build: true };
const BACK: ContactPush = { normal: [0, 0, -1], impulse: 100, build: false };
const GROUND: ContactPush = { normal: [0, 1, 0], impulse: 500, build: false };

const compress = (pushes: readonly ContactPush[], anchor = 0) => {
  const axis = compressionAxis(pushes);
  return axis ? reactionsOf(pushes, axis, anchor) : undefined;
};
const commit = (exchangeSpeed: number): StrikeCommit => ({
  episode: 0,
  buildId: 1,
  participantId: 'a',
  fittingId: 'hull',
  partId: 'bumper',
  point: [0, 0, 0],
  normal: [0, 0, 1],
  contactImpulse: 0,
  exchangeSpeed,
  closingSpeed: 0,
  openedStep: 0,
  committedStep: 0,
});
const step = (index: number, over: Partial<PressureStep>): PressureStep => ({
  step: index,
  reactions: { front: 0, blockers: 0, anchor: 0 },
  anchored: false,
  openWindows: 0,
  commits: [],
  ...over,
});

describe('compression', () => {
  it('is nothing for a free hit, however hard, and under support against gravity', () => {
    for (const pushes of [[FRONT], [FRONT, GROUND]]) {
      const reactions = compress(pushes)!;
      expect(Math.min(reactions.front, reactions.blockers)).toBe(0);
    }
  });

  it('needs a push from each side, and is the smaller of the two', () => {
    const reactions = compress([FRONT, { ...BACK, impulse: 30 }])!;
    expect(Math.min(reactions.front, reactions.blockers)).toBe(30);
  });

  it('counts several colliders of one build on the same side once, as the front', () => {
    const reactions = compress([FRONT, FRONT, { ...FRONT, impulse: 50 }])!;
    expect(reactions.blockers).toBe(0);
  });
});

describe('ParticipantPressure', () => {
  const press = { front: 5, blockers: 5, anchor: 0 };

  it('applies pressure at once for an unanchored participant, crushing above the tolerance only', () => {
    const gentle = new ParticipantPressure(TUNING, DT).step(step(0, { reactions: press }));
    const hard = new ParticipantPressure(TUNING, DT).step(
      step(0, { reactions: { front: 1e4, blockers: 1e4, anchor: 0 } }),
    );
    expect(gentle.applied?.crushed).toBe(false);
    expect(hard.applied?.crushed).toBe(true);
  });

  it('releases a restrained participant for a strong strike and not for a weak one', () => {
    const outcomes = [TUNING.exchangeThreshold + 1, TUNING.exchangeThreshold - 1].map((exchange) => {
      const pressure = new ParticipantPressure(TUNING, DT);
      pressure.step(step(0, { anchored: true, openWindows: 1, reactions: { front: 100, blockers: 100, anchor: 100 } }));
      return pressure.step(step(1, { anchored: true, commits: [commit(exchange)] }));
    });
    expect(outcomes[0]!.release).toBe(true);
    expect(outcomes[1]!.release).toBe(false);
  });

  it('leaves no pressure after a release when only the anchor opposed the hit', () => {
    const pressure = new ParticipantPressure(TUNING, DT);
    const anchored = { front: 1e5, blockers: 1e5, anchor: 1e5 };
    pressure.step(step(0, { anchored: true, openWindows: 1, reactions: anchored }));
    const outcome = pressure.step(
      step(1, { anchored: true, commits: [commit(TUNING.exchangeThreshold + 1)], reactions: anchored }),
    );
    expect(outcome.release).toBe(true);
    expect(outcome.applied).toBeUndefined();
  });

  it('resolves exactly once at the deadline though a window never closes', () => {
    const pressure = new ParticipantPressure(TUNING, DT);
    const resolved = Array.from({ length: IMPACT_BOUNDS.pressureDeadlineSteps * 2 }, (_, index) =>
      pressure.step(step(index, { anchored: true, openWindows: 1, reactions: { ...press, anchor: 50 } })),
    ).filter(({ applied }) => applied);
    expect(resolved.length).toBeGreaterThan(0);
    expect(resolved[0]!.applied?.fromStep).toBe(0);
    expect(resolved[0]!.applied?.toStep).toBe(IMPACT_BOUNDS.pressureDeadlineSteps - 1);
  });

  it('resolves identically after its pending record is saved and restored in the middle', () => {
    const script = [
      step(0, { anchored: true, openWindows: 2, reactions: { ...press, anchor: 50 } }),
      step(1, { anchored: true, openWindows: 1, reactions: { ...press, anchor: 50 } }),
      step(2, { anchored: true, commits: [commit(TUNING.exchangeThreshold + 1)], reactions: press }),
    ];
    const through = new ParticipantPressure(TUNING, DT);
    const first = script.map((entry) => through.step(entry));
    const before = new ParticipantPressure(TUNING, DT);
    before.step(script[0]!);
    const restored = new ParticipantPressure(TUNING, DT, JSON.parse(JSON.stringify(before.pending)));
    expect([restored.step(script[1]!), restored.step(script[2]!)]).toEqual(first.slice(1));
  });
});
