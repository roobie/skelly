import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import type { ScenarioCitySite } from '@skelly/engine/internal/core/scenarioCity.ts';
import { decodeSave, encodeSave } from '@skelly/engine/save';
import { configFromUrl as readConfig, restoreConfig } from '@skelly/engine/session';
import { buildRunSite, createWorldSetup, makeScale, playerStartFromWorld } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { makeAttemptLayout } from './fixtures/attemptPolicy.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';
import { composedFixture, fixtureStart, fixtureStartRow } from './fixtures/scenario.ts';
import { configFromUrl, startedOn } from './fixtures/startupContent.ts';
import { capture, createRuntime, formatVersion, formatWorldOptions } from './snapshotTestSupport.ts';

it('selects the active authored layout policy and supplies none for a rowless diagnostic site', () => {
  const original = configFromUrl(new URLSearchParams());
  const layout = makeAttemptLayout();
  const start = {
    ...original.content.registry.starts.get(original.startId)!,
    id: 'fixture_policy_start',
    site: layout.id,
    defaultForSite: true as const,
  };
  const registry = {
    ...original.content.registry,
    layouts: new Map([[layout.id, layout]]),
    starts: new Map([...original.content.registry.starts, [start.id, start]]),
  };
  const content = { ...original.content, registry };
  const setup = (site: string, debug = false) => {
    const config = readConfig(new URLSearchParams(), { debug }, startedOn(content, site, debug), ragdollSweepViewer);
    expect(config.site).toBe(site);
    return createWorldSetup(config, new ChunkMeshes(config.scale.blockSize, registry), quietMesherSource());
  };
  expect(setup(layout.id).attemptPolicy).toEqual(layout.attemptPolicy);
  registry.layouts.set(layout.id, { ...layout, attemptPolicy: undefined });
  expect(setup(layout.id).attemptPolicy).toBeUndefined();
  expect(setup('weatheringTest', true).attemptPolicy).toBeUndefined();
});

it('builds authored rows unchanged by a debug profile, including a fixture named testHouse', () => {
  const original = configFromUrl(new URLSearchParams());
  const layout = { ...makeAttemptLayout(), id: 'testHouse' };
  const registry = { ...original.content.registry, layouts: new Map([[layout.id, layout]]) };
  for (const debug of [false, true]) {
    const site = buildRunSite({ ...original, site: layout.id, debug }, registry);
    expect(site).toBeInstanceOf(AuthoredSite);
    expect(site!.spawn).toEqual({ pos: layout.player.position, yaw: 0 });
  }
});

