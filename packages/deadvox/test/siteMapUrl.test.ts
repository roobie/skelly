import { describe, expect, it } from 'vitest';
import { parseSweep, readSiteMapUrl, SWEEP_MOST_SEEDS, siteMapHref } from '../src/siteMapUrl.ts';

const read = (href: string) => readSiteMapUrl(new URL(href).searchParams);

describe('site map URL', () => {
  it('changes only the seed, keeping the site, view, content selection, world shape and sweep', () => {
    const page =
      'https://example.test/skelly/map.html?site=holdout&view=satellite&mods=skelly.a,skelly.b&start-mod=skelly.start&storeys=3&density=0.5&seed=4&sweep=1..3';

    expect(read(siteMapHref(page, { seed: 5 }))).toEqual({ ...read(page), seed: 5 });
  });

  it('keeps the layers switched on through a link, and only those', () => {
    const page = 'https://example.test/skelly/map.html?site=holdout&seed=4';
    const layered = siteMapHref(page, { layers: ['cover', 'anchors', 'grid'] });

    expect(read(layered)).toEqual({ ...read(page), layers: ['grid', 'anchors', 'cover'] });
    expect(read(siteMapHref(layered, { layers: [] }))).toEqual(read(page));
  });

  it('keeps every requirement the link names through a seed change, each as written or refused', () => {
    const page = 'https://example.test/skelly/map.html?seed=4&need=A;all;x&need=broken';
    const { needs } = read(siteMapHref(page, { seed: 5 }));

    expect(needs).toEqual([expect.objectContaining({ name: 'A', mode: 'all' }), { refused: expect.any(String) }]);
  });

  it('keeps a sweep range through a link, and refuses one reversed or longer than the cap', () => {
    const page = 'https://example.test/skelly/map.html?site=holdout&seed=4';
    const swept = siteMapHref(page, { sweep: { from: -2, to: 5 } });

    expect(read(swept)).toEqual({ ...read(page), sweep: { from: -2, to: 5 } });
    expect(read(siteMapHref(swept, { sweep: undefined }))).toEqual(read(page));
    expect(parseSweep(`1..${SWEEP_MOST_SEEDS}`)).toEqual({ from: 1, to: SWEEP_MOST_SEEDS });
    expect([parseSweep('5..4'), parseSweep(`0..${SWEEP_MOST_SEEDS}`), parseSweep('1..x')]).toEqual([
      { refused: expect.any(String) },
      { refused: expect.any(String) },
      { refused: expect.any(String) },
    ]);
  });
});
