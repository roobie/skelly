// The TypeScript copy of `tools/jsonnet/lib/start-kit.libsonnet`, `dependencies`, paired with it while Jsonnet start
// mods still import that library; see `test/content-library-pairs.test.mjs`, `PAIRS`.
import { sortedSet } from './order.ts';
import owners from './start-kit-owners.json' with { type: 'json' };

/** A start mod's manifest dependencies: its own packs plus the owners of every item and recipe the kit hands over. */
export const dependencies = (packs: readonly string[]): string[] => sortedSet([...packs, ...owners]);
