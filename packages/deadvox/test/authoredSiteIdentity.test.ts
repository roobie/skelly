import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { isReviewSite } from '@skelly/engine/session';
import { expect, it } from 'vitest';
import { makeAttemptLayout } from './fixtures/attemptPolicy.ts';

it('admits a scene name only while its authored row is available', () => {
  const layout = makeAttemptLayout({ id: 'testHouse' });
  const registry = { layouts: new Map<string, SiteLayoutDef>(), scenarios: new Map() };
  expect(isReviewSite(layout.id, registry)).toBe(false);
  registry.layouts.set(layout.id, layout);
  expect(isReviewSite(layout.id, registry)).toBe(true);
});

it('admits a generated site without authored rows, the weathering test only in a debug run', () => {
  const registry = { layouts: new Map<string, SiteLayoutDef>(), scenarios: new Map() };
  expect(isReviewSite('city', registry)).toBe(true);
  expect(isReviewSite('weatheringTest', registry)).toBe(false);
  expect(isReviewSite('weatheringTest', registry, true)).toBe(true);
});
