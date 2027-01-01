// One precision table for every number a player can read, so raw floats never reach UI text
// (`packages/deadvox/INTERFACE.md`, "Text") and each kind's precision lives here rather than scattered at call
// sites (`PILLARS.md`, "Content forward compatibility"). Text slots accept only strings
// (`src/core/textTemplate.ts`, `fillText`, and `packages/presentation/src/ui/keyCap.ts`, `fillHint`), so a
// number must name its kind here.

import { fillText } from './textTemplate.ts';

/** Whole counts: rounds, levels, indexes, calories, cells. */
export const countText = (value: number | bigint): string =>
  typeof value === 'bigint' ? value.toString() : String(Math.round(value));

/** One fixed decimal for values that tick while the player watches: times, distances, speeds, practice. */
export const decimalText = (value: number): string => value.toFixed(1);

/** Two fixed decimals for small ratios read at a glance: carried weight. */
export const hundredthsText = (value: number): string => value.toFixed(2);

/** Liquid volumes in millilitres: three decimals at most, trailing zeros dropped, so reservoir amounts as small as a sip stay readable. */
export const volumeText = (value: number): string => String(Math.round(value * 1000) / 1000);

/**
 * A fitted tank's millilitres: whole, as a running engine changes them all the time, and any fuel at all shows. Never
 * past the capacity, which need not be whole.
 */
export const tankText = (millilitres: number, capacity: number): string =>
  volumeText(Math.min(Math.ceil(millilitres), capacity));

const TRAILING_ZEROS = /0+$/;

/** Exact liquid volumes in microlitres formatted as millilitres, preserving precision above Number.MAX_SAFE_INTEGER. */
export const microlitresText = (value: number | bigint): string => {
  const exact = typeof value === 'bigint' ? value : BigInt(Math.round(value));
  const negative = exact < 0n;
  const abs = negative ? -exact : exact;
  const whole = abs / 1000n;
  const frac = abs % 1000n;
  const suffix = frac === 0n ? '' : `.${frac.toString().padStart(3, '0').replace(TRAILING_ZEROS, '')}`;
  return `${negative ? '-' : ''}${whole}${suffix}`;
};

/** Authored stat values, whole or fractional: one decimal at most, trailing zeros dropped. */
export const statText = (value: number): string => String(Math.round(value * 10) / 10);

/** Local wall-clock parts supplied by presentation, to the minute. */
export const savedTimeText = (localRealHours: number, localRealMinutes: number): string =>
  `${countText(localRealHours).padStart(2, '0')}:${countText(localRealMinutes).padStart(2, '0')}`;

/**
 * Whole game seconds still to run or needed: from an hour up, hours and minutes, a started minute counting whole;
 * under it, minutes and seconds. No part is zero unless the whole duration is. `units` are content lines.
 */
export const durationText = (
  gameSeconds: number,
  units: Readonly<Record<'hours' | 'minutes' | 'seconds', string>>,
): string => {
  const hourly = gameSeconds >= 3600;
  const minutes = hourly ? Math.ceil(gameSeconds / 60) : Math.floor(gameSeconds / 60);
  const parts: [string, number][] = hourly
    ? [
        [units.hours, Math.floor(minutes / 60)],
        [units.minutes, minutes % 60],
      ]
    : [
        [units.minutes, minutes],
        [units.seconds, gameSeconds % 60],
      ];
  const shown = parts.filter(([, value]) => value > 0);
  return (shown.length > 0 ? shown : [[units.seconds, 0] as const])
    .map(([unit, value]) => fillText(unit, { value: countText(value) }))
    .join(' ');
};

/** A share already scaled to percent, with its sign. */
export const percentText = (value: number): string => `${Math.round(value)}%`;
