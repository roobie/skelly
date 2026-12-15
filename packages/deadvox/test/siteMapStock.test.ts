import type { Registry } from '@skelly/engine/content';
import { AuthoredSite, type PlacedActorSpawn, type PointStock, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it, vi } from 'vitest';
import { BOTTLE, TABLET } from '../mods/skelly.deadvox.scenario.map-stock-look/templates.content.ts';
import { productModIntake } from '../src/product/mods.ts';
import { siteMapContent, siteMapModel } from '../src/siteMapModel.ts';
import { manifestSections, projectedStock, unavailableSections, unavailableStock } from '../src/siteMapStock.ts';
import { readSiteMapUrl } from '../src/siteMapUrl.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { BIG, FIXED, point, registryFixture, SEED, shelfAt, sourceOf } from './stockFixtures.ts';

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

const pointStock = (channel: PointStock['source']['channel'], at: Vec3): PointStock => ({
  source: {
    site: 's',
    building: 'b',
    anchor: at,
    channel,
    position: at,
    destination: at,
    context: { usage: [], tier: 'Tier1' },
    supply: { kind: 'empty' },
    required: false,
  },
  piece: 'fixture',
  published: true,
  stocked: [],
  rejected: [],
  failed: [],
  error: undefined,
});

/** A stock of the given points, for a destination whose projection the case sets. */
const availableStock = (points: PointStock[]) => ({
  kind: 'available' as const,
  of: () => ({ points, totals: { stocked: [], rejected: [], failed: [] }, error: undefined }),
});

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

  it('shows a stocked building as stock with its rejected rolls apart, and never as unavailable', () => {
    const model = smallModel();
    const kinds = manifestSections(model, { index: stockedBuilding(model) }).map(({ kind }) => kind);
    expect(kinds).toContain('stock');
    expect(kinds).toContain('rejected');
    expect(kinds).not.toContain('unavailable');
  });

  it('shows the look fixture whole: possible actor loot, and no furnishing error or unpublished column', () => {
    const model = smallModel();
    const kinds = manifestSections(model, { index: stockedBuilding(model) }).map(({ kind }) => kind);
    expect(kinds).toContain('actors');
    expect(kinds).not.toContain('failed');
    expect(kinds).not.toContain('diagnostic');
    expect(kinds).not.toContain('error');
    const { points } = (model.stock as Extract<typeof model.stock, { kind: 'available' }>).of(stockedBuilding(model));
    expect(points.some(({ stocked, error }) => stocked.length === 0 && error === undefined)).toBe(true);
    expect(
      points.some(
        ({ source, stocked }) =>
          source.channel === 'container' &&
          stocked.some(
            ({ rolled, provenance }) => provenance === 'fixed' && rolled.type === TABLET && rolled.holder === BOTTLE,
          ),
      ),
    ).toBe(true);
  });

  it('says why a site is unavailable, apart from a destination that holds nothing', () => {
    const model = smallModel();
    const unavailable = manifestSections(
      { ...model, stock: unavailableStock('closed for the test') },
      { index: 0 },
    ).filter(({ kind }) => kind !== 'actors');
    expect(unavailable.map(({ kind }) => kind)).toEqual(['unavailable']);
    expect(unavailable[0]!.lines).toEqual(['closed for the test']);
    expect(unavailableSections(unavailableStock('closed for the test'))).toEqual(unavailable);
    expect(unavailableSections(model.stock)).toEqual([]);

    const empty = manifestSections({ ...model, stock: availableStock([]) }, { index: 0 }).filter(
      ({ kind }) => kind !== 'actors',
    );
    expect(empty.map(({ kind }) => kind)).toEqual(['stock']);
  });

  it('names a surface by where its stock lies, not by its furniture origin', () => {
    const origin: Vec3 = [1, 2, 3];
    const surface: Vec3 = [4, 5, 6];
    const stock = availableStock([
      { ...pointStock('surface', origin), source: { ...pointStock('surface', origin).source, position: surface } },
    ]);
    const [surfacePoint] = manifestSections({ ...smallModel(), stock }, { index: 0 }).filter(
      ({ kind }) => kind === 'point',
    );
    expect(surfacePoint!.heading).toContain(surface.join(', '));
    expect(surfacePoint!.heading).not.toContain(origin.join(', '));
  });

  it('leaves the stock of a column the game would not publish out of the totals and marks it diagnostic', () => {
    const registry = registryFixture();
    const fits = shelfAt(2);
    const tooSmall = shelfAt(5);
    const points = [
      point('container', fits.pos, { kind: 'fixed', items: [{ item: FIXED, count: 1 }] }),
      point('container', tooSmall.pos, { kind: 'fixed', items: [{ item: BIG, count: 1 }] }),
    ];
    const stock = projectedStock(
      { ...sourceOf(registry, [fits, tooSmall], points), seed: SEED, registry },
      () => points,
    );
    if (stock.kind !== 'available') {
      throw new Error('the fixture stock is available');
    }
    const building = stock.of(0);
    expect(building.points.map(({ published }) => published)).toEqual([false, false]);
    expect(building.points.flatMap(({ stocked }) => stocked)).not.toEqual([]);
    expect(building.totals.stocked).toEqual([]);
    expect(building.totals.failed.map(({ type }) => type)).toEqual([BIG]);
    const kinds = manifestSections({ ...smallModel(), stock }, { index: 0 }).map(({ kind }) => kind);
    expect(kinds).toContain('diagnostic');
    expect(kinds).toContain('failed');
  });

  it('lists only the equipment an actor type can wear, and groups identical spawns', () => {
    const registry = {
      outfitMixes: new Map([['mix', { entries: [{ outfit: 'kit', weight: 1 }] }]]),
      actorOutfits: new Map([
        ['kit', { worn: { head: { item: 'helmet' }, tail: { item: 'tail_pad' } }, carried: { kind: 'empty' } }],
      ]),
      actors: new Map([['walker', { wearSlots: ['head'] }]]),
    } as unknown as Registry;
    const model = smallModel();
    const spawn = { spawn: { type: 'walker', outfitMix: 'mix' }, building: 0 } as unknown as PlacedActorSpawn;
    const sections = manifestSections(
      {
        ...model,
        content: { ...model.content, registry },
        inspection: { ...model.inspection!, actorSpawns: [spawn, spawn] },
      },
      { index: 0 },
    );
    const text = sections.find(({ kind }) => kind === 'actors')!.lines.join('\n');
    expect(text).toContain('helmet');
    expect(text).not.toContain('tail_pad');
    expect(text).toContain('×2');
  });
});
