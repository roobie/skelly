import { buildCityPlan, cityGridOf } from '@skelly/engine/internal/core/cityPlan.ts';
import type { Underground } from '@skelly/engine/internal/core/cityUnderground.ts';
import { compileTemplate, type Placement } from '@skelly/engine/internal/core/templates.ts';
import { bundledModIdsFromUrl, selectBundledMods, startModFromUrl } from '@skelly/engine/packs';
import { configFromUrl, startForSite } from '@skelly/engine/session';
import { buildRunSite, CitySite, footprint, makeScale, TEMPLATE_BLOCK_SIZE } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { readPageUrl } from '../src/pageUrl.ts';
import { productModIntake } from '../src/product/mods.ts';
import { linkStartMod } from '../src/product/page.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { debugGameHref } from '../src/siteMapGameLink.ts';
import { drawnSite, siteMapContent, siteMapModel } from '../src/siteMapModel.ts';
import { readSiteMapUrl } from '../src/siteMapUrl.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { composedFixture, fixtureStart } from './fixtures/scenario.ts';
import { content } from './fixtures/startupContent.ts';
import { sweepGroup } from './sweeps.ts';

const mapPage = (query: Record<string, string>) => `https://example.test/skelly/map.html?${new URLSearchParams(query)}`;

const mapOf = (page: string) => {
  const state = readSiteMapUrl(new URL(page).searchParams);
  return siteMapModel(
    withReusedBuilds(() => siteMapContent(productModIntake, state)),
    state,
  );
};

/**
 * The site the game builds for a link, through the game's own selection and URL config, and what the map draws of it.
 */
const gameSite = (href: string) => {
  const url = new URL(href);
  const { query, hash, refused } = readPageUrl(url.search, url.hash);
  if (refused) {
    throw new Error(`The game refused the map's link: ${JSON.stringify(refused)}`);
  }
  const selection = withReusedBuilds(() =>
    selectBundledMods(productModIntake, bundledModIdsFromUrl(query), [], {
      startMod: startModFromUrl(query),
      debug: hash.debug === true,
    }),
  );
  if (selection.issues.length > 0) {
    throw new Error(`The game refused the link's content: ${JSON.stringify(selection.issues)}`);
  }
  const built = buildRunSite(configFromUrl(query, hash, selection.content, ragdollSweepViewer));
  const { layout, composition } = drawnSite(built, selection.content.registry);
  return { built, drawn: { layout, composition } };
};

const NAMES_START_MOD = /start mod/;
const NAMES_SITE = /no_such_site/;

const holdoutStartMod = () =>
  linkStartMod('test.holdout-start', { ...startForSite(content, 'holdout', true), id: 'test_holdout' });

/**
 * The composed layout the map draws for `page` and the one the game builds from the map's link. A composed site places
 * its buildings at build time, so an empty layout would mean the map skipped composing; the record names what placed
 * each building, so a missing record would compare equal on both sides.
 */
const composedOnBothSides = (site: string, seed: number, page: string) => {
  const map = mapOf(page);
  const link = debugGameHref(page, { start: map.start!, seed }, { x: 0, z: 0 });
  return {
    kind: map.content.registry.scenarios.get(site)?.kind,
    placed: map.layout?.buildings.length ?? 0,
    recorded: map.composition?.buildings.length,
    map: { layout: map.layout, composition: map.composition },
    game: gameSite(link).drawn,
  };
};

/** A look's small composed site, so the case pays for its content build and not for a whole production site. */
const SMALL_COMPOSED = { mod: 'skelly.deadvox.scenario.roads-look', site: 'roads_look' };

const metres = ({ x0, z0, x1, z1 }: { x0: number; z0: number; x1: number; z1: number }) => ({
  x0: x0 * TEMPLATE_BLOCK_SIZE,
  z0: z0 * TEMPLATE_BLOCK_SIZE,
  x1: x1 * TEMPLATE_BLOCK_SIZE,
  z1: z1 * TEMPLATE_BLOCK_SIZE,
});

const placedRect = (placement: Placement) => {
  const [width, depth] = footprint(placement);
  const [x, , z] = placement.origin;
  return { x0: x, z0: z, x1: x + width, z1: z + depth };
};

/**
 * The fixture city with one more building planned below ground, as the planner adds a city's underground. Planned first
 * when asked, ahead of a house with loot, so a drawn building's index is not its plan placement's.
 */
