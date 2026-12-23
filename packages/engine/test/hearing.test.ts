import { expect, it } from 'vitest';
import type { SenseDef } from '../src/content.ts';
import { Hearing } from '../src/game/hearing.ts';

it('the recorded fade keeps falling with distance, as the panner it describes does', () => {
  const hearing = new Hearing({
    blockSize: 1,
    isSolid: () => false,
    tuning: { wall: { gain: 0.5, cutoffHz: 500, clearGain: 1, clearCutoffHz: 20_000 } } as SenseDef,
  });
  const fadeAt = (metres: number) => hearing.audibility({ category: 'world' }, [metres, 0, 0], false).distanceGain;
  expect(fadeAt(400)).toBeLessThan(fadeAt(200));
});
