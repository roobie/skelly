import { readFileSync } from 'node:fs';
import { actorFigure, actorFigureFileIssues, actorFigureKey } from '@skelly/engine/content';
import { actorFigureIssues, validateContent } from '@skelly/engine/internal/core/content.ts';
import type { ActorDef, ActorFigureDef } from '@skelly/engine/internal/core/schema.ts';
import { FUSED_MASS_FIGURE_SEED } from '@skelly/engine/pose';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';

type FigureContent = Parameters<typeof actorFigureIssues>[0];
type FigureActor = FigureContent['actors'] extends ReadonlyMap<string, infer T> ? T : never;

const readFixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(new URL(`./fixtures/actors/${name}`, import.meta.url), 'utf8'));

const rawBody = readFixture('fixture.body.json');
const rawClips = readFixture('fixture.clips.json');
const type = rawBody.type as string;
const seed = rawBody.seed as number;
const figure: ActorFigureDef = {
  id: actorFigureKey(type, seed),
  body: 'actors/fixture.body.json',
  clips: 'actors/fixture.clips.json',
  mesh: 'assets/models/actors/fixture.glb',
};

// The fixture body's type is no actor type, so an authored figure of that name admits it as the player's admits the player.
const content = (
  actorFigures: readonly ActorFigureDef[],
  actors: readonly Partial<FigureActor>[] = [],
  figures: readonly string[] = [type],
): FigureContent => ({
  actors: new Map(actors.map((actor) => [actor.id!, actor as FigureActor])),
  figures: new Map(figures.map((id) => [id, {}])),
  actorFigures: new Map(actorFigures.map((def) => [def.id, def])),
});

describe('actor figure row admission', () => {
  it('admits the fixture row with no issues', () => {
    expect(actorFigureIssues(content([figure]))).toEqual([]);
  });

  it.each([
    ['a drawn figure seed', { id: 'drawn', model: 'humanoid', figureSeeds: [seed + 1] }, '.figureSeeds[0]'],
    ['the fused mass seed', { id: 'mass', model: 'fused-mass' }, '.model'],
  ] as const)('reports %s with no row', (_, actor, path) => {
    const issues = actorFigureIssues(content([figure], [actor as Partial<FigureActor>]));
    const drawn = actor.model === 'fused-mass' ? FUSED_MASS_FIGURE_SEED : seed + 1;
    expect(issues).toEqual([
      { section: 'actors', id: actor.id, path, message: `no actor figure "${actorFigureKey(actor.id, drawn)}"` },
    ]);
  });

  it('reports a row whose key names neither an actor type nor an authored figure', () => {
    expect(actorFigureIssues(content([figure], [], []))).toEqual([
      { section: 'actorFigures', id: figure.id, path: '.id', message: `no actor type or figure "${type}"` },
    ]);
  });

  it('admits each key once, as "type.seed"', () => {
    const source = 'figures.json';
    expect(validateContent({ source, data: { actorFigures: [figure] } })).toEqual([]);
    expect(validateContent({ source, data: { actorFigures: [figure, figure] } })).toEqual([
      expect.objectContaining({ path: 'actorFigures[1].id' }),
    ]);
    expect(validateContent({ source, data: { actorFigures: [figure, { ...figure, id: type }] } })).toEqual([
      expect.objectContaining({ path: 'actorFigures[1]' }),
    ]);
  });
});

