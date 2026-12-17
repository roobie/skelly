import { gameSeconds, gameSecondsToMinutes } from '@skelly/engine/sim';
import { describe, expect, it } from 'vitest';
import { coverSwatches, mapCover, onLayout } from '../src/siteMapCover.ts';
import { bearingBetween, releasesByAnchor } from '../src/siteMapInspect.ts';

it('draws one swatch per layout profile and excludes the east and south edges from cover', () => {
  const bounds = { x0: -2, x1: 2, z0: -4, z1: 4 };
  const baseline = {
    classAt: () => undefined,
    inspectAt: () => ({ source: 'open' as const, profile: undefined }),
  };
  const cover = mapCover(
    {
      bounds,
      woodlands: [
        {
          profile: 'oak',
          polygon: [
            [0, 0],
            [1, 0],
            [0, 1],
          ],
        },
      ],
      cover: {
        slopeStepMetres: 1,
        breakup: { wavelengthMetres: 1, heightMetres: 0, slope: 0, waterMetres: 0 },
        rules: [{ id: 'pair', classes: ['oak', 'field'], splitWavelengthMetres: 1 }],
      },
    },
    baseline,
  )!;
  const swatches = coverSwatches(cover);
  expect(swatches.map(({ profile }) => profile)).toEqual(['oak', 'field']);
  expect(new Set(swatches.map(({ colour }) => colour)).size).toBe(swatches.length);
  expect([onLayout(cover, -2, -4), onLayout(cover, 2, 0), onLayout(cover, 0, 4)]).toEqual([true, false, false]);
  expect(mapCover({ bounds, woodlands: [] }, baseline)).toBeUndefined();
});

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
    type Phase = 'dawn' | 'day' | 'dusk' | 'night';
    const release = (
      id: string,
      hours: number,
      at: Cell,
      { counts, phases = [] }: { counts: number[]; phases?: Phase[] },
    ) => ({
      id,
      // Content authors hours and the schema stores game seconds.
      trigger: { kind: 'elapsed' as const, afterGameHours: gameSeconds(hours * 3600) },
      conditions: phases.length > 0 ? [{ kind: 'dayPhase' as const, phases }] : [],
      effects: [
        {
          kind: 'releaseHorde' as const,
          members: counts.map((count) => ({ actor: 'walker', count })),
          at,
        },
      ],
    });
    const grouped = releasesByAnchor(anchors, [
      release('late', 30, [...northCell], { counts: [3] }),
      release('early', 6, [...northCell], { counts: [2, 2], phases: ['night'] }),
      release('east', 12, [...eastCell], { counts: [5] }),
      release('nowhere', 1, [0, 0, 0], { counts: [1] }),
    ]);

    expect(
      Object.fromEntries(
        [...grouped].map(([anchor, list]) => [
          anchor,
          list.map(({ rule, afterGameSeconds, phases, members }) => [
            rule,
            gameSecondsToMinutes(afterGameSeconds) / 60,
            phases,
            members,
          ]),
        ]),
      ),
    ).toEqual({
      north: [
        ['early', 6, ['night'], 4],
        ['late', 30, [], 3],
      ],
      east: [['east', 12, [], 5]],
    });
  });
});
