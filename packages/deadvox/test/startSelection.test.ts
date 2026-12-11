import type { StartDef } from '@skelly/engine/internal/core/schema/starts.ts';
import { gameTimeOfDay } from '@skelly/engine/internal/core/time.ts';
import {
  configFromUrl,
  makeConfig,
  requireStart,
  startConfigFromUrl,
  startForSite,
  startRefusal,
} from '@skelly/engine/session';
import { expect, it } from 'vitest';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { fixtureReentry } from './fixtures/debugStarts.ts';
import { content } from './fixtures/startupContent.ts';

const makeStart = (overrides: Partial<StartDef> = {}): StartDef => ({
  id: 'fixture_start_entry',
  reentry: fixtureReentry(),
  site: 'city',
  defaultForSite: true,
  seed: 27,
  storeys: 3,
  density: 0.25,
  startTimeGameTimeOfDay: gameTimeOfDay(456),
  kit: [],
  wounds: [],
  skills: {},
  recipes: [],
  abilities: [],
  pools: [],
  ...overrides,
});
const fixture = () => {
  const entry = makeStart();
  const forest = makeStart({ id: 'fixture_start_forest', site: 'forest', seed: 31, storeys: 2, density: null });
  return {
    ...content,
    defaultStart: entry.id,
    registry: { ...content.registry, starts: new Map([entry, forest].map((row) => [row.id, row])) },
  };
};

it('takes the default run from the admitted entry rather than a runtime scenario identity', () => {
  const supplied = fixture();
  const row = supplied.registry.starts.get(supplied.defaultStart)!;
  const config = configFromUrl(new URLSearchParams(), {}, supplied, ragdollSweepViewer);
  expect(config.startId).toBe(row.id);
  expect(config.site).toBe(row.site);
  expect(config.seed).toBe(row.seed);
  expect(config.storeys).toBe(row.storeys);
  expect(config.density).toBe(row.density);
  expect(config.start).toBe(row.startTimeGameTimeOfDay);
  expect(makeConfig(8, 96, supplied).site).toBe(row.site);
});

it('projects a start mod generated-site start and gives the hash seed precedence', () => {
  const supplied = fixture();
  const row = startForSite(supplied, 'forest');
  const started = { ...supplied, startModStart: row.id };
  const defaults = configFromUrl(new URLSearchParams(), {}, started, ragdollSweepViewer);
  expect(defaults.startId).toBe(row.id);
  expect(defaults.site).toBe(row.site);
  expect(defaults.seed).toBe(row.seed);
  expect(defaults.storeys).toBe(row.storeys);
  expect(defaults.start).toBe(row.startTimeGameTimeOfDay);
  expect(configFromUrl(new URLSearchParams(), { seed: 44 }, started, ragdollSweepViewer).seed).toBe(44);
});

it('returns a link-start refusal instead of synthesizing a configuration', () => {
  const supplied = fixture();
  const missingEntry = startConfigFromUrl(
    new URLSearchParams(),
    {},
    { ...supplied, defaultStart: undefined },
    ragdollSweepViewer,
  );
  expect(startRefusal(missingEntry)).toBe(true);
  const absent = startConfigFromUrl(
    new URLSearchParams(),
    {},
    { ...supplied, startModStart: 'fixture_absent_start' },
    ragdollSweepViewer,
  );
  expect(startRefusal(absent)).toBe(true);
  expect(() => makeConfig(8, 96, { ...supplied, defaultStart: undefined })).toThrow('entry default missing');
});

it('requires a single normal site default and protects debug-only row selection', () => {
  const supplied = fixture();
  const debug = makeStart({ id: 'fixture_start_debug', debugOnly: true, defaultForSite: undefined });
  supplied.registry.starts.set(debug.id, debug);
  expect(() => requireStart(supplied, debug.id)).toThrow('No admitted playable start');
  expect(requireStart(supplied, debug.id, true)).toBe(debug);
  expect(startForSite(supplied, debug.site).id).toBe(supplied.defaultStart);
  const duplicate = makeStart({ id: 'fixture_start_duplicate' });
  supplied.registry.starts.set(duplicate.id, duplicate);
  expect(() => startForSite(supplied, duplicate.site)).toThrow('one authored default start');
});
