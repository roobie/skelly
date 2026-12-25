import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  analyzeFiles,
  compareRuntimeTemporalCounts,
  mixedArithmeticFindings,
  runtimeTemporalCounts,
  temporalCatalogueFindings,
  temporalNameFindings,
} from '../tools/time-lint.mjs';

const fixture = (name: string) => `test/fixtures/time-lint/${name}`;
const FIELD_NAME = /"([^"]+)"/;

describe('time lint boundary and naming rules', () => {
  it('rejects a Real clock source in a simulation dependency', () => {
    const findings = analyzeFiles([fixture('real-source.ts')]);
    expect(findings.some((finding) => finding.includes('performance'))).toBe(true);
    expect(findings.some((finding) => finding.includes('AudioContext.currentTime'))).toBe(true);
  });

  it('requires a clock immediately before the unit token and ignores ordinal seconds', () => {
    const findings = temporalNameFindings(
      'fixture.json',
      `{
        "duration": 3,
        "fooSeconds": 1,
        "fooPerHour": 2,
        "rpm": 3,
        "fooMs": 4,
        "fooRpm": 5,
        "fooMsReal": 6,
        "first": 7,
        "second": 8,
        "secondary": 9,
        "durationSimSeconds": 10,
        "roundsPerSimMinute": 11,
        "renderGameTimeOfDay": 12,
        "fooSimSecondsPerHour": 13,
        "gameTimeOfDayMs": 14,
        "hour": 15,
        "minute": 16,
        "gameHourOfDay": 17,
        "gameMinute": 18
      }`,
      'json',
    );
    expect(findings.map((finding) => finding.match(FIELD_NAME)?.[1])).toEqual([
      'duration',
      'fooSeconds',
      'fooPerHour',
      'rpm',
      'fooMs',
      'fooRpm',
      'fooMsReal',
      'fooSimSecondsPerHour',
      'gameTimeOfDayMs',
      'hour',
      'minute',
    ]);
  });

  it('asks no clock of an energy in watt-hours, and still asks one of the hour beside it', () => {
    const source = JSON.stringify({ litresPerKilowattHour: 1, capacityWattHours: 2, kilowattHoursPerHour: 3 });
    expect(
      temporalNameFindings('fixture.json', source, 'json').map((finding) => finding.match(FIELD_NAME)?.[1]),
    ).toEqual(['kilowattHoursPerHour']);
  });

  it('accepts the motion export seconds only as the duration of a timeline leg', () => {
    const legs = JSON.stringify({ legs: [{ to: 'open', seconds: 0.1 }] });
    expect(temporalNameFindings('fixture.json', legs, 'json')).toEqual([]);
    const elsewhere = JSON.stringify({ load: { seconds: 0.1 } });
    expect(
      temporalNameFindings('fixture.json', elsewhere, 'json').map((finding) => finding.match(FIELD_NAME)?.[1]),
    ).toEqual(['seconds']);
  });

  it('treats asset-path keys as identities while still checking the fields beneath them', () => {
    const valid = JSON.stringify({ 'assets/models/fixture_timer.glb': { materials: ['fixture_material'] } });
    expect(temporalNameFindings('fixture.json', valid, 'json')).toEqual([]);
    const invalid = JSON.stringify({ 'assets/models/fixture_sim_seconds.glb': { duration: 1 } });
    expect(
      temporalNameFindings('fixture.json', invalid, 'json').map((finding) => finding.match(FIELD_NAME)?.[1]),
    ).toEqual(['duration']);
    expect(temporalCatalogueFindings(['fixture.json'], () => invalid)).toEqual([]);
  });

  it('recognizes authored inventory handling durations and rejects missing clocks', () => {
    const source = readFileSync('../mods/skelly.inventory/inventory.json', 'utf8');
    const data = JSON.parse(source) as { inventory: { handling: Record<string, unknown> }[] };
    // The handling block also holds the skills feeding it; only its durations carry clocks.
    const handling = Object.fromEntries(
      Object.entries(data.inventory[0]!.handling).filter(([, value]) => typeof value === 'number'),
    );
    expect(Object.keys(handling).length).toBeGreaterThan(0);
    expect(temporalNameFindings('inventory.json', source, 'json')).toEqual([]);
    expect(temporalCatalogueFindings(['inventory.json'], () => source)).toEqual([]);
    const missingClocks = Object.fromEntries(
      Object.entries(handling).map(([name, value]) => [name.replace('Sim', ''), value]),
    );
    const findings = temporalNameFindings('fixture.json', JSON.stringify(missingClocks), 'json');
    expect(findings.map((finding) => finding.match(FIELD_NAME)?.[1])).toEqual(Object.keys(missingClocks));
  });

  it('catalogues action phases in standalone model records and packs without allowing unknown phases', () => {
    const action = {
      hand: { durationSimSeconds: 1, legs: [{ to: 'open', seconds: 0.1 }] },
      fire: { durationSimSeconds: 1, legs: [{ to: 'open', seconds: 0.1 }] },
      roundsPerSimMinute: 60,
    };
    for (const [file, data] of [
      ['fixture.model.json', { gun: { action } }],
      ['fixture-pack.json', { models: [{ gun: { action } }] }],
    ] as const) {
      expect(temporalCatalogueFindings([file], () => JSON.stringify(data))).toEqual([]);
      const unknown = { ...action, hand: { ...action.hand, fixtureSimSeconds: 1 } };
      const invalid = file.endsWith('.model.json')
        ? { gun: { action: unknown } }
        : { models: [{ gun: { action: unknown } }] };
      const findings = temporalCatalogueFindings([file], () => JSON.stringify(invalid));
      expect(findings).toHaveLength(1);
      expect(findings[0]).toContain('fixtureSimSeconds');
    }
  });

  it('catalogues temporal values under data-named methods without admitting unknown fields or neighbouring records', () => {
    const method = 'fixture_method';
    const door = {
      methods: { [method]: { timeSimSeconds: 1, strikeIntervalSimSeconds: 1 } },
    };
    const check = (value: unknown) => temporalCatalogueFindings(['fixture.json'], () => JSON.stringify(value));
    expect(check({ furniture: [{ door }] })).toEqual([]);
    expect(check({ furniture: [{ door: { ...door, other: door.methods } }] })).toHaveLength(2);
    expect(check({ furniture: [{ door: { methods: { [method]: { unknownSimSeconds: 1 } } } }] })).toHaveLength(1);
  });

  it('rejects arithmetic that combines branded clocks', () => {
    const source = readFileSync(fixture('mixed-clocks.ts'), 'utf8');
    expect(mixedArithmeticFindings(fixture('mixed-clocks.ts'), source)).toHaveLength(1);
  });

  it('ratchets new ambiguous runtime names and requires fixed entries to leave the baseline', () => {
    const file = fixture('runtime-ambiguous.ts');
    const observed = runtimeTemporalCounts([file]);
    const baseline = [{ file, name: 'time', count: 1 }];
    expect(compareRuntimeTemporalCounts(observed, baseline)).toEqual([]);
    expect(compareRuntimeTemporalCounts([{ file, name: 'time', count: 2 }], baseline)).toEqual([
      { kind: 'new', file, name: 'time', count: 1 },
    ]);
    expect(compareRuntimeTemporalCounts([], baseline)).toEqual([{ kind: 'stale', file, name: 'time', count: 1 }]);
  });
});
