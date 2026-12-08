import { describe, expect, it } from 'vitest';
import { readSiteMapUrl, siteMapHref } from '../src/siteMapUrl.ts';

const read = (href: string) => readSiteMapUrl(new URL(href).searchParams);

describe('site map URL', () => {
  it('changes only the seed, keeping the site, view, content selection and world shape', () => {
    const page =
      'https://example.test/skelly/map.html?site=holdout&view=satellite&mods=skelly.a,skelly.b&start-mod=skelly.start&storeys=3&density=0.5&seed=4';

    expect(read(siteMapHref(page, { seed: 5 }))).toEqual({ ...read(page), seed: 5 });
  });
});
