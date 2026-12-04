import { Rng } from '@skelly/engine/math';
import { makeScale, ReentrySpawnSearch, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';

const scale = makeScale(0.5);
const radius = 100;
const setup = { spawn: { pos: [10, 2, -4] as Vec3, yaw: 1.25 }, groundAt: () => 2 };
const search = (seed = 7) => new ReentrySpawnSearch(setup, scale, radius, Rng.stream(seed, 'reentry-spawn'));

/** Probes every candidate as blocked and returns them in blocks. */
const blockedPicks = (subject: ReentrySpawnSearch, attempts: number): Vec3[] => {
  const seen: Vec3[] = [];
  subject.advance((candidate) => {
    seen.push(candidate);
    return 'blocked';
  }, attempts);
  return seen;
};

const metresApart = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2]) * scale.blockSize;

describe('reentry spawn search', () => {
  it('admits the exact spawn when it is clear', () => {
    const subject = search();
    const spawn = subject.advance(() => 'clear', 4);
    expect(spawn).toEqual(subject.candidate);
    expect(metresApart(spawn!, [10 / scale.blockSize, 0, -4 / scale.blockSize])).toBe(0);
    expect(subject.yaw).toBe(setup.spawn.yaw);
  });

  it('picks each blocked retry within the radius of the previous blocked pick', () => {
    const picks = blockedPicks(search(), 16);
    expect(picks).toHaveLength(16);
    for (let i = 1; i < picks.length; i += 1) {
      expect(metresApart(picks[i]!, picks[i - 1]!)).toBeLessThanOrEqual(radius);
    }
    // Recursion, not a fixed ring around the spawn: some later pick leaves the spawn's radius.
    const farthest = Math.max(...picks.map((pick) => metresApart(pick, picks[0]!)));
    expect(farthest).toBeGreaterThan(radius);
  });

  it('repeats the same picks from the same seed', () => {
    expect(blockedPicks(search(3), 6)).toEqual(blockedPicks(search(3), 6));
  });

  it('waits at a candidate whose columns are not loaded, then resumes from it', () => {
    const subject = search();
    blockedPicks(subject, 2);
    const waiting = subject.candidate;
    expect(subject.advance(() => 'unready', 4)).toBeUndefined();
    expect(subject.candidate).toEqual(waiting);
    expect(subject.advance(() => 'clear', 4)).toEqual(waiting);
  });
});
