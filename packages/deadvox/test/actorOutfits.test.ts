import process from 'node:process';
import { buildRegistry, type ContentSource, validateContent } from '@skelly/engine/content';
import { checkActorOutfits } from '@skelly/engine/internal/core/actorOutfits.ts';
import { ActorSpawner } from '@skelly/engine/internal/core/actorSpawns.ts';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import { toChunk } from '@skelly/engine/internal/core/coords.ts';
import { packingRefusal } from '@skelly/engine/internal/core/holders.ts';
import { ItemFactory, snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { populationOutfitMix } from '@skelly/engine/internal/core/populationOutfits.ts';
import { Rng } from '@skelly/engine/internal/core/random.ts';
import { compileTemplate } from '@skelly/engine/internal/core/templates.ts';
import { HandlingQueue, Inventory } from '@skelly/engine/inventory';
import { admitPacks, selectFolderClosure } from '@skelly/engine/packs';
import { decodeSave } from '@skelly/engine/save';
import { makeScale } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it, vi } from 'vitest';
import { readAvailablePacks } from '../tools/readBundledPacks.ts';
import { baseContentSources } from './baseContentFiles.ts';
import { registry as base, capture, createRuntime, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const outfit = 'fixture_outfit';
const empty = 'fixture_outfit_empty';
const mix = 'fixture_mix';
const unknownSlot = 'fixture_unknown_slot';
const { slot } = base.items.get('jacket')!.wearable!;
const trouserSlot = base.items.get('jeans')!.wearable!.slot;
const leaper = base.actors.get('leaper')!;
const fixtureActor = 'fixture_leaper';
const outfitStreams = /^actor-(outfit|kit):/;
const definitions = {
  actors: [{ ...leaper, id: fixtureActor, figureOf: leaper.id, wearSlots: [slot, trouserSlot] }],
  actorOutfits: [
    {
      id: outfit,
      worn: { [slot]: { item: 'jacket', condition: 0.63 }, [trouserSlot]: { item: 'jeans' } },
      carried: { kind: 'fixed' as const, items: [{ item: 'bandage', condition: 0.41 }] },
    },
    { id: empty },
  ],
  outfitMixes: [{ id: mix, entries: [{ outfit, weight: 1 }] }],
  templates: [
    {
      id: 'fixture_non_humanoid',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [1, 1, 1],
      palette: { a: { spawn: fixtureActor, outfitMix: mix } },
      layers: [['a']],
    },
  ],
};
const admitted = buildRegistry([...baseContentSources(), { source: 'fixture-outfits', data: definitions }]);
if (admitted.issues.length > 0) {
  throw new Error(JSON.stringify(admitted.issues));
}
const { registry } = admitted;
const type = registry.actors.get('shambler')!;
const nonHumanoid = registry.actors.get(fixtureActor)!;
const runtime = (content = registry) => createRuntime(undefined, false, undefined, { registry: content });
const semanticIssues = (content: typeof registry): string[] => {
  const issues: string[] = [];
  checkActorOutfits(content, (_section, _id, _path, message) => issues.push(message));
  return issues;
};

describe('actor outfit admission', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('refuses nonpositive or nonfinite weight %s', (weight) => {
    expect(
      validateContent({
        source: 'fixture',
        data: {
          outfitMixes: [{ id: mix, entries: [{ outfit, weight }] }],
        },
      }),
    ).not.toEqual([]);
  });
  it('admits only ordered whole outfit bag counts from one to five on slotless types', () => {
    const issues = (min: number, max: number, wearSlots: string[] = []) =>
      validateContent({ source: 'fixture', data: { actors: [{ ...type, wearSlots, outfitBag: { min, max } }] } });
    expect(issues(1, 5)).toEqual([]);
    expect(issues(0, 1)).not.toEqual([]);
    expect(issues(1, 6)).not.toEqual([]);
    expect(issues(2, 1)).not.toEqual([]);
    expect(issues(1, 2.5)).not.toEqual([]);
    expect(issues(1, 5, [slot])).not.toEqual([]);
  });
  it('refuses empty mixes and repeated outfit entries but admits an empty outfit', () => {
    expect(validateContent({ source: 'fixture', data: { actorOutfits: [{ id: empty }] } })).toEqual([]);
    for (const entries of [
      [],
      [
        { outfit, weight: 1 },
        { outfit, weight: 2 },
      ],
    ]) {
      expect(validateContent({ source: 'fixture', data: { outfitMixes: [{ id: mix, entries }] } })).not.toEqual([]);
    }
  });
  it.each([
    ['unknown slot', { worn: { [unknownSlot]: { item: 'jacket' } } }, 'unknown wear slot'],
    ['wrong slot', { worn: { [slot]: { item: 'bandage' } } }, 'wrong wear slot'],
    ['item reference', { carried: { kind: 'fixed', items: [{ item: 'fixture_missing' }] } }, 'no item'],
    ['table reference', { carried: { kind: 'table', table: 'fixture_missing' } }, 'no loot table'],
  ])('refuses %s', (_name, fields, message) => {
    const content = {
      ...registry,
      actorOutfits: new Map(registry.actorOutfits).set(outfit, {
        id: outfit,
        ...fields,
      } as (typeof definitions.actorOutfits)[0]),
    };
    expect(semanticIssues(content).some((issue) => issue.includes(message))).toBe(true);
  });
  it('refuses a worn recipe that would materialize a package instead of its garment', () => {
    const form = 'fixture_garment_form';
    const holder = {
      ...registry.items.get('jacket')!,
      id: 'fixture_garment_package',
      wearable: undefined,
      container: { ...registry.items.get('jacket')!.container!, holds: { forms: [form] } },
    };
    const garment = {
      ...registry.items.get('jacket')!,
      id: 'fixture_packaged_garment',
      form,
      packaging: { holder: holder.id, count: 1 },
    };
    const content = {
      ...registry,
      forms: new Map(registry.forms).set(form, { id: form, name: 'Fixture garment', countLine: '{count}' }),
      items: new Map(registry.items).set(garment.id, garment).set(holder.id, holder),
      itemEconomy: new Map(registry.itemEconomy).set(garment.id, {
        id: garment.id,
        usage: ['Infected'] as 'Infected'[],
        tiers: ['Tier1'] as 'Tier1'[],
        notLoot: false,
      }),
      actorOutfits: new Map([[outfit, { id: outfit, worn: { [slot]: { item: garment.id } } }]]),
    };
    expect(packingRefusal(content, holder.id, new ItemFactory().create(content, garment.id))).toBeUndefined();
    expect(semanticIssues(content).some((issue) => issue.includes('packaging'))).toBe(true);
  });
  it('refuses unknown outfit and explicit source references at the shared admission boundary', () => {
    const result = buildRegistry([
      ...baseContentSources(),
      {
        source: 'fixture-bad-refs',
        data: {
          outfitMixes: [{ id: mix, entries: [{ outfit: 'fixture_missing', weight: 1 }] }],
          templates: [
            {
              id: 'fixture_marker',
              lootContext: { usage: ['Residential'], tier: 'Tier1' },
              size: [1, 1, 1],
              palette: {
                a: { spawn: 'shambler', outfitMix: 'fixture_missing' },
              },
              layers: [['a']],
            },
          ],
        },
      },
    ]);
    expect(result.issues.some((issue) => issue.message.includes('no actor outfit'))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes('no outfit mix'))).toBe(true);
  });
  it('refuses fixed and nested table recipes outside corpse admission, including military kit', () => {
    const military = { ...base.items.get('bandage')!, id: 'fixture_military_stock' };
    const content = {
      ...registry,
      items: new Map(registry.items).set(military.id, military),
      itemEconomy: new Map(registry.itemEconomy).set(military.id, {
        id: military.id,
        usage: ['Military'] as 'Military'[],
        tiers: ['Tier1'] as 'Tier1'[],
        notLoot: false,
      }),
      loot: new Map(registry.loot)
        .set('fixture_inner', {
          id: 'fixture_inner',
          rolls: [1, 1] as [number, number],
          entries: [{ id: 'stock', weight: 1, item: military.id }],
        })
        .set('fixture_outer', {
          id: 'fixture_outer',
          rolls: [1, 1] as [number, number],
          entries: [{ id: 'nested', weight: 1, table: 'fixture_inner' }],
        }),
    };
    for (const carried of [
      { kind: 'fixed' as const, items: [{ item: military.id }] },
      { kind: 'table' as const, table: 'fixture_outer' },
    ]) {
      expect(
        semanticIssues({ ...content, actorOutfits: new Map([[outfit, { id: outfit, carried }]]) }).some((issue) =>
          issue.includes('outside the source loot context'),
        ),
      ).toBe(true);
    }
  });
});