const fixtureCityWithUnderground = ({ belowFirst = false } = {}) => {
  const { profile, registry } = composedFixture();
  const floor = 32;
  const plan = buildCityPlan({
    seed: 8,
    registry,
    floor,
    grid: cityGridOf(registry, profile.city),
    scenario: profile,
    start: fixtureStart(),
  });
  const template = compileTemplate(registry, registry.templates.get('fixture_small_house')!);
  const below: Placement = { template, turn: 0, origin: [0, floor - template.size[1], 0] };
  const definition: Underground = {
    id: 'fixture_tunnel',
    assembly: template.id,
    position: [0, 0],
    turn: 0,
    mouths: [{ ladder: [0, 1, 0], upper: [0, 2, 0], lower: [0, 1, 0] }],
    ports: [{ id: 'service', outside: [0, 1, 0], threshold: [0, 1, 0], inside: [0, 1, 0] }],
  };
  const house: Placement = {
    template: compileTemplate(registry, registry.templates.get('fixture_house')!),
    turn: 0,
    origin: [200, floor, 200],
  };
  const buried = { role: 'underground', element: definition.id } as const;
  const lotOrigin = { role: 'lot', lot: 'fixture_house_lot' } as const;
  const site = new CitySite(8, registry, makeScale(TEMPLATE_BLOCK_SIZE), {
    ...plan,
    placements: belowFirst ? [below, house, ...plan.placements] : [...plan.placements, below],
    origins: belowFirst ? [buried, lotOrigin, ...plan.origins] : [...plan.origins, buried],
    underground: [{ definition, placement: below }],
  });
  return { site, registry, above: plan.placements, origins: plan.origins };
};

describe('site map model', () => {
  it('draws the composed layout the game builds from its link, for a start mod on a small composed site', () => {
    const seed = 11;
    const both = composedOnBothSides(
      SMALL_COMPOSED.site,
      seed,
      mapPage({ 'start-mod': SMALL_COMPOSED.mod, seed: String(seed) }),
    );
    expect(both.kind).toBe('composedSite');
    expect(both.placed).toBeGreaterThan(0);
    expect(both.recorded).toBe(both.placed);

    expect(both.game).toEqual(both.map);
  });

  it("draws a city's footprints in metres from its placements, leaving out those below ground", () => {
    const { site, registry, above, origins } = fixtureCityWithUnderground();
    expect(above.length).toBeGreaterThan(0);

    const { layout, composition } = drawnSite(site, registry);

    expect(composition).toBeUndefined();
    expect(layout?.buildings).toEqual(
      above.map((placement, index) => ({
        template: placement.template.id,
        origin: origins[index],
        rect: metres(placedRect(placement)),
      })),
    );
    expect(layout?.bounds).toEqual(metres(site.bounds));
    expect(layout?.cartography).toBe(site.publicCartography);
  });

  it("reads a city building's stock through its plan index, not the drawn index the underground shifts", () => {
    const { site, registry } = fixtureCityWithUnderground({ belowFirst: true });
    const { stock } = drawnSite(site, registry);
    if (stock.kind !== 'available') {
      throw new Error('A city furnishes its placements');
    }
    // The house with loot is drawn first and planned second, behind the underground placement, which has none.
    expect(site.buildingLoot(1).length).toBeGreaterThan(0);
    expect(stock.of(0).points.map(({ source }) => source)).toEqual(site.buildingLoot(1));
  });

  it('refuses a site other than the one its start mod starts on', () => {
    expect(() => mapOf(mapPage({ 'start-mod': SMALL_COMPOSED.mod, site: 'city' }))).toThrow(NAMES_START_MOD);
  });

  it('refuses a site the loaded content does not define', () => {
    const refusal = () => mapOf(mapPage({ 'start-mod': SMALL_COMPOSED.mod, site: 'no_such_site' }));
    expect(refusal).toThrow(NAMES_SITE);
    expect(refusal).not.toThrow(NAMES_START_MOD);
  });
});

// Each case builds a production site twice, once on the map's path and once on the game's.
sweepGroup('site map model on production sites', () => {
  it.each([
    ['the site picked by name', 11, () => mapPage({ site: 'holdout', seed: '11' })],
    ['an inline start mod on the site', 73, () => mapPage({ 'start-mod': holdoutStartMod(), seed: '73' })],
  ])('draws the composed Holdout layout the game builds from its link, for %s', (_name, seed, page) => {
    const both = composedOnBothSides('holdout', seed, page());
    expect(both.kind).toBe('composedSite');
    expect(both.placed).toBeGreaterThan(0);
    expect(both.recorded).toBe(both.placed);

    expect(both.game).toEqual(both.map);
  });

  it("draws an assembled city's footprints and streets from the city the game builds from its link", () => {
    const seed = 29;
    const page = mapPage({ site: 'gauntlet', seed: String(seed) });
    const map = mapOf(page);
    expect(map.content.registry.scenarios.get('gauntlet')?.kind).toBe('assembledCity');
    // A city places its buildings at build time, so an empty layout would mean the map read nothing of the city.
    expect(map.layout?.buildings.length).toBeGreaterThan(0);
    expect(map.layout?.cartography.length).toBeGreaterThan(0);

    const link = debugGameHref(page, { start: map.start!, seed }, { x: 0, z: 0 });

    const { built, drawn } = gameSite(link);
    expect(drawn).toEqual({ layout: map.layout, composition: undefined });
    if (!(built instanceof CitySite)) {
      throw new Error('The game built no city for an assembledCity site');
    }
    // The sewer runs below ground, so the map must leave out exactly the city's underground placements.
    const { underground } = built.plan;
    expect(underground.length).toBeGreaterThan(0);
    expect(map.layout?.buildings.length).toBe(built.placements.length - underground.length);
    // Placements stand in blocks and the map draws in metres.
    const first = built.placements.find((placement) => !underground.some((below) => below.placement === placement))!;
    expect(map.layout?.buildings[0]?.rect).toEqual(metres(placedRect(first)));
  });
});
