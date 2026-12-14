import { AuthoredSite } from '@skelly/engine/world';
import { describe, expect, it, vi } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { siteMapContent, siteMapModel } from '../src/siteMapModel.ts';
import { manifestSections, unavailableStock } from '../src/siteMapStock.ts';
import { readSiteMapUrl } from '../src/siteMapUrl.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

/** The stock look's one-house site, so the case pays for a small content build and not for a whole production site. */
const page = 'https://example.test/skelly/map.html?start-mod=skelly.deadvox.scenario.map-stock-look';

const smallModel = () => {
  const state = readSiteMapUrl(new URL(page).searchParams);
  return siteMapModel(
    withReusedBuilds(() => siteMapContent(productModIntake, state)),
    state,
  );
};

const stockedBuilding = (model: ReturnType<typeof smallModel>) =>
  model.layout?.buildings.findIndex((_, index) => model.inspection!.loot(index).points.length > 0) ?? -1;

describe('site map stock', () => {
  it('furnishes a building when first read and keeps it, however often it is read', () => {
    // The model's build restores every spy, so the spy waits until the model stands.
    const model = smallModel();
    const { stock } = model;
    if (stock.kind !== 'available') {
      throw new Error('An authored site furnishes its placements');
    }
    const stocked = stockedBuilding(model);
    expect(stocked).toBeGreaterThanOrEqual(0);
    const furnish = vi.spyOn(AuthoredSite.prototype, 'furnitureIn');
    try {
      const first = stock.of(stocked);
      const furnished = furnish.mock.calls.length;
      expect(furnished).toBeGreaterThan(0);
      expect(stock.of(stocked)).toBe(first);
      expect(furnish).toHaveBeenCalledTimes(furnished);
    } finally {
      furnish.mockRestore();
    }
  });

  it('shows the stocked building with rejected rolls apart from stock', () => {
    const model = smallModel();
    const headings = manifestSections(model, { index: stockedBuilding(model) }).map(({ heading }) => heading);
    expect(headings).toContain('Stock on this seed');
    expect(headings).toContain('Rejected rolls, not stock');
  });

  it('says why a site is unavailable, apart from a destination that holds nothing', () => {
    const model = smallModel();
    const unavailable = manifestSections({ ...model, stock: unavailableStock('closed for the test') }, { index: 0 });
    expect(unavailable).toEqual([{ heading: 'Stock unavailable', lines: ['closed for the test'] }]);
    const sections = manifestSections(model, { index: stockedBuilding(model) });
    expect(sections.map(({ heading }) => heading)).not.toContain('Stock unavailable');
  });
});
