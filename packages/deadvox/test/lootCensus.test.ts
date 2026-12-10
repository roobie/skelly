import { describe, expect, it } from 'vitest';
import { censusArgs } from '../tools/lootCensus.ts';
import { type CensusPoint, renderCensus, tierDifferences } from '../tools/lootCensusReport.ts';

const point = (fields: Partial<CensusPoint> & Pick<CensusPoint, 'seed' | 'building'>): CensusPoint => ({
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

describe('loot census arguments', () => {
  it('refuses a seed given twice, which would count one site twice', () => {
    expect(censusArgs(['--start', 'fixture', '--seed', '1', '--seed', '2'])?.seeds).toEqual([1, 2]);
    expect(censusArgs(['--start', 'fixture', '--seed', '1', '--seed', '1'])).toBeUndefined();
  });
});
