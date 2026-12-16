import { describe, expect, it } from 'vitest';
import { IMPACT_BOUNDS } from '../src/core/vehicleImpactBounds.ts';
import {
  anchorReaction,
  type Compression,
  type ContactPush,
  compressionOf,
  type GroupMember,
  PARTICIPANT_SOURCE,
  ParticipantPressure,
  type PressureStep,
  reactionsOf,
  refusedMembers,
} from '../src/core/vehicleImpactPressure.ts';

const DT = 1 / 60;
const TUNING = { toleranceNewtons: 1000, exchangeThreshold: 3 };
const STRONG = TUNING.exchangeThreshold + 1;
const WEAK = TUNING.exchangeThreshold - 1;

const push = (source: string, x: number, z: number, impulse = 1): ContactPush => ({
  source,
  normal: [x, 0, z],
  impulse,
});
const compression = (...pushes: ContactPush[]) => compressionOf(reactionsOf(pushes));

describe('compression', () => {
  it('is nothing for a free hit, however hard, and under support against gravity', () => {
    expect(compression(push('build:1', 0, 1, 1e6))).toBe(0);
    expect(compression(push('build:1', 0, 1, 1e6), { source: 'terrain', normal: [0, 1, 0], impulse: 500 })).toBe(0);
  });

  it('is the smaller of two exactly opposed pushes', () => {
    expect(compression(push('build:1', 0, 1, 100), push('terrain', 0, -1, 30))).toBe(30);
  });

  it('counts one build touching at several points as one push', () => {
    expect(compression(push('build:1', 0, 1, 100), push('build:1', 0, 1, 100), push('build:1', 0, 1, 50))).toBe(0);
  });

  it('sums the points of one source before it opposes another', () => {
    expect(compression(push('build:1', 0, 1, 100), push('build:1', 0, 1, 100), push('terrain', 0, -1, 150))).toBe(150);
  });

  it('is nothing for pushes at right angles or at an acute angle, and for another participant pushing', () => {
    expect(compression(push('build:1', 0, 1, 100), push('build:2', 1, 0, 100))).toBe(0);
    expect(compression(push('build:1', 0, 1, 100), push('build:2', 0.6, 0.8, 100))).toBe(0);
    expect(compression(push('build:1', 0, 1, 100), push(PARTICIPANT_SOURCE, 0, -1, 100))).toBe(0);
  });

  it('scales the smaller push by the cosine of the angle between the pushes, not along their net axis', () => {
    const turn = Math.PI / 3;
    const squeezed = compression(push('build:1', 0, 1, 100), push('build:2', Math.sin(turn), -Math.cos(turn), 100));
    expect(squeezed).toBeCloseTo(100 * Math.cos(turn), 10);
  });

  it('changes smoothly as two pushes turn from opposed, whichever source is which', () => {
    const squeezed = (turn: number, swap: boolean) => {
      const a = push('build:1', 0, 1, 100);
      const b = push('build:2', Math.sin(turn), -Math.cos(turn), 100);
      return compression(...(swap ? [b, a] : [a, b]));
    };
    const turns = [0, 0.01, 0.02, 0.05];
    for (const turn of turns) {
      expect(squeezed(turn, true)).toBe(squeezed(turn, false));
    }
    const values = turns.map((turn) => squeezed(turn, false));
    for (const [index, value] of values.entries()) {
      expect(value).toBeLessThanOrEqual(values[index - 1] ?? Number.POSITIVE_INFINITY);
    }
    expect(values[0]! - values[1]!).toBeLessThan(0.1);
  });

  it('reads the anchor as a source of its own, from the momentum the contacts did not give', () => {
    const pushes = [push('build:1', 0, 1, 100)];
    const anchor = anchorReaction('anchor:a', [0, 0, 0], pushes);
    expect(anchor.z).toBe(-100);
    expect(compressionOf([...reactionsOf(pushes), anchor])).toBe(100);
  });
});

