import { describe, expect, it } from 'vitest';
import { askCandidate } from '../src/core/composeLayout.ts';
import { Rng } from '../src/core/random.ts';
import type { ComposedSiteDef, PlaceAskDef } from '../src/core/schema/scenarios.ts';
import type { Rect } from '../src/core/site.ts';

// A fill building beside a road prefers the turn that fronts it; see
// `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Road networks". A cell 40 m along x and 20 m along z, and
// a building 30 m by 10 m: turned a half, it lies along x and fits; turned a quarter, it lies along z and does not.
const scenario = { bounds: { x0: -100, z0: -100, x1: 100, z1: 100 }, ground: 0, placement: { apronMetres: 1 } };
const ask = { kind: 'place', id: 'cell', template: 'long', within: { x0: 0, z0: 0, x1: 40, z1: 20 } } as PlaceAskDef;
const span = (turn: number): Rect =>
  turn % 180 === 0 ? { x0: 0, z0: 0, x1: 30, z1: 10 } : { x0: 0, z0: 0, x1: 10, z1: 30 };
const candidate = (seed: number, prefer: 0 | 90 | 180 | 270 | undefined) =>
  askCandidate(Rng.stream(seed, 'cell'), ask, scenario as unknown as ComposedSiteDef, {
    placements: new Map(),
    span,
    prefer,
  });

describe('a building that prefers a turn', () => {
  it('takes the preferred turn where it fits, whatever the draw', () => {
    for (const seed of [1, 2, 3, 4]) {
      expect(candidate(seed, 180).rotation).toBe(180);
      expect(candidate(seed, 0).rotation).toBe(0);
    }
  });

  it('falls back to a turn that fits where the preferred one does not', () => {
    for (const seed of [1, 2, 3, 4]) {
      expect([0, 180]).toContain(candidate(seed, 90).rotation);
    }
  });
});
