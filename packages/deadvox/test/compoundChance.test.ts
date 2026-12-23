// A compound ask with a chance, over a small site: which seeds ask for it, and what an absent one leaves behind. Why a
// compound may have one: `docs/decisions/0010-composed-sites.md`, "Occasional compounds".
import { composedSiteIssues, composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import { describe, expect, it } from 'vitest';
import { notPlaced } from '../src/siteMapInspect.ts';
import { CELL, fill, HUT, load, scenarioWith } from './fixtures/fillSite.ts';

/** Seeds enough that a half chance draws both ways; each case checks that it did. */
const SEEDS = Array.from({ length: 24 }, (_unused, index) => index + 1);

const yard = (patch: Record<string, unknown> = {}) => ({
  kind: 'compound' as const,
  id: 'yard',
  chance: 0.5,
  cellMetres: CELL,
  size: [16, 16] as [number, number],
  children: [{ id: 'hut', template: HUT, at: [6, 6], rotation: 0 }],
  ...patch,
});

/** The site with those asks before its fill, loaded. */
const composing = (...asks: unknown[]) => {
  const scenario = scenarioWith([...asks, fill()]);
  const { registry, issues } = load(scenario);
  if (issues.length > 0) {
    throw new Error(`the fixture site does not load: ${issues.map(({ message }) => message).join('; ')}`);
  }
  return (seed: number) => composeLayout(seed, registry, scenario);
};

const stands = (compose: ReturnType<typeof composing>, id: string): boolean[] =>
  SEEDS.map((seed) => compose(seed).composition.compounds.some(({ ask }) => ask === id));

describe('a compound with a chance', () => {
  it('stands on some seeds, and on the others leaves the site as though it were never asked for', () => {
    const asked = composing(yard());
    const unasked = composing();
    const seen = new Set<boolean>();
    for (const seed of SEEDS) {
      const { layout, composition, reservations } = asked(seed);
      const drawn = composition.compounds.length > 0;
      expect(composition.absent, `seed ${seed}`).toEqual(drawn ? [] : ['yard']);
      if (!drawn) {
        const without = unasked(seed);
        expect(layout, `seed ${seed} builds as without it`).toEqual(without.layout);
        expect(reservations, `seed ${seed} reserves as without it`).toEqual(without.reservations);
      }
      seen.add(drawn);
    }
    expect([...seen].sort()).toEqual([false, true]);
  });

  it('is drawn apart from every other ask, whichever are added and in whatever order', () => {
    const alone = stands(composing(yard()), 'yard');
    const other = yard({ id: 'other' });
    expect(stands(composing(yard(), other), 'yard')).toEqual(alone);
    expect(stands(composing(other, yard()), 'yard')).toEqual(alone);
    expect(stands(composing(other, yard()), 'other'), 'the two do not share one draw').not.toEqual(alone);
  });

  it('still refuses the site on a seed that draws it where nothing can take it', () => {
    // No cell lies as far from the home as the curve starts.
    const beyond = {
      from: 'home',
      curve: [
        [500, 1],
        [600, 1],
      ],
    };
    const compose = composing(yard({ distance: beyond }));
    const drawn = stands(composing(yard()), 'yard');
    expect(new Set(drawn).size).toBe(2);
    SEEDS.forEach((seed, index) => {
      if (drawn[index]) {
        expect(() => compose(seed), `seed ${seed}`).toThrow('ask "yard"');
      } else {
        expect(compose(seed).composition.absent).toEqual(['yard']);
      }
    });
  });

  it('is listed by the map as absent on a seed that left it out, apart from what failed to place', () => {
    const compose = composing(yard());
    const lists = SEEDS.map((seed) => {
      const { composition } = compose(seed);
      const entries = notPlaced({ composition, refusal: undefined });
      return [composition.absent.length, entries.filter(({ kind }) => kind === 'absent').length];
    });
    expect(lists.every(([absent, listed]) => absent === listed)).toBe(true);
    expect(lists.some(([, listed]) => listed === 1)).toBe(true);
  });

  it('is nothing a start may name, since a run may lack it', () => {
    const gated = yard({ children: [{ id: 'gate', template: 'fixture_gate', at: [0, 3], rotation: 0, part: 'gate' }] });
    const scenario = { ...scenarioWith([gated]), start: { ask: 'yard', child: 'hut', stand: 'door' as const } };
    const { registry } = load(scenarioWith([yard()]));
    const named = composedSiteIssues(registry, scenario).filter(([, message]) => message.includes('has a chance'));
    expect(named.map(([path]) => path)).toEqual(['.start.ask']);
  });
});
