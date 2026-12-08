import { bundledModIdsFromUrl, selectBundledMods, startModFromUrl } from '@skelly/engine/packs';
import { configFromUrl, startForSite } from '@skelly/engine/session';
import { AuthoredSite, buildRunSite } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { readPageUrl } from '../src/pageUrl.ts';
import { productModIntake } from '../src/product/mods.ts';
import { linkStartMod } from '../src/product/page.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { debugGameHref } from '../src/siteMapGameLink.ts';
import { siteMapContent, siteMapModel } from '../src/siteMapModel.ts';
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

/** The layout the game builds for a link, and how it composed it, through the game's own selection and URL config. */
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
  const site = buildRunSite(configFromUrl(query, hash, selection.content, ragdollSweepViewer));
  return site instanceof AuthoredSite
    ? { layout: site.layout, composition: site.composition }
    : { layout: undefined, composition: undefined };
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

    expect(gameSite(link)).toEqual({ layout: map.layout, composition: map.composition });
  });

  it('refuses a site other than the one its start mod starts on', () => {
    expect(() => mapOf(mapPage({ 'start-mod': holdoutStartMod(), site: 'city' }))).toThrow(NAMES_START_MOD);
  });

  it('refuses a site the loaded content does not define', () => {
    expect(() => mapOf(mapPage({ site: 'no_such_site' }))).toThrow(NAMES_SITE);
  });
});
