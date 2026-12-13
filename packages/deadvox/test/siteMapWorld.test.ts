import { describe, expect, it } from 'vitest';
import { mapWorldShape } from '../src/siteMapWorld.ts';

const shape = (query: string) => mapWorldShape(new URLSearchParams(query));

describe('review map world shape', () => {
  it("leaves the start's storeys and density when the query names neither", () => {
    expect(shape('')).toEqual({ storeys: undefined, density: undefined });
  });

  it("takes whole storeys within bounds and leaves the start's outside them", () => {
    expect(shape('storeys=6').storeys).toBe(6);
    for (const storeys of ['0', '99', '2.5', 'NaN']) {
      expect(shape(`storeys=${storeys}`).storeys, storeys).toBeUndefined();
    }
  });

  it("takes a density from zero to one inclusive and leaves the start's otherwise", () => {
    for (const density of ['0', '0.25', '1']) {
      expect(shape(`density=${density}`).density).toBe(Number(density));
    }
    for (const density of ['', '-1', '2', 'NaN']) {
      expect(shape(`density=${density}`).density, density).toBeUndefined();
    }
  });
});