describe('population outfit sources', () => {
  const sources = [{ x0: 0, z0: 0, x1: 10, z1: 10, outfitMix: 'placed' }];
  const population = {
    defaultOutfitMix: 'default',
    areas: [{ bounds: { x0: 0, z0: 0, x1: 10, z1: 10 }, bottom: 0, top: 10, outfitMix: 'area' }],
  };
  it('resolves explicit, placed, area and default sources in priority order', () => {
    expect(populationOutfitMix([5, 5, 5], population, sources, 'explicit')).toBe('explicit');
    expect(populationOutfitMix([5, 5, 5], population, sources)).toBe('placed');
    expect(populationOutfitMix([15, 5, 5], population, sources)).toBe('default');
    expect(populationOutfitMix([5, 15, 5], population, [])).toBe('default');
    expect(populationOutfitMix([5, 5, 5], population, [])).toBe('area');
  });
  it('refuses overlapping population areas instead of using list order', () => {
    const [layout] = registry.layouts.values();
    const content = {
      ...registry,
      layouts: new Map(registry.layouts).set(layout!.id, {
        ...layout!,
        population: {
          areas: [
            { bounds: { x0: 0, z0: 0, x1: 2, z1: 2 }, bottom: 0, top: 2, outfitMix: mix },
            { bounds: { x0: 1, z0: 1, x1: 3, z1: 3 }, bottom: 1, top: 3, outfitMix: mix },
          ],
        },
      }),
    };
    expect(semanticIssues(content).some((issue) => issue.includes('overlaps another population area'))).toBe(true);
  });
  it('keeps horde members’ creation outfits after moving and saves no horde source', async () => {
    const world = runtime();
    world.zombies.releaseHorde('outfit-fixture', type, {
      center: [100, 3, 100],
      count: 3,
      target: [120, 3, 100],
      outfitMix: mix,
    });
    const members = [...world.zombies.store.entries()].filter(([, actor]) => actor.agent?.hordeId === 'outfit-fixture');
    const support = new Set(registry.outfitMixes.get(mix)!.entries.map((entry) => entry.outfit));
    const outfits = new Map(members.map(([id, actor]) => [id, actor.outfit]));
    const positions = new Map(members.map(([id, actor]) => [id, [...actor.body.pos]]));
    for (let step = 0; step < 20; step++) {
      world.zombies.tickBackground(1, step);
    }
    expect(
      members.some(([id, actor]) => actor.body.pos.some((value, axis) => value !== positions.get(id)![axis])),
    ).toBe(true);
    for (const [id, actor] of members) {
      expect(support.has(actor.outfit!)).toBe(true);
      expect(actor.outfit).toBe(outfits.get(id));
    }
    const saved = capture(world);
    const horde = saved.world.actors.hordes.find(({ id }) => id === 'outfit-fixture')!;
    expect('outfitMix' in horde).toBe(false);
    const decoded = await decodeSave(await encodeFixture(saved), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    expect(decoded.snapshot.world.actors.hordes.find(({ id }) => id === 'outfit-fixture')).toEqual(horde);
  });
});

describe('one actor outfit draw', () => {
  const delayedOutfitSave = () => {
    const world = runtime();
    const pos: [number, number, number] = [100, 3, 100];
    const column = toChunk(pos[0]);
    world.session.onColumn(column, column, {
      actorsIn: () => [{ type: type.id, pos, outfitMix: mix, window: { fromGameTimeOfDay: 'midnight' } }],
      furnitureIn: () => [],
      lootPointsIn: () => [],
      supplySourcesIn: () => [],
    });
    return { saved: capture(world), column };
  };

  it('round-trips a delayed outfit mix and uses it when the admitted actor spawns', async () => {
    const { saved, column } = delayedOutfitSave();
    expect(saved.world.actorSpawnEligibility.instances).toHaveLength(1);
    const decoded = await decodeSave(await encodeFixture(saved), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const eligibility = decoded.snapshot.world.actorSpawnEligibility;
    expect(eligibility.instances[0]!.spawn.outfitMix).toBe(mix);
    const world = runtime();
    const existing = new Set([...world.zombies.store.entries()].map(([id]) => id));
    const spawner = new ActorSpawner();
    spawner.restoreState(decoded.snapshot.world.spawned);
    spawner.restoreEligibility(eligibility, (id) => registry.actors.has(id));
    spawner.onColumn({
      cx: column,
      cz: column,
      site: { actorsIn: () => [] },
      registry,
      actors: world.zombies,
    });
    spawner.advance({ calendar: 0, registry, actors: world.zombies });
    const spawned = [...world.zombies.store.entries()].filter(([id]) => !existing.has(id));
    expect(spawned).toHaveLength(1);
    expect(spawned[0]![1].outfit).toBe(outfit);
    expect(spawner.snapshotEligibility().members).toEqual([]);
  });

  it('refuses loading a delayed outfit mix removed from running content', async () => {
    const { saved } = delayedOutfitSave();
    expect(saved.world.actorSpawnEligibility.instances).toHaveLength(1);
    const bytes = await encodeFixture(saved);
    const changed = { ...registry, outfitMixes: new Map(registry.outfitMixes) };
    changed.outfitMixes.delete(mix);
    await expect(
      decodeSave(bytes, {
        version: formatVersion,
        contentLookup: (...query) => contentLookup(changed, ...query),
      }),
    ).rejects.toThrow(`Unknown outfitMix content id "${mix}"`);
  });
  it('a one-entry mix supplies real carried stock without worn items or player access', () => {
    const world = runtime({
      ...registry,
      actorOutfits: new Map(registry.actorOutfits).set(outfit, {
        id: outfit,
        carried: definitions.actorOutfits[0]!.carried,
      }),
    });
    const id = world.zombies.add(type, [100, 3, 100], undefined, mix);
    const actor = world.zombies.store.get(id)!;
    expect(actor.outfit).toBe(outfit);
    expect(actor.worn).toEqual({});
    const stock = actor.carry[0]!;
    expect(stock).toBeDefined();
    expect(world.inventory.itemByUid(stock.uid)).toBe(stock);
    expect(world.inventory.locate(stock)).toEqual({ kind: 'actorCarry', actorId: id, index: 0 });
    expect(world.inventory.carriedTools().some((item) => item.uid === stock.uid)).toBe(false);
    expect(new HandlingQueue(world.inventory).enqueue(stock, { kind: 'hand', side: 'left' }).ok).toBe(false);
  });
  it('dresses a non-humanoid in the items its slots admit', () => {
    const world = runtime();
    const marker = compileTemplate(registry, registry.templates.get('fixture_non_humanoid')!).spawns[0]!;
    const id = world.zombies.add(registry.actors.get(marker.actor)!, [100, 3, 100], undefined, marker.outfitMix);
    const actor = world.zombies.store.get(id)!;
    expect(actor.outfit).toBe(outfit);
    expect(actor.worn[slot]?.type).toBe('jacket');
    expect(actor.worn[trouserSlot]?.type).toBe('jeans');
    expect(world.inventory.locate(actor.worn[slot]!)).toEqual({ kind: 'actorWorn', actorId: id, slot });
  });
  it('gives an amalgam complete copies of the local outfit as distinct loose items and wears none', () => {
    const world = runtime();
    const copies = 2;
    const amalgam = { ...registry.actors.get('amalgam')!, wearSlots: [], outfitBag: { min: copies, max: copies } };
    const id = world.zombies.add(amalgam, [100, 3, 100], undefined, mix);
    const actor = world.zombies.store.get(id)!;
    expect(actor.outfit).toBe(outfit);
    expect(actor.worn).toEqual({});
    expect(actor.carry.map((item) => item.type).sort()).toEqual(
      Array.from({ length: copies }, () => ['jacket', 'jeans', 'bandage'])
        .flat()
        .sort(),
    );
    const stock = actor.carry.map((item) => item.uid);
    expect(new Set(stock).size).toBe(stock.length);
    world.zombies.injureVitals(id, Number.MAX_SAFE_INTEGER);
    const body = [...world.inventory.deadBodies.values()].find((record) => record.sourceActorId === id)!;
    expect(body.carry.map((item) => item.uid)).toEqual(stock);
    expect(actor.carry).toEqual([]);
  });
  it.each(['crawler', 'leaper'])('allocates no item for a missing %s slot and keeps the rest of the kit', (kind) => {
    const world = runtime();
    const { next } = world.inventory.factory;
    const wearSlots = [slot];
    const figure = { ...registry.actors.get(kind)!, wearSlots, outfitBag: undefined };
    const id = world.zombies.add(figure, [100, 3, 100], undefined, mix);
    const actor = world.zombies.store.get(id)!;
    expect(Object.keys(actor.worn)).toEqual(wearSlots);
    expect(actor.worn[slot]?.type).toBe('jacket');
    expect(actor.carry.map((item) => item.type)).toEqual(['bandage']);
    expect(world.inventory.factory.next - next).toBe(wearSlots.length + actor.carry.length);
  });
  it('a draw stays in the mix support, including a deliberately empty outfit', () => {
    const content = {
      ...registry,
      outfitMixes: new Map(registry.outfitMixes).set(mix, {
        id: mix,
        entries: [
          { outfit, weight: 2 },
          { outfit: empty, weight: 1 },
        ],
      }),
    };
    const world = runtime(content);
    const support = new Set(content.outfitMixes.get(mix)!.entries.map((entry) => entry.outfit));
    for (const position of [
      [100, 3, 100],
      [103, 3, 100],
      [106, 3, 100],
    ] as [number, number, number][]) {
      expect(support.has(world.zombies.store.get(world.zombies.add(type, position, undefined, mix))!.outfit!)).toBe(
        true,
      );
    }
    const onlyEmpty = runtime({
      ...registry,
      outfitMixes: new Map([[mix, { id: mix, entries: [{ outfit: empty, weight: 1 }] }]]),
    });
    const actor = onlyEmpty.zombies.store.get(onlyEmpty.zombies.add(type, [100, 3, 100], undefined, mix))!;
    expect(actor.outfit).toBe(empty);
    expect(actor.carry).toEqual([]);
    expect(actor.worn).toEqual({});
  });
  it('does not consume outfit streams without a mix or perturb body and behaviour draws with one', () => {
    const naked = runtime();
    const dressed = runtime();
    const streams = vi.spyOn(Rng, 'stream');
    let nakedId: number;
    try {
      nakedId = naked.zombies.add(type, [100, 3, 100]);
      expect(streams.mock.calls.some(([, name]) => outfitStreams.test(name))).toBe(false);
    } finally {
      streams.mockRestore();
    }
    const dressedId = dressed.zombies.add(type, [100, 3, 100], undefined, mix);
    const bare = capture(naked).world.actors.actors.find((entry) => entry.id === nakedId)!.actor;
    const equipped = capture(dressed).world.actors.actors.find((entry) => entry.id === dressedId)!.actor;
    const { worn: _bareWorn, carry: _bareCarry, outfit: _bareOutfit, ...bareBody } = bare;
    const { worn: _worn, carry: _carry, outfit: _outfit, ...equippedBody } = equipped;
    expect(equippedBody).toEqual(bareBody);
    expect(bare.worn).toEqual({});
    expect(bare.carry).toEqual([]);
    expect(bare.outfit).toBeUndefined();
  });
  it('keeps saved items on actors and bodies after their slots and outfit recipes change', async () => {
    const world = runtime();
    const id = world.zombies.add(nonHumanoid, [100, 3, 100], undefined, mix);
    const other = world.zombies.add(nonHumanoid, [103, 3, 100], undefined, mix);
    const jacket = world.zombies.store.get(id)!.worn[slot]!;
    const otherJacket = world.zombies.store.get(other)!.worn[slot]!;
    world.zombies.injureVitals(other, Number.MAX_SAFE_INTEGER);
    const body = [...world.inventory.deadBodies.values()].find((record) => record.sourceActorId === other)!;
    const saved = capture(world);
    const changed = {
      ...registry,
      actors: new Map(registry.actors).set(nonHumanoid.id, { ...nonHumanoid, wearSlots: [] }),
      outfitMixes: new Map([[mix, { id: mix, entries: [{ outfit: empty, weight: 1 }] }]]),
      actorOutfits: new Map(registry.actorOutfits).set(outfit, { id: outfit }),
    };
    const decoded = await decodeSave(await encodeFixture(saved), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(changed, ...query),
    });
    const streams = vi.spyOn(Rng, 'stream');
    try {
      const restored = createRuntime(decoded.snapshot, false, undefined, { registry: changed });
      const actor = restored.zombies.store.get(id)!;
      expect(actor.outfit).toBe(outfit);
      expect(actor.worn[slot]?.uid).toBe(jacket.uid);
      expect(restored.inventory.deadBodies.get(body.id)!.worn[slot]?.uid).toBe(otherJacket.uid);
      expect(actor.carry.map((item) => snapshotItem(item))).toEqual(
        saved.world.actors.actors.find((entry) => entry.id === id)!.actor.carry,
      );
      expect(capture(restored).world.actors).toEqual(saved.world.actors);
      expect(restored.inventory.factory.next).toBe(saved.character.inventory.nextItemUid);
      expect(streams.mock.calls.some(([, name]) => outfitStreams.test(name))).toBe(false);
    } finally {
      streams.mockRestore();
    }
  });
  it('includes loose actor stock in the shared UID uniqueness guard', () => {
    const world = runtime();
    const id = world.zombies.add(type, [100, 3, 100], undefined, mix);
    const duplicate = structuredClone(capture(world));
    duplicate.character.inventory.hands.left = duplicate.world.actors.actors.find((entry) => entry.id === id)!.actor
      .carry[0]!;
    expect(() =>
      Inventory.restoreState(registry, duplicate.character.inventory, undefined, {
        actors: duplicate.world.actors.actors,
        vehicles: duplicate.world.vehicles,
      }),
    ).toThrow('Duplicate item id');
  });
  it('threads the authored fixture and template marker source through the column spawner', () => {
    const packs = admitPacks(
      selectFolderClosure(
        ['skelly.deadvox', 'skelly.deadvox.scenario.test-house.outfit-look'],
        readAvailablePacks(process.cwd()),
        [],
      ),
    );
    expect(packs.issues).toEqual([]);
    const result = buildRegistry(packs.sources);
    expect(result.issues).toEqual([]);
    const { registry: content } = result;
    const layout = content.layouts.get(content.starts.get('outfitlook')!.site)!;
    const marker: ContentSource = {
      source: 'fixture-marker',
      data: {
        templates: [
          {
            id: 'fixture_outfit_marker',
            lootContext: { usage: ['Residential'], tier: 'Tier1' },
            size: [1, 1, 1],
            palette: {
              a: {
                spawn: 'shambler',
                outfitMix: 'fixture_outfit_medical',
              },
            },
            layers: [['a']],
          },
        ],
      },
    };
    const withMarker = buildRegistry([...packs.sources, marker]);
    expect(withMarker.issues).toEqual([]);
    const template = compileTemplate(withMarker.registry, withMarker.registry.templates.get('fixture_outfit_marker')!);
    expect(template.spawns[0]!.outfitMix).toBe('fixture_outfit_medical');
    const site = new AuthoredSite(1, content, makeScale(0.5), layout);
    const world = runtime(content);
    const spawner = new ActorSpawner();
    for (const spawn of layout.actors) {
      spawner.onColumn({
        cx: toChunk(spawn.position[0] / 0.5),
        cz: toChunk(spawn.position[2] / 0.5),
        site,
        registry: content,
        actors: world.zombies,
      });
    }
    const resolved = layout.actors.map((spawn) => {
      const pos = spawn.position.map((value) => value / 0.5) as [number, number, number];
      return site
        .actorsIn(toChunk(pos[0]), toChunk(pos[2]))
        .find((candidate) => candidate.pos.every((value, axis) => value === pos[axis]))!.outfitMix;
    });
    expect(resolved).toEqual([
      'fixture_outfit_empty',
      'fixture_outfit_tools',
      'fixture_outfit_area',
      'fixture_outfit_medical',
    ]);
    const horde = site.hordesIn!(toChunk(0), toChunk(30))[0]!;
    expect(horde.outfitMix).toBe('fixture_outfit_medical');
    world.session.onColumn(toChunk(horde.pos[0]), toChunk(horde.pos[2]), site);
    expect(capture(world).world.actors.hordes.length).toBeGreaterThan(0);
  });
});
