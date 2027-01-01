import type { Registry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { foldSiteBounds, resolveStartBlockAtCell } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { RegistryReadMemo } from '@skelly/engine/internal/core/registryReads.ts';
import type { ComposedSiteDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const bank = 'fx_cover_bank';
const other = 'fx_cover_other';
const base = 'fx_cover_base';

/** Half-metre cells whose centres lie inside the 4 m by 3 m fixture bounds. */
const bounds = { x0: 0, x1: 4, z0: 0, z1: 3 };
const groundCells = 8 * 6;

type Profile =
  Registry['siteGeneration'] extends Map<string, infer E>
    ? E extends { vegetation: { regionProfiles: infer P } }
      ? P[keyof P]
      : never
    : never;

const mixOf = (fallback: string, ...surfaces: string[]): NonNullable<Profile['mix']> => ({
  reachMetres: 3,
  fallback,
  layers: surfaces.map((surface, seedSalt) => ({
    surface,
    wavelengthMetres: 4,
    seedSalt,
    octaves: 1,
    edgeAbove: 0.5,
    coreAbove: 0.5,
  })),
});

const registryWith = (profiles: Record<string, Partial<Profile>>): Registry => {
  const registry = baseRegistry();
  const sample = registry.blocks.find((block) => block.solid)!;
  for (const id of [bank, other, base]) {
    registry.blockIds.set(id, registry.blocks.length);
    registry.blocks.push({ ...sample, id, name: id });
  }
  const { regionProfiles } = claimed(registry.siteGeneration, 'authoredSite')!.vegetation;
  for (const [id, profile] of Object.entries(profiles)) {
    regionProfiles[id] = { density: 0, treeMix: ['young'], ...profile };
  }
  return registry;
};

const region = (profile: string) => ({
  profile,
  polygon: [
    [0, 0],
    [1, 0],
    [1, 1],
  ] as [number, number][],
});

const layoutOf = (registry: Registry, id: string, extra: Partial<SiteLayoutDef> = {}): string => {
  const sample = registry.layouts.values().next().value!;
  registry.layouts.set(id, {
    ...sample,
    id,
    bounds,
    buildings: [],
    vehicles: [],
    actors: [],
    hordes: [],
    tracks: [],
    paving: [],
    woodlands: [],
    cover: undefined,
    water: [],
    showroom: undefined,
    population: undefined,
    ...extra,
  });
  return id;
};

const rules = (...list: NonNullable<SiteLayoutDef['cover']>['rules']): NonNullable<SiteLayoutDef['cover']> => ({
  slopeStepMetres: 1,
  breakup: { wavelengthMetres: 10, heightMetres: 0, slope: 0, waterMetres: 0 },
  rules: list,
});

const countOf = (registry: Registry, site: string, block: string) =>
  foldSiteBounds(registry, site).bounds.blocks.get(block);

describe('the blocks a site has from its ground cover', () => {
  it('takes a mixed surface only from the cover of the site that names it', () => {
    const registry = registryWith({ wet: { surface: base, mix: mixOf(other, bank) } });
    const wet = layoutOf(registry, 'fx_wet_site', { woodlands: [region('wet')] });
    const dry = layoutOf(registry, 'fx_dry_site');
    expect(countOf(registry, wet, bank)).toBe(groundCells);
    expect(countOf(registry, wet, other)).toBe(groundCells);
    expect(countOf(registry, dry, bank)).toBeUndefined();
    // The mix replaces the profile's own surface on top, which only sets where the ground can be walked.
    expect(countOf(registry, wet, base)).toBeUndefined();
  });

  it('takes the surface of an unmixed profile in an explicit region that grows no trees', () => {
    const registry = registryWith({ bare: { surface: bank, density: 0 } });
    const site = layoutOf(registry, 'fx_bare_site', { woodlands: [region('bare')] });
    expect(countOf(registry, site, bank)).toBe(groundCells);
  });

  it('counts one top cell per ground cell however many layers and profiles name the block', () => {
    const registry = registryWith({
      wet: { mix: mixOf(bank, bank, bank) },
      bare: { surface: bank },
    });
    const site = layoutOf(registry, 'fx_twice_site', { woodlands: [region('wet'), region('bare')] });
    expect(countOf(registry, site, bank)).toBe(groundCells);
  });

  it('counts every cell whose centre the bounds admit, however their edges round', () => {
    const registry = registryWith({ bare: { surface: bank } });
    // Centres at -0.75 and -0.25 lie in the bounds, whose far edge is the next number above -0.25.
    const site = layoutOf(registry, 'fx_edge_site', {
      bounds: { x0: -1, x1: -0.249_999_999_999_999_97, z0: 0, z1: 0.5 },
      woodlands: [region('bare')],
    });
    expect(countOf(registry, site, bank)).toBe(2);
  });

  it('counts no class behind a rule that is certain to win on the site', () => {
    const registry = registryWith({ high: { surface: other }, low: { surface: bank } });
    // Nowhere on a site without water is near it.
    const site = layoutOf(registry, 'fx_shadowed_site', {
      cover: rules(
        { id: 'inland', when: { waterMetres: { atLeast: 1 } }, classes: ['high'] },
        { id: 'rest', classes: ['low'] },
      ),
    });
    expect(countOf(registry, site, other)).toBe(groundCells);
    expect(countOf(registry, site, bank)).toBeUndefined();
  });

  it('counts no mix layer whose thresholds its noise can never pass', () => {
    const mix = mixOf(other, bank);
    const registry = registryWith({
      wet: { mix: { ...mix, layers: mix.layers.map((layer) => ({ ...layer, edgeAbove: 1, coreAbove: 1 })) } },
    });
    const site = layoutOf(registry, 'fx_barren_site', { woodlands: [region('wet')] });
    expect(countOf(registry, site, other)).toBe(groundCells);
    expect(countOf(registry, site, bank)).toBeUndefined();
  });

  it('adds the cover to another finite source and leaves an unlimited one unlimited', () => {
    const registry = registryWith({ bare: { surface: bank }, paved: { surface: other } });
    registry.templates.set('fx_cover_tpl', {
      id: 'fx_cover_tpl',
      lootContext: { tier: 'Tier1', usage: ['Residential'] },
      size: [1, 1, 1],
      palette: { b: bank },
      layers: [['b']],
    });
    const site = layoutOf(registry, 'fx_sources_site', {
      woodlands: [region('bare'), region('paved')],
      buildings: [{ template: 'fx_cover_tpl', position: [1, 0, 1], rotation: 0 }],
      paving: [{ rect: bounds, surface: other }],
    });
    expect(countOf(registry, site, bank)).toBe(groundCells + 1);
    expect(countOf(registry, site, other)).toBe('unbounded');
  });

  it('takes every class a relief rule can give, and none that needs water the site lacks', () => {
    const registry = registryWith({
      shore: { surface: bank },
      high: { surface: other },
      low: { surface: base },
    });
    const cover = rules(
      { id: 'shore', when: { waterMetres: { below: 2 } }, classes: ['shore'] },
      { id: 'rest', classes: ['high', 'low'], splitWavelengthMetres: 8 },
    );
    const dry = layoutOf(registry, 'fx_dry_rules', { cover });
    const wet = layoutOf(registry, 'fx_wet_rules', {
      cover,
      water: [
        {
          level: 0,
          shore: 1,
          polygon: [
            [1, 1],
            [2, 1],
            [2, 2],
          ],
        },
      ],
    });
    expect(countOf(registry, dry, bank)).toBeUndefined();
    expect(countOf(registry, dry, other)).toBe(groundCells);
    expect(countOf(registry, dry, base)).toBe(groundCells);
    expect(countOf(registry, wet, bank)).toBe(groundCells);
  });

  it('keeps an explicit region that a water rule could never give', () => {
    const registry = registryWith({ shore: { surface: bank }, high: {} });
    const site = layoutOf(registry, 'fx_painted', {
      cover: rules(
        { id: 'shore', when: { waterMetres: { below: 2 } }, classes: ['shore'] },
        { id: 'rest', classes: ['high'] },
      ),
      woodlands: [region('shore')],
    });
    expect(countOf(registry, site, bank)).toBe(groundCells);
  });

  it('counts the cover of a composed site', () => {
    const registry = registryWith({ bare: { surface: bank } });
    const sample = [...registry.scenarios.values()].find(
      (scenario): scenario is ComposedSiteDef => scenario.kind === 'composedSite',
    )!;
    registry.scenarios.set('fx_composed_cover', {
      ...sample,
      id: 'fx_composed_cover',
      bounds,
      asks: [],
      links: [],
      woodlands: [region('bare')],
      cover: undefined,
    });
    expect(countOf(registry, 'fx_composed_cover', bank)).toBe(groundCells);
  });

  it('keeps an ablated cover block out of a memoized fold and back in the next one', () => {
    const registry = registryWith({ bare: { surface: bank } });
    const site = layoutOf(registry, 'fx_ablated_site', { woodlands: [region('bare')] });
    const memo = new RegistryReadMemo();
    const read = (withoutSources?: ReadonlySet<string>) =>
      foldSiteBounds(registry, site, { memo, withoutSources }).bounds.blocks.get(bank);
    expect(read()).toBe(groundCells);
    expect(read(new Set([`block:${bank}`]))).toBeUndefined();
    expect(read()).toBe(groundCells);
  });

  it('offers a start fire or damage on open ground every surface the cover can put there', () => {
    const registry = registryWith({ wet: { surface: base, mix: mixOf(other, bank) } });
    const site = layoutOf(registry, 'fx_start_site', { woodlands: [region('wet')] });
    const start = {
      ...registry.starts.values().next().value!,
      site,
      fires: [{ cell: [1, 1, 1] as [number, number, number], strength: 1 }],
    };
    const blocks = resolveStartBlockAtCell(registry, start)!([1, 1, 1]);
    expect(blocks).toContain(bank);
    expect(blocks).toContain(other);
    expect(blocks).not.toContain(base);
  });

  it('offers a start none of the cover that cannot reach its cell', () => {
    // The region ends a metre east of the origin, and its ragged edge strays a metre at most.
    const registry = registryWith({
      wet: { mix: mixOf(other, bank), edge: { wavelengthMetres: 4, variationMetres: 1 } },
    });
    const site = layoutOf(registry, 'fx_far_site', { woodlands: [region('wet')] });
    const start = {
      ...registry.starts.values().next().value!,
      site,
      fires: [{ cell: [1, 1, 1] as [number, number, number], strength: 1 }],
    };
    const blocksAt = resolveStartBlockAtCell(registry, start)!;
    // Just outside the outline, within what the edge can stray.
    expect(blocksAt([2, 1, 0])).toContain(bank);
    // Far from the region, and off the site altogether.
    expect(blocksAt([7, 1, 5])).not.toContain(bank);
    expect(blocksAt([1, 1, 20])).not.toContain(bank);
  });

  it('reports a count too large to hold as overflow', () => {
    const registry = registryWith({ bare: { surface: bank } });
    const site = layoutOf(registry, 'fx_huge_site', {
      bounds: { x0: 0, x1: 1e300, z0: 0, z1: 1 },
      woodlands: [region('bare')],
    });
    expect(countOf(registry, site, bank)).toBe('overflow');
  });
});
