import { Rng } from '@skelly/engine/math';
import { makeScale, OutwardSearch, standingPosition, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';

const scale = makeScale(0.5);
const radius = 100;
const search = (seed = 7) =>
  new OutwardSearch({
    origin: [10, 2, -4],
    heightAt: () => 2,
    radiusMetres: radius,
    rng: Rng.stream(seed, 'outward-search'),
    candidateAt: (metres) => standingPosition(metres, scale),
  });

/** Probes every candidate as blocked and returns them in blocks. */
const blockedPicks = (subject: OutwardSearch, attempts: number): Vec3[] => {
  const seen: Vec3[] = [];
  subject.advance((candidate) => {
    seen.push(candidate);
    return 'blocked';
  }, attempts);
  return seen;
};

const metresApart = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2]) * scale.blockSize;

describe('outward search', () => {
  it('takes the origin itself when it is clear', () => {
    const subject = search();
    const found = subject.advance(() => 'clear', 4);
    expect(found).toEqual(subject.candidate);
    expect(metresApart(found!, [10 / scale.blockSize, 0, -4 / scale.blockSize])).toBe(0);
  });

  it('picks each blocked retry within the radius of the previous blocked pick', () => {
    const picks = blockedPicks(search(), 16);
    expect(picks).toHaveLength(16);
    for (let i = 1; i < picks.length; i += 1) {
      expect(metresApart(picks[i]!, picks[i - 1]!)).toBeLessThanOrEqual(radius);
    }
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