describe('actor figure file checks', () => {
  const fileIssues = (id: string, body: unknown, clips: unknown, figures = [type]) =>
    actorFigureFileIssues(content([], [], figures), id, body, clips);

  it('admits the fixture body and clips with no issues', () => {
    expect(fileIssues(figure.id, rawBody, rawClips)).toEqual([]);
  });

  it('reports clips that fail the body', () => {
    const { standing: _, ...crawlingOnly } = rawClips;
    const issues = fileIssues(figure.id, rawBody, crawlingOnly);
    expect(issues.length).toBeGreaterThan(0);
    expect(
      issues.every(({ section, id, path }) => section === 'actorFigures' && id === figure.id && path === '.clips'),
    ).toBe(true);
  });

  it('admits a standing humanoid without a crawling set', () => {
    const { crawling: _, ...standingOnly } = rawClips;
    expect(fileIssues(figure.id, rawBody, standingOnly)).toEqual([]);
  });

  // A loaded shambler row: the figure fixture has neither hit boxes nor an actor type that crawls.
  const shamblerRow = () => {
    const registry = baseRegistry();
    const shambler = registry.actors.get('shambler')!;
    const drawn = shambler.figureSeeds![0]!;
    return {
      registry,
      key: actorFigureKey(shambler.id, drawn),
      ...actorFigure(stackActorFigureFiles(registry), shambler, drawn),
    };
  };

  it('rejects a crowd fit whose target chain has no direction', () => {
    const { registry, key, body, clips } = shamblerRow();
    const child = body.bones.find((bone) => {
      const parent = body.bones.find((candidate) => candidate.id === bone.parent);
      return parent && bone.head.every((v, i) => v === parent.tail[i]);
    })!;
    const slot = registry.wearSlots.get('head')!;
    const frame = slot.attachmentFrames[0]!;
    const fit = slot.crowdFit![frame]!;
    const wearSlots = new Map(registry.wearSlots).set(slot.id, {
      ...slot,
      crowdFit: { [frame]: { ...fit, bones: [child.id, child.parent!], byPlan: undefined } },
    });
    expect(actorFigureFileIssues({ ...registry, wearSlots }, key, body, clips)).toContainEqual(
      expect.objectContaining({ path: '.body.bones', message: expect.stringContaining(`${slot.id}/${frame}`) }),
    );
  });

  it('reports an actor type that crawls after leg loss whose figure has no crawling set', () => {
    const { registry, key, body, clips } = shamblerRow();
    const { crawling: _, ...standingOnly } = clips;
    // Every type that borrows the shambler's figures reports the same row, so the count is not the test's to pin.
    const issues = actorFigureFileIssues(registry, key, body, standingOnly);
    expect(issues).toContainEqual(
      expect.objectContaining({ id: key, path: '.clips.crawling', message: expect.stringContaining('"shambler"') }),
    );
    expect(issues.every((issue) => issue.path === '.clips.crawling')).toBe(true);
  });

  it('reports a type that falls by its baked death fall while its figure bakes no death pair', () => {
    const { registry, key, body, clips } = shamblerRow();
    const shambler = registry.actors.get('shambler')!;
    expect(clips.standing?.death).toBeUndefined(); // the fixture figure bakes no fall
    const actors = new Map([...registry.actors, [shambler.id, { ...shambler, deathFall: 'baked' as const }]]);
    expect(actorFigureFileIssues({ ...registry, actors }, key, body, clips)).toEqual([
      expect.objectContaining({ id: key, path: '.clips.standing.death' }),
    ]);
  });

  it('reports a cut point that leaves no item, and an item at a bone that is no cut point', () => {
    const { registry, key, body, clips } = shamblerRow();
    const shambler = registry.actors.get('shambler')!;
    const items = shambler.severedItems!;
    expect(actorFigureFileIssues(registry, key, body, clips)).toEqual([]);
    const [cut, ...rest] = body.bones.filter((bone) => bone.disposition === 'sever').map((bone) => bone.id);
    const fixed = body.bones.find((bone) => bone.disposition !== 'sever')!.id;
    for (const severedItems of [
      Object.fromEntries(rest.map((bone) => [bone, items[bone]!])),
      { ...items, [fixed]: items[cut!]! },
    ]) {
      const actors = new Map([...registry.actors, [shambler.id, { ...shambler, severedItems }]]);
      expect(actorFigureFileIssues({ ...registry, actors }, key, body, clips)).toEqual([
        expect.objectContaining({ id: key, path: '.body.bones' }),
      ]);
    }
  });

  it('admits cut points that leave nothing on a type that declares no severed items', () => {
    const { registry, key, body, clips } = shamblerRow();
    const shambler = registry.actors.get('shambler')!;
    const actors = new Map([...registry.actors, [shambler.id, { ...shambler, severedItems: null }]]);
    expect(actorFigureFileIssues({ ...registry, actors }, key, body, clips)).toEqual([]);
  });

  it('reports a hit-box bone that carries no voxels', () => {
    const { registry, key, body, clips } = shamblerRow();
    const boxed = body.boxes!.head![0]!.bone;
    const bones = body.bones.map((bone) => {
      if (bone.id !== boxed) {
        return bone;
      }
      const { voxels: _, hull: __, ...bare } = bone;
      return bare;
    });
    expect(actorFigureFileIssues(registry, key, { ...body, bones }, clips)).toEqual([
      expect.objectContaining({ id: key, path: '.body', message: expect.stringContaining(boxed) }),
    ]);
  });

  it('rejects a headwear frame bound to a missing bone on a fused mass', () => {
    const registry = baseRegistry();
    const { outfitBag: _bag, ...mass } = registry.actors.get('amalgam')!;
    const key = actorFigureKey(mass.id, FUSED_MASS_FIGURE_SEED);
    const { body, clips } = actorFigure(stackActorFigureFiles(registry), mass, FUSED_MASS_FIGURE_SEED);
    const slot = registry.wearSlots.get('head')!;
    const frame = slot.attachmentFrames[0]!;
    const fit = { ...slot.crowdFit![frame]!, bones: ['fixture_absent'], byPlan: undefined };
    const wearSlots = new Map(registry.wearSlots).set(slot.id, { ...slot, crowdFit: { [frame]: fit } });
    const actors = new Map(registry.actors).set(mass.id, { ...mass, wearSlots: [slot.id] });
    expect(actorFigureFileIssues({ ...registry, actors, wearSlots }, key, body, clips)).toContainEqual(
      expect.objectContaining({ path: '.body.bones', message: expect.stringContaining(`${slot.id}/${frame}`) }),
    );
  });

  it("reports a fused mass whose content spawn envelope is not its body's collision box", () => {
    const registry = baseRegistry();
    const amalgam = [...registry.actors.values()].find((actor) => actor.model === 'fused-mass')!;
    const key = actorFigureKey(amalgam.id, FUSED_MASS_FIGURE_SEED);
    const { body, clips } = actorFigure(stackActorFigureFiles(registry), amalgam, FUSED_MASS_FIGURE_SEED);
    expect(actorFigureFileIssues(registry, key, body, clips)).toEqual([]);
    const spawnEnvelope = { halfWidthMetres: 0.5, halfDepthMetres: 0.5, heightMetres: 0.5 };
    const actors = new Map([...registry.actors, [amalgam.id, { ...amalgam, spawnEnvelope }]]);
    expect(actorFigureFileIssues({ ...registry, actors }, key, body, clips)).toEqual([
      expect.objectContaining({ id: key, path: '.body.bounds' }),
    ]);
  });

  it('reports a body file that fails its schema under the row', () => {
    const issues = fileIssues(figure.id, { ...rawBody, bones: 'none' }, rawClips);
    expect(issues).toEqual([expect.objectContaining({ id: figure.id, path: '.body.bones' })]);
  });

  // Under any other key the same type and seed fail, so no second row can admit them twice.
  it('reports a row whose key is not its body type and seed', () => {
    expect(fileIssues(actorFigureKey(type, seed + 1), rawBody, rawClips)).toEqual([
      expect.objectContaining({ path: '.id' }),
    ]);
  });

  it('reports a body whose type names neither an actor type nor an authored figure', () => {
    expect(fileIssues(figure.id, rawBody, rawClips, [])).toEqual([
      { section: 'actorFigures', id: figure.id, path: '.body.type', message: `no actor type or figure "${type}"` },
    ]);
  });
});