describe('refusal of compressed groups', () => {
  const member = (id: string, pushes: ContactPush[], pushedByBuild = true): GroupMember => ({
    id,
    reactions: reactionsOf(pushes),
    pushedByBuild,
  });
  const Wall = push('terrain', 0, -1, 80);
  const Build = push('build:1', 0, 1, 80);

  it('refuses a person pushed into a person against a wall, and a lone person never', () => {
    expect(refusedMembers([member('a', [Wall, Build]), member('b', [Build])], [['a', 'b']])).toEqual(['a', 'b']);
    expect(refusedMembers([member('a', [Wall, Build])], [])).toEqual([]);
  });

  it('refuses a free person touching a trapped one that a build pushes', () => {
    const trapped = member('a', [Build, push('anchor:a', 0, -1, 80)]);
    expect(refusedMembers([trapped, member('b', [], false)], [['a', 'b']])).toEqual(['a', 'b']);
  });

  it('does not refuse a carried body driven into a free bystander, the build being the only source', () => {
    expect(
      refusedMembers([member('a', [Build, push(PARTICIPANT_SOURCE, 0, -1, 80)]), member('b', [])], [['a', 'b']]),
    ).toEqual([]);
  });

  it('refuses where only a member reads compression although the group sums cancel it', () => {
    // a is pressed against a face, b slides into a face turned the other way: the faces cancel summed.
    const a = member('a', [Build, push('terrain', 0, -1, 80)]);
    const b = member('b', [push('terrain', 0, 1, 80)], false);
    expect(compressionOf(reactionsOf([push('terrain', 0, -1, 80), push('terrain', 0, 1, 80)]))).toBe(0);
    expect(refusedMembers([a, b], [['a', 'b']])).toEqual(['a', 'b']);
  });

  it('refuses where only the group summed reads compression: a squeeze passed through a touching person', () => {
    const a = member('a', [Build]);
    const b = member('b', [push('terrain', 0, -1, 80)], false);
    expect(refusedMembers([a, b], [['a', 'b']])).toEqual(['a', 'b']);
  });

  it('leaves two people apart alone, whatever each reads', () => {
    expect(refusedMembers([member('a', [Wall, Build]), member('b', [Wall, Build])], [])).toEqual([]);
  });
});

const NONE: Compression = { withAnchor: 0, withoutAnchor: 0 };
const PRESS: Compression = { withAnchor: 5, withoutAnchor: 5 };
const ANCHORED: Compression = { withAnchor: 100, withoutAnchor: 0 };
const crush = (exchangeSpeed: number, episode = 0) => ({ episode, exchangeSpeed });
const step = (index: number, over: Partial<PressureStep>): PressureStep => ({
  step: index,
  compression: NONE,
  anchored: false,
  openWindows: [],
  commits: [],
  ...over,
});
const appliedBy = (outcomes: readonly { applied: readonly unknown[] }[]) => outcomes.flatMap(({ applied }) => applied);

