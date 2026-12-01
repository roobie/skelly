import { describe, expect, it } from 'vitest';
import {
  gameHours,
  gameMinutes,
  gameSecondsOver,
  gameSecondsToMinutes,
  gameToSimSeconds,
  gameToSimTimestamp,
  simMinutes,
  simTimestamp,
  simToGameSeconds,
  simToGameTimestamp,
} from '../src/core/time.ts';

describe('clock-branded time values', () => {
  it('normalizes declared units to canonical seconds while retaining the clock brand', () => {
    expect(gameMinutes(2)).toBe(120);
    expect(gameHours(0.5)).toBe(1800);
    expect(simMinutes(0.25)).toBe(15);
  });

  it('converts Game seconds back to authored minutes without changing the value', () => {
    const minutes = 37;
    expect(gameSecondsToMinutes(gameMinutes(minutes))).toBe(minutes);
  });

  it('converts spans and instants through explicit clock operations', () => {
    const clock = { ratio: 4, start: 1000 };
    const gameSpan = simToGameSeconds(clock, simMinutes(2));
    expect(gameSpan).toBe(480);
    expect(gameToSimSeconds(clock, gameSpan)).toBe(120);

    const gameInstant = simToGameTimestamp(clock, simTimestamp(3));
    expect(gameInstant).toBe(1012);
    expect(gameToSimTimestamp(clock, gameInstant)).toBe(3);
  });

  it.each([1, 1e20, 1e-20])(
    'prices a span that ended before a change at its own pace, whatever pace %s follows',
    (ratio) => {
      const clock = { ratio, start: 0, earlierPaces: [{ ratio: 1, untilSimTimestamp: 1 }] };
      expect(gameSecondsOver(clock, 1, 1)).toBe(1);
    },
  );

  it('maps every instant and span of a clock whose pace changed, at the pace that ran then', () => {
    const earlierPaces = [
      { ratio: 2, untilSimTimestamp: 10 },
      { ratio: 8, untilSimTimestamp: 14 },
    ];
    const clock = { ratio: 4, start: 1000, earlierPaces };
    const dates = [4, 10, 12, 14, 20].map((at) => [at, simToGameTimestamp(clock, simTimestamp(at))] as const);
    expect(dates.map(([, date]) => date)).toEqual([1008, 1020, 1036, 1052, 1076]);
    for (const [at, date] of dates) {
      expect(gameToSimTimestamp(clock, date)).toBe(at);
    }
    for (const [from, to] of [
      [4, 8],
      [8, 12],
      [8, 20],
      [14, 20],
    ] as const) {
      expect(gameSecondsOver(clock, to - from, to)).toBe(
        simToGameTimestamp(clock, simTimestamp(to)) - simToGameTimestamp(clock, simTimestamp(from)),
      );
    }
  });
});
