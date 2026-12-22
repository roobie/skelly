import { describe, expect, it } from 'vitest';
import { staticLoadShares } from '../src/core/vehicleWeight.ts';

type Place = readonly [number, number, number];

/** Where the weight the wheels carry balances on one ground axis. */
const balanceOf = (axles: readonly Place[], shares: readonly number[], axis: 0 | 2): number =>
  shares.reduce((sum, share, index) => sum + share * axles[index]![axis], 0);

describe('staticLoadShares', () => {
  it('balances on the centre of mass across and along where the wheels make no rectangle', () => {
    // Four wheels with one front wheel gone, and the centre of mass well inside the three that are left.
    const axles: Place[] = [
      [0.8, 0, 1.4],
      [-0.8, 0, -1.3],
      [0.8, 0, -1.3],
    ];
    const centreOfMass: Place = [0.1, 0.5, -0.1];
    const shares = staticLoadShares(axles, centreOfMass);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1, 9);
    expect(balanceOf(axles, shares, 0)).toBeCloseTo(centreOfMass[0], 9);
    expect(balanceOf(axles, shares, 2)).toBeCloseTo(centreOfMass[2], 9);
  });

  it('balances along a line of wheels whose mean place across rounds off them', () => {
    // A six-wheeler with one side's wheels gone. The mean of three times 0.95 is not 0.95.
    const axles: Place[] = [
      [0.95, 0, 1.5],
      [0.95, 0, 0],
      [0.95, 0, -1.5],
    ];
    const shares = staticLoadShares(axles, [0, 0.5, 0.3]);
    expect(balanceOf(axles, shares, 2)).toBeCloseTo(0.3, 9);
  });

  it('balances two wheels at opposite corners on the point of their line nearest the centre of mass', () => {
    const axles: Place[] = [
      [-1, 0, -1],
      [1, 0, 1],
    ];
    const shares = staticLoadShares(axles, [0, 0.5, 0.5]);
    expect(balanceOf(axles, shares, 0)).toBeCloseTo(0.25, 9);
    expect(balanceOf(axles, shares, 2)).toBeCloseTo(0.25, 9);
  });
});