describe('actor types that borrow figures', () => {
  // A passive shambler: another type's behaviour on the shambler's baked body.
  const borrowing = (change: Partial<ActorDef>) => {
    const registry = baseRegistry();
    const shambler = registry.actors.get('shambler')!;
    const { agent: _, ...passive } = shambler;
    const borrower: ActorDef = { ...passive, id: 'fixture_borrower', figureOf: shambler.id, ...change };
    return { registry, shambler, borrower, actors: new Map([...registry.actors, [borrower.id, borrower]]) };
  };

  it('admits a borrowing type and loads it with its lender’s figures', () => {
    const { registry, shambler, borrower, actors } = borrowing({});
    expect(actorFigureIssues({ ...registry, actors })).toEqual([]);
    const files = stackActorFigureFiles(registry);
    expect(borrower.figureSeeds?.length).toBeGreaterThan(0);
    for (const drawn of borrower.figureSeeds!) {
      expect(actorFigure(files, borrower, drawn)).toBe(actorFigure(files, shambler, drawn));
    }
  });

  it('checks the lender’s built body against each borrowing type', () => {
    const { registry, shambler, actors } = borrowing({ regions: { head: 1 } });
    const drawn = shambler.figureSeeds![0]!;
    const key = actorFigureKey(shambler.id, drawn);
    const { body, clips } = actorFigure(stackActorFigureFiles(registry), shambler, drawn);
    expect(actorFigureFileIssues(registry, key, body, clips)).toEqual([]);
    expect(actorFigureFileIssues({ ...registry, actors }, key, body, clips)).toEqual([
      expect.objectContaining({ id: key, path: '.body.regions', message: expect.stringContaining('fixture_borrower') }),
    ]);
  });

  it.each([
    ['a lender that is no actor type', { figureOf: 'missing_lender' }, '.figureOf', 'no actor type "missing_lender"'],
    [
      'a seed its lender has no figure for',
      { figureSeeds: [9999] },
      '.figureSeeds[0]',
      'no actor figure "shambler.9999"',
    ],
  ] as [string, Partial<ActorDef>, string, string][])('reports %s', (_label, borrower, path, message) => {
    const { registry, actors } = borrowing(borrower);
    expect(actorFigureIssues({ ...registry, actors })).toEqual([
      { section: 'actors', id: 'fixture_borrower', path, message: expect.stringContaining(message) },
    ]);
  });

  it('refuses a borrowing chain: a type may borrow only from one that draws its own figures', () => {
    const { registry, borrower, actors } = borrowing({});
    const chained: ActorDef = { ...borrower, id: 'fixture_chained', figureOf: borrower.id };
    expect(actorFigureIssues({ ...registry, actors: new Map([...actors, [chained.id, chained]]) })).toEqual([
      {
        section: 'actors',
        id: chained.id,
        path: '.figureOf',
        message: `actor type "${borrower.id}" borrows its own figures; figureOf takes one level`,
      },
    ]);
  });
});
