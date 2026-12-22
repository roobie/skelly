import { readFileSync } from 'node:fs';
import { actorFigureKey, authoringReuse, type Registry } from '@skelly/engine/content';
import { describe, expect, it } from 'vitest';
import { figureFileIssues } from '../src/cli/validate.ts';

const readFixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/actors/${name}`, import.meta.url));
const { type, seed } = JSON.parse(readFixture('fixture.body.json').toString('utf8')) as { type: string; seed: number };
const id = actorFigureKey(type, seed);

/** Only what a figure row's file check reads, built afresh as each selection's registry is. */
const registryNaming = (figures: readonly string[]): Registry =>
  ({
    actors: new Map(),
    figures: new Map(figures.map((figure) => [figure, {}])),
    actorFigures: new Map([[id, { id, body: 'fixture.body.json', clips: 'fixture.clips.json' }]]),
    contentOrigins: new Map([[`actorFigures:${id}`, { source: 'figures.json', path: 'actorFigures[0]' }]]),
    wearSlots: new Map(),
  }) as unknown as Registry;

describe('validate reuses figure file checks across selections', () => {
  it('reads the files again only for a selection that changes what the check reads of the registry', () => {
    const reuse = authoringReuse();
    let reads = 0;
    const check = (registry: Registry) =>
      figureFileIssues(
        registry,
        {
          read: (_, file) => {
            reads += 1;
            return readFixture(file);
          },
          ownerOf: () => 'fixture.pack',
        },
        reuse,
      );
    expect(check(registryNaming([type]))).toEqual([]);
    const first = reads;
    expect(first).toBeGreaterThan(0);

    expect(check(registryNaming([type]))).toEqual([]);
    expect(reads).toBe(first);

    expect(check(registryNaming([]))).toEqual([
      expect.objectContaining({ message: `no actor type or figure "${type}"` }),
    ]);
  });
});
