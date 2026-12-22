import { describe, expect, it } from 'vitest';
import { staticLoadShares } from '../src/core/vehicleWeight.ts';

describe('staticLoadShares', () => {
  it('balances on the centre of mass across and along where the wheels make no rectangle', () => {
    // Four wheels with one front wheel gone, and the centre of mass well inside the three that are left.
    const axles = [
      [0.8, 0, 1.4],
      [-0.8, 0, -1.3],
      [0.8, 0, -1.3],
    ] as const;
    const centreOfMass = [0.1, 0.5, -0.1] as const;
    const shares = staticLoadShares(axles, centreOfMass);
    const momentAlong = (axis: 0 | 2) => shares.reduce((sum, share, index) => sum + share * axles[index]![axis], 0);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1, 9);
    expect(momentAlong(0)).toBeCloseTo(centreOfMass[0], 9);
    expect(momentAlong(2)).toBeCloseTo(centreOfMass[2], 9);
  });
});
