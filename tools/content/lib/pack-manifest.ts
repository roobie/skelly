// The TypeScript copy of `tools/jsonnet/lib/pack-manifest.libsonnet`, paired with it while Jsonnet pack manifests still
// import that library; see `test/content-library-pairs.test.mjs`, `PAIRS`.
import type { Source } from './built-pack.ts';
import { sortedSet } from './order.ts';

/** A pack's asset manifest, with the released files its content consumes, which the asset manifest itself omits. */
interface PackAssets {
  readonly sources: readonly Pick<Source, 'files'>[];
  readonly releasedFiles?: readonly string[];
}

/** An entry of another pack that this pack replaces. */
interface Override {
  readonly pack: string;
  readonly entry: string;
}

export interface PackSpec {
  readonly id: string;
  readonly tier: string;
  readonly content?: readonly string[];
  readonly assets?: PackAssets;
  readonly json?: readonly string[];
  readonly dependencies?: readonly string[];
  readonly overrides?: readonly Override[];
  readonly product?: boolean;
  readonly defaultStart?: string | null;
  readonly optIn?: boolean;
  readonly debugStartKit?: boolean;
  readonly debugOnly?: boolean;
}

const isJson = (path: string): boolean => path.endsWith('.json');

/** A pack manifest: its content documents, its JSON files and its asset files. */
export function packManifest({
  id,
  tier,
  content = [],
  assets = { sources: [] },
  json = [],
  dependencies = [],
  overrides = [],
  product = false,
  defaultStart = null,
  optIn = false,
  debugStartKit = false,
  debugOnly = false,
}: PackSpec) {
  const built = assets.releasedFiles ?? [];
  return {
    id,
    version: '1',
    tier,
    product,
    ...(defaultStart === null ? {} : { defaultStart }),
    ...(optIn ? { optIn: true } : {}),
    ...(debugOnly ? { debugOnly: true } : {}),
    ...(debugStartKit ? { debugStartKit: true } : {}),
    dependencies,
    overrides,
    files: [
      ...content.map((name) => ({ path: `${name}.json`, kind: 'content' })),
      ...sortedSet([...json, ...built.filter(isJson)]).map((path) => ({ path, kind: 'json' })),
      ...sortedSet([...assets.sources.flatMap((source) => source.files), ...built.filter((path) => !isJson(path))]).map(
        (path) => ({ path, kind: 'asset' }),
      ),
    ],
  };
}
