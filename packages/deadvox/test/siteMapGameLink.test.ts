import { selectBundledMods, startModFromUrl } from '@skelly/engine/packs';
import { startForSite } from '@skelly/engine/session';
import { describe, expect, it } from 'vitest';
import { readPageUrl } from '../src/pageUrl.ts';
import { productModIntake } from '../src/product/mods.ts';
import { debugGameHref } from '../src/siteMapGameLink.ts';
import { configFromUrl, content } from './fixtures/startupContent.ts';

const at = { x: 1.5, z: -2 };
const start = startForSite(content, 'playtest', true);

describe('site map debug-game link', () => {
  it('opens the game beside the map page, not at the origin root', () => {
    const href = new URL(debugGameHref('https://example.test/skelly/map.html?view=satellite', { start, seed: 73 }, at));

    expect(href.pathname).toBe('/skelly/');
  });

  it('opens a link the game accepts, with the site start, seed and start point the map was built from', () => {
    const href = new URL(debugGameHref('https://example.test/skelly/map.html', { start, seed: 73 }, at));
    const { query, hash, refused } = readPageUrl(href.search, href.hash);
    expect(refused).toBeUndefined();
    const selection = selectBundledMods(productModIntake, [], [], { startMod: startModFromUrl(query) });
    expect(selection.issues).toEqual([]);
    const linked = selection.content.registry.starts.get(selection.content.startModStart!)!;
    // The map builds a city on the start's storeys and density, so the link must carry both.
    expect(start).toHaveProperty('storeys');
    expect(start).toHaveProperty('density');
    expect(linked).toMatchObject({ site: start.site, kit: start.kit, storeys: start.storeys, density: start.density });
    expect(linked.startTimeGameTimeOfDay).toBe(start.startTimeGameTimeOfDay);
    expect(configFromUrl(query, hash)).toMatchObject({
      seed: 73,
      debug: true,
      debugStart: { x: at.x, z: at.z },
    });
  });

  it("keeps the map's content selection: its mods and named start mod", () => {
    const page = 'https://example.test/skelly/map.html?mods=skelly.a,skelly.b&start-mod=skelly.start&seed=4';
    const href = new URL(debugGameHref(page, { start, seed: 4 }, at));

    expect(href.searchParams.get('mods')).toBe('skelly.a,skelly.b');
    expect(href.searchParams.get('start-mod')).toBe('skelly.start');
  });
});
