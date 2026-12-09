import { bundledModIdsFromUrl, selectBundledMods, startModFromUrl } from '@skelly/engine/packs';
import { configFromUrl, startForSite } from '@skelly/engine/session';
import { buildRunSite, CitySite, footprint, TEMPLATE_BLOCK_SIZE } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { readPageUrl } from '../src/pageUrl.ts';
import { productModIntake } from '../src/product/mods.ts';
import { linkStartMod } from '../src/product/page.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { debugGameHref } from '../src/siteMapGameLink.ts';
import { drawnSite, siteMapContent, siteMapModel } from '../src/siteMapModel.ts';
import { readSiteMapUrl } from '../src/siteMapUrl.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { content } from './fixtures/startupContent.ts';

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

describe('site map model', () => {
  it.each([
    ['the site picked by name', 11, () => mapPage({ site: 'holdout', seed: '11' })],
    ['an inline start mod on the site', 73, () => mapPage({ 'start-mod': holdoutStartMod(), seed: '73' })],
  ])('draws the composed layout the game builds from its link, for %s', (_name, seed, page) => {
    const map = mapOf(page());
    expect(map.content.registry.scenarios.get('holdout')?.kind).toBe('composedSite');
    // A composed site places its buildings at build time, so an empty layout would mean the map skipped composing.
    expect(map.layout?.buildings.length).toBeGreaterThan(0);
    // The record names what placed each building, so a missing one would compare equal on both sides.
    expect(map.composition?.buildings.length).toBe(map.layout?.buildings.length);

    const link = debugGameHref(page(), { start: map.start!, seed }, { x: 0, z: 0 });

    expect(gameSite(link).drawn).toEqual({ layout: map.layout, composition: map.composition });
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
    const [width, depth] = footprint(first);
    expect(map.layout?.buildings[0]?.rect).toEqual({
      x0: first.origin[0] * TEMPLATE_BLOCK_SIZE,
      z0: first.origin[2] * TEMPLATE_BLOCK_SIZE,
      x1: (first.origin[0] + width) * TEMPLATE_BLOCK_SIZE,
      z1: (first.origin[2] + depth) * TEMPLATE_BLOCK_SIZE,
    });
  });

  it('refuses a site other than the one its start mod starts on', () => {
    expect(() => mapOf(mapPage({ 'start-mod': holdoutStartMod(), site: 'city' }))).toThrow(NAMES_START_MOD);
  });

  it('refuses a site the loaded content does not define', () => {
    expect(() => mapOf(mapPage({ site: 'no_such_site' }))).toThrow(NAMES_SITE);
  });
});
