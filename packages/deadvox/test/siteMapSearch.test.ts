import type { StartDef } from '@skelly/engine/content';
import type { PointStock } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { destinations } from '../src/siteMapInspect.ts';
import { siteMapContent, siteMapModel } from '../src/siteMapModel.ts';
import { absence, checkNeed, type Need, parseNeed, parseSearch, resultLines } from '../src/siteMapSearch.ts';
import { unavailableStock } from '../src/siteMapStock.ts';
import { readSiteMapUrl } from '../src/siteMapUrl.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

/** The search look's three-shed site: its crates hold fixed stock, so these cases read the same on every seed. */
const page = 'https://example.test/skelly/map.html?start-mod=skelly.deadvox.scenario.map-search-look';

const lookModel = () => {
  const state = readSiteMapUrl(new URL(page).searchParams);
  const model = siteMapModel(
    withReusedBuilds(() => siteMapContent(productModIntake, state)),
    state,
  );
  return { model, list: destinations(model) };
};

const need = (text: string): Need => {
  const parsed = parseNeed(text);
  if ('refused' in parsed) {
    throw new Error(parsed.refused);
  }
  return parsed;
};

const checked = (result: ReturnType<typeof checkNeed>) => {
  if (result.kind !== 'checked') {
    throw new Error(`expected a checked result, got: ${result.reason}`);
  }
  return result;
};

describe('site map item search', () => {
  it('reads a requirement with its minimums, group, distance and kit credit, and refuses a malformed one', () => {
    expect(need('Kit;all;a*3,b|category:food;120;kit')).toEqual({
      name: 'Kit',
      mode: 'all',
      parts: [
        { text: 'a*3', alternatives: ['a'], min: 3 },
        { text: 'b|category:food', alternatives: ['b', 'category:food'], min: 1 },
      ],
      within: 120,
      creditKit: true,
    });
    for (const malformed of [
      '',
      'Kit;some;a',
      'Kit;all;',
      'Kit;all;a*0',
      'Kit;all;a*x',
      'Kit;all;a;-5',
      'Kit;all;a;;gear',
    ]) {
      expect(parseNeed(malformed), malformed).toHaveProperty('refused');
    }
    expect(parseSearch('a|b')).toMatchObject({ mode: 'any', within: undefined, creditKit: false });
  });

  it('finds every destination holding an item, nearest to the start first, and calls an absent item unmet', () => {
    const { model, list } = lookModel();
    // The list is handed over farthest first, so the order the search returns is its own.
    const farthestFirst = [...list].sort((a, b) => b.fromStart!.distance - a.fromStart!.distance);
    const found = checked(checkNeed(model, farthestFirst, need('Beans;any;canned_beans')));
    expect(found.met).toBe(true);
    const distances = found.hits.map(({ destination }) => destination.fromStart!.distance);
    expect(found.hits).toHaveLength(2);
    expect(distances[0]).toBeLessThan(distances[1]!);

    const missing = checked(checkNeed(model, list, need('Rifle;any;pump_shotgun')));
    expect(missing.met).toBe(false);
    expect(missing.hits).toEqual([]);
  });

  it('reports a met requirement, crediting the start kit only when asked', () => {
    const { model, list } = lookModel();
    const kit = 'Beans and dressings;all;canned_beans*4,bandage*3';
    expect(checked(checkNeed(model, list, need(`${kit};;kit`))).met).toBe(true);
    const withoutKit = checked(checkNeed(model, list, need(`${kit};;`)));
    expect(withoutKit.met).toBe(false);
    expect(withoutKit.firstUnmet?.part.text).toBe('bandage*3');
  });

  it('reports the first unmet part, in the order written, when the distance leaves a destination out', () => {
    const { model, list } = lookModel();
    const near = checked(checkNeed(model, list, need('Near;all;bandage*3,canned_beans*4;100;kit')));
    expect(near.met).toBe(false);
    expect(near.firstUnmet?.part.text).toBe('canned_beans*4');
    expect(resultLines(near).lines[0]).toContain('canned_beans*4');
    // Any one part is enough for an any-of requirement; the first unmet part is told only while none is met.
    expect(checked(checkNeed(model, list, need('Either;any;pump_shotgun,canned_beans*2;100'))).met).toBe(true);
  });

  it('counts a group from the content by category', () => {
    const { model, list } = lookModel();
    expect(checked(checkNeed(model, list, need('Medicine;all;category:medical*1;;'))).met).toBe(true);
  });

  it('shows an unsupported site and an unknown item as unavailable, never as empty', () => {
    const { model, list } = lookModel();
    const closed = checkNeed({ ...model, stock: unavailableStock('closed') }, list, need('Beans;any;canned_beans'));
    expect(closed).toEqual({ kind: 'unavailable', reason: 'closed' });
    expect(resultLines(closed).met).toBeUndefined();

    expect(checkNeed(model, list, need('Typo;any;canned_beanz')).kind).toBe('unavailable');
  });

  it('counts the stock a building with an unpublished column still publishes, and reports the projection incomplete', () => {
    const { model, list } = lookModel();
    const nearest = list[0]!;
    const mixed = {
      kind: 'available' as const,
      of: () => ({
        points: [{ published: true }, { published: false }] as unknown as PointStock[],
        totals: { stocked: [{ type: 'canned_beans', fixed: 2, rolled: 0 }], rejected: [], failed: [] },
        error: undefined,
      }),
    };
    const result = checked(checkNeed({ ...model, stock: mixed }, [nearest], need('Beans;any;canned_beans')));
    expect(result.hits.map(({ units }) => units)).toEqual([2]);
    expect(result.incomplete).toBe(1);
  });

  it('says an absence is unconfirmed when no stock could be read, and names the reach of a bounded one', () => {
    const { model, list } = lookModel();
    const broken = {
      kind: 'available' as const,
      of: () => ({ points: [], totals: { stocked: [], rejected: [], failed: [] }, error: 'broken' }),
    };
    const unread = checked(checkNeed({ ...model, stock: broken }, list, need('Beans;any;canned_beans')));
    expect(unread.hits).toEqual([]);
    expect(unread.incomplete).toBe(list.length);
    expect(absence(unread)).toEqual({ confirmed: false, within: undefined, incomplete: list.length });

    const bounded = checked(checkNeed(model, list, need('Rifle;any;pump_shotgun;100')));
    expect(absence(bounded)).toEqual({ confirmed: true, within: 100, incomplete: 0 });
    expect(absence(checked(checkNeed(model, list, need('Beans;any;canned_beans'))))).toBeUndefined();
  });

  it('credits the character own kit rows only, never a ground pile or what it holds', () => {
    const { model, list } = lookModel();
    // A pair of jeans on the ground with beans in its pocket, beside beans in the pocket of the jeans worn.
    const kit: StartDef['kit'] = [
      ...model.start!.kit,
      { id: 'heap', item: 'jeans', destination: { kind: 'pile', pos: [0, 0, 0] } },
      { id: 'heap_beans', item: 'canned_beans', count: 5, destination: { kind: 'pocket', parent: 'heap', pocket: 0 } },
      { id: 'own_beans', item: 'canned_beans', count: 1, destination: { kind: 'pocket', parent: 'jeans', pocket: 1 } },
    ];
    const start = { ...model.start!, kit };
    const result = checked(checkNeed({ ...model, start }, list, need('Beans;any;canned_beans;;kit')));
    expect(result.parts[0]!.fromKit).toBe(1);
  });
});
