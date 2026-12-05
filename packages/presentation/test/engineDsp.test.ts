import { describe, expect, it } from 'vitest';
import { bandpass } from '../src/presentation/engineDsp.ts';

const RATE = 48_000;
const SAMPLES = 20_000;

/** The largest output of the filter on a steady square wave, which a stable filter keeps small. */
const loudest = (hz: number, q: number): number => {
  const step = bandpass(hz, q, RATE);
  let peak = 0;
  for (let n = 0; n < SAMPLES; n += 1) {
    peak = Math.max(peak, Math.abs(step(n % 7 < 3 ? 1 : -1)));
  }
  return peak;
};

describe('a band of noise a mod asks for', () => {
  it.each([
    ['a corner at the Nyquist rate', RATE / 2, 1],
    ['a corner three quarters of the rate', RATE * 0.75, 1],
    ['a q far below any resonance', 1000, 0.001],
  ])('stays bounded with %s', (_name, hz, q) => {
    expect(loudest(hz, q)).toBeLessThan(10);
  });
});
