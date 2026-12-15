import { describe, expect, it } from 'vitest';
import { buildRegistry } from '../src/content.ts';
import type { DamageKindDef } from '../src/core/content.ts';
import { resolveBodyStrike, resolveMeleeStrike } from '../src/core/meleeStrike.ts';
import { ATTRIBUTE_AVERAGE, type EffectActor, type EffectTrace } from '../src/core/modifiers.ts';
import { resolvePlayerMeleeWeapon } from '../src/game/melee.ts';

const BASE = { damage: 10, impulse: 4 };
const curve = (damageExponent: number, impulseExponent: number) => ({
  damage: { strength: { exponent: damageExponent } },
  impulse: { strength: { exponent: impulseExponent } },
});
const meleeKind = (damageExponent: number, impulseExponent: number): DamageKindDef => ({
  id: 'fixture_kind',
  class: 'melee',
  attributes: curve(damageExponent, impulseExponent),
});
const bodyOnly = { id: 'fixture_bite', body: { damageKind: 'fixture_kind', damage: 1, impulse: 0 } };
const strong = (strength: number): EffectActor => ({ attributes: { strength } });
const refusals = (data: object) => buildRegistry([{ source: 'fixture.json', data }]).issues;

describe('a body-only melee class', () => {
  const classRefusals = (row: object) =>
    refusals({ damageKinds: [{ id: 'fixture_kind', class: 'melee' }], meleeClasses: [row] });

  it('refuses a swing field, which nothing reads on its path', () => {
    const issues = classRefusals({ ...bodyOnly, headDamageMultiplier: 2 });
    expect(issues.map(({ path }) => path)).toEqual(['meleeClasses[0]']);
  });

  it('is not refused for its own shape', () => {
    expect(classRefusals(bodyOnly)).toEqual([]);
  });
});

describe('a damage kind', () => {
  it('refuses an attribute curve on a non-melee kind, which no strike reads', () => {
    const kind = (row: object) => refusals({ damageKinds: [{ id: 'fixture_kind', ...row }] });
    expect(kind({ class: 'melee', attributes: curve(1, 1) })).toEqual([]);
    expect(kind({ class: 'non-melee', attributes: curve(1, 1) }).map(({ path }) => path)).toEqual(['damageKinds[0]']);
  });
});

describe('resolveMeleeStrike', () => {
  it('leaves the base strike at the average attribute and for a striker without attributes', () => {
    expect(resolveMeleeStrike(BASE, meleeKind(1, 1), strong(ATTRIBUTE_AVERAGE))).toEqual(BASE);
    expect(resolveMeleeStrike(BASE, meleeKind(1, 1), {})).toEqual(BASE);
    expect(resolveMeleeStrike(BASE, undefined, strong(2 * ATTRIBUTE_AVERAGE))).toEqual(BASE);
  });

  it('raises both damage and impulse for a stronger striker and lowers both for a weaker one', () => {
    const average = resolveMeleeStrike(BASE, meleeKind(1, 1), {});
    const stronger = resolveMeleeStrike(BASE, meleeKind(1, 1), strong(1.5 * ATTRIBUTE_AVERAGE));
    const weaker = resolveMeleeStrike(BASE, meleeKind(1, 1), strong(0.5 * ATTRIBUTE_AVERAGE));
    expect(stronger.damage).toBeGreaterThan(average.damage);
    expect(stronger.impulse).toBeGreaterThan(average.impulse);
    expect(weaker.damage).toBeLessThan(average.damage);
    expect(weaker.impulse).toBeLessThan(average.impulse);
  });

  it('changes damage without impulse when only the damage exponent differs', () => {
    const striker = strong(2 * ATTRIBUTE_AVERAGE);
    const steep = resolveMeleeStrike(BASE, meleeKind(1, 1), striker);
    const shallow = resolveMeleeStrike(BASE, meleeKind(0.5, 1), striker);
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
    const resolved = resolveMeleeStrike(BASE, meleeKind(1, 1), striker);
    expect(resolved.damage).toBeCloseTo(BASE.damage * 2 * 1.5 * 3);
    expect(resolved.impulse).toBeCloseTo(BASE.impulse * 2 * 1.5);
    expect([...trace.keys()].sort()).toEqual(['melee.damage', 'melee.impulse']);
    expect(trace.get('melee.damage')?.steps.map(({ stage }) => stage)).toEqual(['attribute', 'modifier']);
  });
});

describe('the strike curve of a damage kind', () => {
  it("scales a player's swing and an enemy's body strike of that kind by the same factor", () => {
    const { registry, issues } = buildRegistry([
      {
        source: 'fixture.json',
        data: {
          damageKinds: [meleeKind(0.5, 2)],
          meleeClasses: [{ ...bodyOnly, body: { ...bodyOnly.body, damage: 6, impulse: 3 } }],
        },
      },
    ]);
    expect(issues).toEqual([]);
    const striker = strong(2 * ATTRIBUTE_AVERAGE);
    const enemy = resolveBodyStrike(registry, bodyOnly.id, striker);
    const swing = { damage: 10, impulse: 5, reach: 1, cooldown: 1, contactFraction: 0.5, windupCapSimSeconds: 0.2 };
    const player = resolvePlayerMeleeWeapon(
      { ...swing, stamina: 1, motion: 'swing', type: 'fixture_kind' },
      { defaults: undefined, damageKinds: registry.damageKinds },
      striker,
      1,
    );
    expect(enemy.damage / 6).toBeCloseTo(2 ** 0.5);
    expect(player.damage / swing.damage).toBeCloseTo(2 ** 0.5);
    expect(enemy.impulse / 3).toBeCloseTo(4);
    expect(player.impulse / swing.impulse).toBeCloseTo(4);
  });
});
