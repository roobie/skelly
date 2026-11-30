import { describe, expect, it } from 'vitest';
import type { MeleeClassDef } from '../src/core/content.ts';
import { resolveMeleeStrike } from '../src/core/meleeStrike.ts';
import { ATTRIBUTE_AVERAGE, type EffectActor, type EffectTrace } from '../src/core/modifiers.ts';

const BASE = { damage: 10, impulse: 4 };
const meleeClass = (damageExponent: number, impulseExponent: number): MeleeClassDef => ({
  id: 'fixture',
  pose: 'blunt',
  damageVariance: 0,
  headDamageMultiplier: 1,
  limbDamageMultiplier: 1,
  speedMultiplier: 1,
  attributes: {
    damage: { strength: { exponent: damageExponent } },
    impulse: { strength: { exponent: impulseExponent } },
  },
});
const strong = (strength: number): EffectActor => ({ attributes: { strength } });

describe('resolveMeleeStrike', () => {
  it('leaves the base strike at the average attribute and for a striker without attributes', () => {
    expect(resolveMeleeStrike(BASE, meleeClass(1, 1), strong(ATTRIBUTE_AVERAGE))).toEqual(BASE);
    expect(resolveMeleeStrike(BASE, meleeClass(1, 1), {})).toEqual(BASE);
    expect(resolveMeleeStrike(BASE, undefined, strong(2 * ATTRIBUTE_AVERAGE))).toEqual(BASE);
  });

  it('raises both damage and impulse for a stronger striker and lowers both for a weaker one', () => {
    const average = resolveMeleeStrike(BASE, meleeClass(1, 1), {});
    const stronger = resolveMeleeStrike(BASE, meleeClass(1, 1), strong(1.5 * ATTRIBUTE_AVERAGE));
    const weaker = resolveMeleeStrike(BASE, meleeClass(1, 1), strong(0.5 * ATTRIBUTE_AVERAGE));
    expect(stronger.damage).toBeGreaterThan(average.damage);
    expect(stronger.impulse).toBeGreaterThan(average.impulse);
    expect(weaker.damage).toBeLessThan(average.damage);
    expect(weaker.impulse).toBeLessThan(average.impulse);
  });

  it('changes damage without impulse when only the damage exponent differs', () => {
    const striker = strong(2 * ATTRIBUTE_AVERAGE);
    const steep = resolveMeleeStrike(BASE, meleeClass(1, 1), striker);
    const shallow = resolveMeleeStrike(BASE, meleeClass(0.5, 1), striker);
    expect(shallow.impulse).toBe(steep.impulse);
    expect(shallow.damage).toBeLessThan(steep.damage);
    expect(shallow.damage).toBeCloseTo(BASE.damage * 2 ** 0.5);
  });

  it('applies an innate attribute, an attribute modifier and a direct modifier once each, tracing each effect once', () => {
    const trace: EffectTrace = new Map();
    const striker: EffectActor = {
      attributes: { strength: 2 * ATTRIBUTE_AVERAGE },
      modifiers: [
        { attribute: 'strength', multiply: 1.5, source: 'fixture ring' },
        { effect: 'melee.damage', multiply: 3, source: 'fixture' },
      ],
      trace,
    };
    const resolved = resolveMeleeStrike(BASE, meleeClass(1, 1), striker);
    expect(resolved.damage).toBeCloseTo(BASE.damage * 2 * 1.5 * 3);
    expect(resolved.impulse).toBeCloseTo(BASE.impulse * 2 * 1.5);
    expect([...trace.keys()].sort()).toEqual(['melee.damage', 'melee.impulse']);
    expect(trace.get('melee.damage')?.steps.map(({ stage }) => stage)).toEqual(['attribute', 'modifier']);
  });
});
