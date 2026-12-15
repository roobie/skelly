import { describe, expect, it } from 'vitest';
import { censusArgs } from '../tools/lootCensus.ts';
import { type CensusPoint, renderCensus, renderFocusedCensus, tierDifferences } from '../tools/lootCensusReport.ts';

const point = (fields: Partial<CensusPoint> & Pick<CensusPoint, 'seed' | 'building'>): CensusPoint => ({
  placement: 0,
  distance: 0,
  destinationClass: 'fixture_pool',
  channel: 'container',
  at: [0, 0, 0],
  usage: ['Industrial'],
  placedTier: 'Tier1',
  lowerTiers: false,
  declaredTier: 'Tier1',
  handedTier: 'Tier1',
  supply: 'table',
  rolls: [{ item: 'fixture_item', count: 1, tier: 'Tier1', category: 'misc' }],
  ...fields,
});

describe('loot census report', () => {
  const kept = point({ seed: 1, building: 'fixture_kept', placedTier: 'Tier2', declaredTier: 'Tier2' });
  const lost = point({ seed: 1, building: 'fixture_lost', declaredTier: 'Tier3', at: [4, 0, 2] });
  const later = point({ seed: 2, building: 'fixture_kept', placedTier: 'Tier2', declaredTier: 'Tier2' });

  it('picks out exactly the points placed at a tier other than the one declared', () => {
    expect(tierDifferences([kept, lost, later])).toEqual([lost]);
  });

  it('prints the same report whatever order the points arrive in', () => {
    const run = { start: 'fixture', site: 'fixture', seeds: [1, 2] };
    const report = renderCensus({ ...run, points: [kept, lost, later] });
    expect(report, 'the report lists the fixture buildings').toContain('fixture_lost');
    expect(renderCensus({ ...run, points: [later, lost, kept] })).toBe(report);
  });
});

describe('focused loot census', () => {
  const run = { start: 'fixture', site: 'fixture', seeds: [1, 2, 3] };
  const base = point({ seed: 1, building: 'fixture_shop', placedTier: 'Tier2', distance: 100 });
  const roll = base.rolls[0]!;
  const points = [
    { ...base, supply: 'fixed', rolls: [roll, { ...roll, count: 3 }, { ...roll, item: 'other' }] },
    { ...base, placement: 1, distance: 101 },
    { ...base, seed: 2, rolls: [] },
    { ...base, seed: 2, placement: 1, distance: 99.9 },
  ];

  it('sums stacks but counts hits once per point and seed, including dry points only in denominators', () => {
    const report = renderFocusedCensus({ ...run, points }, ['fixture_item', 'missing']);
    expect(report).toContain('| fixture_item | Tier1 | 6 | 3/4 | 2/3 |');
    expect(report).toContain('| fixture_item | fixture_pool | fixture_shop | Tier2 | 100–200 | 5 | 2/3 | 1/3 | 2/3 |');
    expect(report).toContain('| fixture_item | fixture_pool | fixture_shop | Tier2 | 0–100 | 1 | 1/1 | 1/3 | 1/3 |');
    expect(report).toContain('| missing | — | 0 | 0/4 | 0/3 |');
    expect(report).toContain('| fixture_item | 3 | miss |');
    expect(renderCensus({ ...run, points })).toContain('| fixture_item | Tier1 | misc | 6 |');
  });

  it('chooses the nearest matching placement, breaking ties by index regardless of point order', () => {
    const rows = [...points, { ...base, placement: 2 }, { ...base, placement: 3, distance: 90, rolls: [] }];
    const report = renderFocusedCensus({ ...run, points: rows }, ['fixture_item']);
    expect(report).toContain('| fixture_item | 1 | fixture_pool | fixture_shop | 0 | 100.0 |');
    expect(renderFocusedCensus({ ...run, points: rows.reverse() }, ['fixture_item'])).toBe(report);
  });
});

describe('loot census arguments', () => {
  it('keeps distinct requested items in order', () => {
    expect(
      censusArgs(['--start', 'fixture', '--seed', '1', '--item', 'b', '--item', 'a', '--item', 'b'])?.items,
    ).toEqual(['b', 'a']);
  });

  it('refuses a seed given twice, which would count one site twice', () => {
    expect(censusArgs(['--start', 'fixture', '--seed', '1', '--seed', '2'])?.seeds).toEqual([1, 2]);
    expect(censusArgs(['--start', 'fixture', '--seed', '1', '--seed', '1'])).toBeUndefined();
  });
});
