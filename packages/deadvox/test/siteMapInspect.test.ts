import { gameSeconds } from '@skelly/engine/sim';
import { describe, expect, it } from 'vitest';
import { bearingBetween, releasesByAnchor } from '../src/siteMapInspect.ts';

describe('the review map destinations', () => {
  it('measures bearings clockwise from north at −z, as the game faces', () => {
    const start: [number, number] = [10, -4];
    const toward = ([dx, dz]: [number, number]) => Math.round(bearingBetween(start, [start[0] + dx, start[1] + dz]));
    expect([toward([0, -30]), toward([30, 0]), toward([0, 30]), toward([-30, 0]), toward([20, -20])]).toEqual([
      0, 90, 180, 270, 45,
    ]);
  });

  it('groups each release under the anchor whose cell it arrives at, earliest first', () => {
    type Cell = [number, number, number];
    const northCell: Cell = [4, 10, -80];
    const eastCell: Cell = [90, 10, 6];
    const anchors = [
      { id: 'north', kind: 'edge' as const, at: northCell },
      { id: 'east', kind: 'edge' as const, at: eastCell },
      { id: 'field', kind: 'open' as const, at: [12, 10, 12] as Cell },
    ];
    const release = (id: string, afterGameHours: number, at: Cell, counts: number[]) => ({
      id,
      trigger: { kind: 'elapsed' as const, afterGameHours: gameSeconds(afterGameHours * 3600) },
      conditions: [],
      effects: [
        {
          kind: 'releaseHorde' as const,
          members: counts.map((count) => ({ actor: 'walker', count })),
          at,
        },
      ],
    });
    const grouped = releasesByAnchor(anchors, [
      release('late', 30, [...northCell], [3]),
      release('early', 6, [...northCell], [2, 2]),
      release('east', 12, [...eastCell], [5]),
      release('nowhere', 1, [0, 0, 0], [1]),
    ]);

    expect(
      Object.fromEntries(
        [...grouped].map(([anchor, list]) => [anchor, list.map(({ rule, members }) => [rule, members])]),
      ),
    ).toEqual({
      north: [
        ['early', 4],
        ['late', 3],
      ],
      east: [['east', 5]],
    });
  });
});