describe('selected start on a composed scenario', () => {
  const near = fixtureStartRow(fixtureStart(), { id: 'fixture_near_start' });
  const { defaultForSite: _default, ...far } = fixtureStartRow(
    { ...fixtureStart(), cell: [-1, -1], spawn: [3, 7, 2] },
    { id: 'fixture_far_start' },
  );
  const { profile, registry } = composedFixture([near, far]);
  const original = configFromUrl(new URLSearchParams());
  const build = (startId: string) => buildRunSite({ ...original, site: profile.id, startId }, registry);

  it('places each selected start by its own row, not by the site default', () => {
    const [nearPlan, farPlan] = [near, far].map(({ id }) => (build(id) as ScenarioCitySite).plan);
    expect(nearPlan!.candidates).not.toContainEqual(near.placement!.cell);
    expect(nearPlan!.candidates).toContainEqual(far.placement!.cell);
    expect(farPlan!.candidates).not.toContainEqual(far.placement!.cell);
    expect(farPlan!.candidates).toContainEqual(near.placement!.cell);
    expect(farPlan!.spawn).toEqual(farPlan!.composition!.start!.spawn);
    expect(nearPlan!.spawn).not.toEqual(farPlan!.spawn);
  });

  const debug = { ...far, id: 'fixture_debug_start', debugOnly: true as const };
  const content = {
    ...original.content,
    defaultStart: near.id,
    registry: { ...original.content.registry, starts: new Map([...registry.starts, [debug.id, debug]]) },
  };
  const current = { ...original, content, site: profile.id, startId: near.id };
  const saved = async () => {
    const bytes = await encodeSave(capture(createRuntime()), {
      generation: 1,
      version: formatVersion,
      worldOptions: { ...formatWorldOptions, site: profile.id, startId: far.id },
    });
    const decoded = await decodeSave(bytes, {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(content.registry, ...query),
    });
    return decoded.worldOptions;
  };

  it('restores the saved placement even when the current start selects the same site', async () => {
    const identity = await saved();
    const resumed = restoreConfig(identity, current, {}, 'continue');
    const { plan } = buildRunSite(resumed, registry) as ScenarioCitySite;
    const { plan: expected } = buildRunSite({ ...resumed, startId: far.id }, registry) as ScenarioCitySite;
    expect(plan.spawn).toEqual(expected.spawn);
    expect(plan.candidates).not.toContainEqual(far.placement!.cell);
  });

  it.each(['continue', 'replay'] as const)(
    'keeps the viewer crowd-wear choice through a %s restore',
    async (intent) => {
      const identity = await saved();
      for (const debugRun of [true, false]) {
        const viewer = readConfig(
          new URLSearchParams(),
          { debug: debugRun, crowdWear: false },
          content,
          ragdollSweepViewer,
        );
        const restored = restoreConfig(identity, viewer, {}, intent);
        expect(restored.hideCrowdWear).toBe(debugRun);
        expect(restored.startId).toBe(far.id);
      }
    },
  );

  it.each([
    { startId: far.id, site: 'testHouse', reason: 'does not start on site' },
    { startId: debug.id, site: profile.id, reason: 'No admitted playable start' },
  ])('refuses an ineligible saved start before building $site', async ({ startId, site, reason }) => {
    const identity = await saved();
    expect(() => restoreConfig({ ...identity, startId, site }, current, {}, 'continue')).toThrow(reason);
  });

  it('refuses an absent start and a start that names another site', () => {
    const elsewhere = fixtureStartRow(null, { id: 'fixture_elsewhere_start', site: 'testHouse' });
    const mixed = { ...registry, starts: new Map([...registry.starts, [elsewhere.id, elsewhere]]) };
    for (const startId of ['fixture_absent_start', elsewhere.id]) {
      expect(() => buildRunSite({ ...original, site: profile.id, startId }, mixed)).toThrow('does not start on site');
    }
  });
});

describe('player start from world setup', () => {
  it('converts the generated metre-space spawn to a block-space body origin', () => {
    const start = playerStartFromWorld({ spawn: { pos: [12, 6, -3], yaw: 1.25 }, groundAt: () => 0 }, makeScale(0.5));
    expect(start).toEqual({ position: [24, 12.01, -6], yaw: 1.25 });
  });

  it('keeps debug x/z/yaw starts grounded and limited to fresh debug sessions', () => {
    const scale = makeScale(0.5);
    const setup = {
      spawn: { pos: [4, 7, 9] as [number, number, number], yaw: 0.25 },
      groundAt: (x: number, z: number) => x / 4 + z / 8,
    };
    const debugConfig = configFromUrl('', { debug: true, at: [12.5, -7.25, 90] });
    const start = playerStartFromWorld(setup, scale, debugConfig.debugStart);
    expect(start.position).toEqual([25, setup.groundAt(12.5, -7.25) / scale.blockSize + 0.01, -14.5]);
    expect(start.yaw).toBeCloseTo(Math.PI / 2);

    const noYawConfig = configFromUrl('', { debug: true, at: [12.5, -7.25] });
    expect(playerStartFromWorld(setup, scale, noYawConfig.debugStart).yaw).toBe(setup.spawn.yaw);

    const normalConfig = configFromUrl('', { at: [12.5, -7.25, 90] });
    expect(normalConfig.debugStart).toBeUndefined();
    const worldSpawn = { position: [8, 14.01, 18], yaw: 0.25 };
    expect(playerStartFromWorld(setup, scale, normalConfig.debugStart)).toEqual(worldSpawn);
    expect(playerStartFromWorld(setup, scale, debugConfig.debugStart, { restoring: true })).toEqual(worldSpawn);
  });
});