describe('ParticipantPressure', () => {
  it('applies pressure at once for an unanchored participant, crushing above the tolerance only', () => {
    const gentle = new ParticipantPressure(TUNING, DT).step(step(0, { compression: PRESS }));
    const hard = new ParticipantPressure(TUNING, DT).step(
      step(0, { compression: { withAnchor: 1e4, withoutAnchor: 1e4 } }),
    );
    expect(gentle.applied[0]?.crushed).toBe(false);
    expect(hard.applied[0]?.crushed).toBe(true);
  });

  it('decides a trapped person met with no strike window open at once, as a hold that applies the anchor share', () => {
    const pressure = new ParticipantPressure(TUNING, DT);
    const outcome = pressure.step(step(0, { anchored: true, compression: ANCHORED }));
    expect(outcome.release).toBe(false);
    expect(outcome.applied).toHaveLength(1);
    expect(outcome.newtons).toBeGreaterThan(0);
    expect(pressure.waiting).toBe(false);
  });

  it('releases a restrained participant for a strong strike and not for a weak one', () => {
    const outcomes = [STRONG, WEAK].map((exchange) => {
      const pressure = new ParticipantPressure(TUNING, DT);
      pressure.step(step(0, { anchored: true, openWindows: [0], compression: ANCHORED }));
      return pressure.step(step(1, { anchored: true, commits: [crush(exchange)] }));
    });
    expect(outcomes[0]!.release).toBe(true);
    expect(outcomes[1]!.release).toBe(false);
  });

  it('leaves no pressure after a release when only the anchor opposed the hit', () => {
    const pressure = new ParticipantPressure(TUNING, DT);
    pressure.step(step(0, { anchored: true, openWindows: [0], compression: ANCHORED }));
    const outcome = pressure.step(step(1, { anchored: true, commits: [crush(STRONG)], compression: ANCHORED }));
    expect(outcome.release).toBe(true);
    expect(outcome.applied).toEqual([]);
  });

  it('decides at the deadline though a window never closes, then passes it to a successor that releases once', () => {
    const pressure = new ParticipantPressure(TUNING, DT);
    const deadline = IMPACT_BOUNDS.anchorPeriodSteps;
    const early = Array.from({ length: deadline }, (_, index) =>
      pressure.step(step(index, { anchored: true, openWindows: [0], compression: ANCHORED })),
    );
    expect(early.some(({ release }) => release)).toBe(false);
    expect(appliedBy(early)).toHaveLength(1);
    expect(pressure.waiting).toBe(true);
    const late = pressure.step(step(deadline + 3, { anchored: true, commits: [crush(STRONG)] }));
    expect(late.release).toBe(true);
  });

  it('opens no successor after a release at the deadline, so a later strong commit asks no second release', () => {
    const pressure = new ParticipantPressure(TUNING, DT);
    const deadline = IMPACT_BOUNDS.anchorPeriodSteps;
    const outcomes = Array.from({ length: deadline }, (_, index) =>
      pressure.step(
        step(index, {
          anchored: true,
          openWindows: [0, 1],
          commits: index === 2 ? [crush(STRONG, 2)] : [],
        }),
      ),
    );
    expect(outcomes.filter(({ release }) => release)).toHaveLength(1);
    expect(pressure.waiting).toBe(false);
    const later = pressure.step(step(deadline + 1, { anchored: false, commits: [crush(STRONG, 1)] }));
    expect(later.release).toBe(false);
  });

  it('releases once for overlapping windows from two builds, whichever closes first', () => {
    for (const order of [
      [WEAK, STRONG],
      [STRONG, WEAK],
    ]) {
      const pressure = new ParticipantPressure(TUNING, DT);
      const outcomes = [
        pressure.step(step(0, { anchored: true, openWindows: [0, 1], compression: ANCHORED })),
        pressure.step(step(1, { anchored: true, openWindows: [1], commits: [crush(order[0]!, 0)] })),
        pressure.step(step(2, { anchored: true, commits: [crush(order[1]!, 1)] })),
      ];
      expect(outcomes.filter(({ release }) => release)).toHaveLength(1);
    }
  });

  it('releases once for overlapping windows from two builds with a save between their closures', () => {
    for (const order of [
      [WEAK, STRONG],
      [STRONG, WEAK],
    ]) {
      const pressure = new ParticipantPressure(TUNING, DT);
      const outcomes = [
        pressure.step(step(0, { anchored: true, openWindows: [0, 1], compression: ANCHORED })),
        pressure.step(step(1, { anchored: true, openWindows: [1], commits: [crush(order[0]!, 0)] })),
      ];
      const restored = new ParticipantPressure(TUNING, DT, JSON.parse(JSON.stringify(pressure.state())));
      outcomes.push(restored.step(step(2, { anchored: true, commits: [crush(order[1]!, 1)] })));
      expect(outcomes.filter(({ release }) => release)).toHaveLength(1);
    }
  });

  it('applies each row as its own period decided: held rows keep the anchor share, rows after a release do not', () => {
    const pressure = new ParticipantPressure(TUNING, DT);
    const deadline = IMPACT_BOUNDS.anchorPeriodSteps;
    const outcomes = Array.from({ length: deadline }, (_, index) =>
      pressure.step(step(index, { anchored: true, openWindows: [0], compression: ANCHORED })),
    );
    const held = appliedBy(outcomes) as { peakNewtons: number }[];
    const saved = JSON.parse(JSON.stringify(pressure.state()));
    const restored = new ParticipantPressure(TUNING, DT, saved);
    const release = restored.step(
      step(deadline + 1, { anchored: true, commits: [crush(STRONG)], compression: ANCHORED }),
    );
    expect(held[0]!.peakNewtons).toBe(ANCHORED.withAnchor / DT);
    expect(release.release).toBe(true);
    expect(release.applied).toEqual([]);
  });

  it('resolves identically after its state is saved and restored in the middle of a record', () => {
    const script = [
      step(0, { anchored: true, openWindows: [0, 1], compression: ANCHORED }),
      step(1, { anchored: true, openWindows: [1], commits: [crush(WEAK, 0)], compression: ANCHORED }),
      step(2, { anchored: true, commits: [crush(STRONG, 1)], compression: PRESS }),
    ];
    const through = new ParticipantPressure(TUNING, DT);
    const first = script.map((entry) => through.step(entry));
    const before = new ParticipantPressure(TUNING, DT);
    before.step(script[0]!);
    const restored = new ParticipantPressure(TUNING, DT, JSON.parse(JSON.stringify(before.state())));
    expect([restored.step(script[1]!), restored.step(script[2]!)]).toEqual(first.slice(1));
  });

  describe('overlapping windows deciding one period while its rows wait', () => {
    // Window 0 opens on step 3, which opens the period; window 1 opens on 5 and joins it. Window 0 commits weakly on 7
    // and window 1 on 9 with `second`, so the period is decided on 9 and nothing before it applies.
    const Rows = 7;
    const Pressed: Compression = { withAnchor: 100, withoutAnchor: 20 };
    const scriptFor = (second: number) =>
      [
        { open: [0], commits: [] },
        { open: [0], commits: [] },
        { open: [0, 1], commits: [] },
        { open: [0, 1], commits: [] },
        { open: [1], commits: [crush(WEAK, 0)] },
        { open: [1], commits: [] },
        { open: [], commits: [crush(second, 1)] },
      ].map(({ open, commits }, index) =>
        step(index + 3, { anchored: true, openWindows: open, commits, compression: Pressed }),
      );

    const run = (script: readonly PressureStep[], saveAfter?: number) => {
      let pressure = new ParticipantPressure(TUNING, DT);
      const trace: ReturnType<ParticipantPressure['state']>[] = [];
      const outcomes = script.map((entry, index) => {
        const outcome = pressure.step(entry);
        trace.push(pressure.state());
        if (index === saveAfter) {
          pressure = new ParticipantPressure(TUNING, DT, JSON.parse(JSON.stringify(pressure.state())));
        }
        return outcome;
      });
      return { outcomes, trace };
    };

    it('holds one open period naming both windows over a pending record until the later one commits', () => {
      const { trace, outcomes } = run(scriptFor(WEAK));
      const between = trace.slice(2, 6);
      expect(
        between.some(({ period }) => period?.windows.length === 2),
        'both windows are in the one period',
      ).toBe(true);
      expect(
        between.every(({ records }) => records.length === 1),
        'the rows wait in one record',
      ).toBe(true);
      expect(
        between.every((_, index) => appliedBy(outcomes.slice(0, index + 3)).length === 0),
        'nothing applies yet',
      ).toBe(true);
      expect(trace.at(-1)!.records).toEqual([]);
    });

    it.each([
      ['a weak second window holds the trap and applies the anchor share', WEAK, 0, 100],
      ['a strong second window releases it once and applies the share without the anchor', STRONG, 1, 20],
    ])('%s, whichever step it is saved after', (_name, second, releases, newtons) => {
      const script = scriptFor(second);
      const sum = (outcomes: readonly { release: boolean; applied: readonly unknown[] }[]) => ({
        releases: outcomes.filter(({ release }) => release).length,
        applied: appliedBy(outcomes) as { simSeconds: number; peakNewtons: number }[],
      });
      const whole = sum(run(script).outcomes);
      expect(whole.releases).toBe(releases);
      expect(whole.applied, 'the record applies once').toHaveLength(1);
      expect(whole.applied[0]!.simSeconds).toBeCloseTo(Rows * DT, 12);
      expect(whole.applied[0]!.peakNewtons).toBeCloseTo(newtons / DT, 6);
      for (let at = 0; at < script.length; at += 1) {
        expect(sum(run(script, at).outcomes), `saved after step ${at + 3}`).toEqual(whole);
      }
    });
  });
});
