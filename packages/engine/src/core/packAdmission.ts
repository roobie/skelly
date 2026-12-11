import {
  array,
  boolean,
  type InferOutput,
  literal,
  minLength,
  optional,
  picklist,
  pipe,
  regex,
  safeParse,
  strictObject,
  string,
} from 'valibot';
import { isPlainRecord } from './canonicalJson.ts';
import type { ContentIssue, ContentSource, Registry } from './content.ts';
import { contentDigest, contentSourceKey } from './contentHash.ts';
import { logicalKey } from './packFiles.ts';
import { CONTENT_SECTION_KEYS } from './schema.ts';

const name = pipe(string(), minLength(1));
const filePath = pipe(name, regex(/^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[^\\?#:]+$/));
export const PackManifestSchema = strictObject({
  id: name,
  version: name,
  tier: picklist(['theme', 'product', 'scenario']),
  product: boolean(),
  defaultStart: optional(name),
  optIn: optional(literal(true)),
  debugOnly: optional(literal(true)),
  /** Select this opt-in pack automatically for a debug run. */
  debugStartKit: optional(literal(true)),
  dependencies: array(name),
  overrides: array(strictObject({ pack: name, entry: name })),
  files: array(strictObject({ path: filePath, kind: picklist(['content', 'json', 'asset']) })),
});
export type PackManifest = InferOutput<typeof PackManifestSchema>;
export interface PackInput {
  source: string;
  manifest: PackManifest;
  files: ContentSource[];
}

// An id in no inventory stays out of the closure, so admission reports it as a missing dependency.
export const selectFolderClosure = <T extends { readonly manifest: PackManifest }>(
  requested: readonly string[],
  available: readonly T[],
  defaults: readonly T[],
): T[] => {
  const byId = new Map(available.map((pack) => [pack.manifest.id, pack]));
  const loaded = new Set(defaults.map(({ manifest }) => manifest.id));
  const visited = new Set<string>();
  const visit = (id: string): void => {
    const pack = byId.get(id);
    if (visited.has(id) || loaded.has(id) || !pack) {
      return;
    }
    visited.add(id);
    pack.manifest.dependencies.forEach(visit);
  };
  requested.forEach(visit);
  // Closure selection must not introduce a second ordering authority before dependency admission.
  return available.filter(({ manifest }) => visited.has(manifest.id));
};

/** Ordinary admission of the defaults, selected folder packs and other mods; also returns the kept folder packs. */
export const admitWithFolderPacks = (
  defaults: readonly PackInput[],
  folderPacks: readonly PackInput[],
  others: readonly PackInput[] = [],
) => {
  const admission = admitPacks([...defaults, ...folderPacks, ...others]);
  return { ...admission, folderPacks: admission.packs.filter((pack) => folderPacks.includes(pack)) };
};

export const packStartIssues = (packs: readonly PackInput[], registry: Registry): ContentIssue[] =>
  packs.flatMap((pack) => {
    const id = pack.manifest.defaultStart;
    if (id === undefined) {
      return [];
    }
    const start = registry.starts.get(id);
    return start && !start.debugOnly
      ? []
      : [
          {
            source: pack.source,
            path: 'defaultStart',
            message: `Pack ${pack.manifest.id}: no admitted normal default start "${id}"`,
          },
        ];
  });

export const packContentHash = (pack: PackInput): Promise<string> =>
  contentDigest(contentSourceKey([{ source: 'pack', data: pack.manifest }, ...pack.files]));

export const packSources = (pack: PackInput): ContentSource[] =>
  pack.manifest.files
    .filter(({ kind }) => kind === 'content')
    .map(({ path }) => ({
      source: logicalKey({ root: pack.source }, path),
      data: pack.files.find(({ source }) => source === path)!.data,
    }));

type Report = (pack: PackInput, path: string, message: string) => void;

const checkFiles = (pack: PackInput, fail: Report): void => {
  const listed = new Set<string>();
  for (const file of pack.manifest.files) {
    if (listed.has(file.path) || pack.files.filter(({ source }) => source === file.path).length !== 1) {
      fail(pack, 'files', `Pack ${pack.manifest.id}: missing or repeated file ${file.path}`);
    }
    listed.add(file.path);
  }
  for (const file of pack.files) {
    if (!listed.has(file.source)) {
      fail(pack, 'files', `Pack ${pack.manifest.id}: unlisted file ${file.source}`);
    }
  }
};

/**
 * Rows of these sections name built files by declared path, and Node reads those bytes; only a pack that declares each
 * as the kind given here can add such a row, so a content-only mod cannot. A figure's body and clips are `json` and its
 * mesh an `asset`; a set of wield motions' rig and clips are `json`.
 */
const DECLARED_FILE_ROWS = {
  actorFigures: { row: 'figure', kinds: { body: 'json', clips: 'json', mesh: 'asset' } },
  wieldMotions: { row: 'wield motions', kinds: { rig: 'json', clips: 'json' } },
} as const;

/** The `kind:path` of each file the pack declares. */
type Declared = ReadonlySet<string>;

const undeclaredFields = (
  declared: Declared,
  row: Record<string, unknown>,
  kinds: Readonly<Record<string, string>>,
): [field: string, kind: string][] =>
  Object.entries(kinds).filter(
    ([field, kind]) => !(typeof row[field] === 'string' && declared.has(`${kind}:${row[field]}`)),
  );

const checkDeclaredFileRows = (pack: PackInput, fail: Report): void => {
  const declared: Declared = new Set(pack.manifest.files.map(({ kind, path }) => `${kind}:${path}`));
  const content = new Set(pack.manifest.files.filter(({ kind }) => kind === 'content').map(({ path }) => path));
  for (const { data } of pack.files.filter(({ source }) => content.has(source))) {
    for (const [section, { row: label, kinds }] of Object.entries(DECLARED_FILE_ROWS)) {
      const rows = isPlainRecord(data) && Array.isArray(data[section]) ? data[section] : [];
      for (const row of rows.filter(isPlainRecord)) {
        for (const [field, kind] of undeclaredFields(declared, row, kinds)) {
          fail(
            pack,
            'files',
            `Pack ${pack.manifest.id}: ${label} ${String(row.id)} ${field} must be a file the pack declares as ${kind}`,
          );
        }
      }
    }
  }
};

const indexPacks = (inputs: readonly PackInput[], fail: Report): Map<string, PackInput> => {
  const byId = new Map<string, PackInput>();
  for (const pack of inputs) {
    const parsed = safeParse(PackManifestSchema, pack.manifest);
    if (!parsed.success) {
      fail(pack, 'manifest', `Invalid pack manifest: ${parsed.issues.map(({ message }) => message).join('; ')}`);
      continue;
    }
    if (pack.manifest.debugStartKit && !pack.manifest.debugOnly) {
      fail(pack, 'debugOnly', 'A debug start kit pack must be debug-only');
    }
    const { id } = pack.manifest;
    if (byId.has(id)) {
      fail(pack, 'id', `Duplicate pack ${id}`);
    }
    byId.set(id, pack);
    checkFiles(pack, fail);
    checkDeclaredFileRows(pack, fail);
  }
  return byId;
};

const dependencyOrder = (byId: ReadonlyMap<string, PackInput>, fail: Report) => {
  const packs: PackInput[] = [];
  const visiting = new Set<string>();
  const dependencies = new Map<string, Set<string>>();
  const visit = (pack: PackInput): Set<string> => {
    const { id } = pack.manifest;
    const found = dependencies.get(id);
    if (found) {
      return found;
    }
    if (visiting.has(id)) {
      fail(pack, 'dependencies', `Pack ${id}: dependency cycle ${[...visiting, id].join(' -> ')}`);
      return new Set();
    }
    visiting.add(id);
    const reachable = new Set<string>();
    for (const dependency of pack.manifest.dependencies) {
      const owner = byId.get(dependency);
      if (!owner) {
        fail(pack, 'dependencies', `Pack ${id}: missing dependency ${dependency}; enable that pack`);
        continue;
      }
      reachable.add(dependency);
      for (const transitive of visit(owner)) {
        reachable.add(transitive);
      }
    }
    visiting.delete(id);
    dependencies.set(id, reachable);
    packs.push(pack);
    return reachable;
  };
  byId.forEach(visit);
  return { packs, dependencies };
};

const contentEntries = (data: unknown): string[] => {
  if (!isPlainRecord(data)) {
    return [];
  }
  const entries = CONTENT_SECTION_KEYS.flatMap((section) => {
    const rows = data[section];
    return Array.isArray(rows)
      ? rows.filter((row) => isPlainRecord(row) && typeof row.id === 'string').map((row) => `${section}:${row.id}`)
      : [];
  });
  if (data.dayCycle !== undefined) {
    entries.push('dayCycle:dayCycle');
  }
  return entries;
};

/** The entries each of a pack's content files sets, by the path its manifest lists. */
const packFileEntries = (pack: PackInput): { path: string; entries: string[] }[] => {
  const sources = packSources(pack);
  return pack.manifest.files
    .filter(({ kind }) => kind === 'content')
    .map(({ path }, index) => ({ path, entries: contentEntries(sources[index]!.data) }));
};

/** One pack may set an entry id in one file only. */
const checkSameIdFiles = (
  pack: PackInput,
  files: readonly { path: string; entries: string[] }[],
  fail: Report,
): void => {
  const seen = new Map<string, string>();
  for (const { path, entries } of files) {
    for (const entry of entries) {
      const first = seen.get(entry);
      if (first !== undefined && first !== path) {
        fail(pack, 'files', `Pack ${pack.manifest.id}: entry ${entry} is set by both ${first} and ${path}; keep one`);
      }
      seen.set(entry, first ?? path);
    }
  }
};

const entrySetters = (packs: readonly PackInput[], fail: Report): Map<string, PackInput[]> => {
  const setters = new Map<string, PackInput[]>();
  for (const pack of packs) {
    const files = packFileEntries(pack);
    checkSameIdFiles(pack, files, fail);
    const addresses = new Set(files.flatMap(({ entries }) => entries));
    if (pack.manifest.defaultStart !== undefined) {
      addresses.add('defaultStart');
    }
    for (const entry of addresses) {
      setters.set(entry, [...(setters.get(entry) ?? []), pack]);
    }
  }
  return setters;
};

/** A setter that displaces an owner's entry must depend on the owner and declare the override. */
const checkOverride = (
  { setter, owner, entry, depends }: { setter: PackInput; owner: PackInput; entry: string; depends: boolean },
  fail: Report,
): void => {
  const declared = setter.manifest.overrides.some(
    (override) => override.pack === owner.manifest.id && override.entry === entry,
  );
  if (!(depends && declared)) {
    fail(
      setter,
      'overrides',
      `Pack ${setter.manifest.id}: entry ${entry} overrides pack ${owner.manifest.id}; declare the dependency and override`,
    );
  }
};

const checkOverrides = (
  setters: ReadonlyMap<string, readonly PackInput[]>,
  dependencies: ReadonlyMap<string, ReadonlySet<string>>,
  fail: Report,
): void => {
  for (const [entry, history] of setters) {
    // The last setter answers for every earlier one. A middle setter answers only for earlier setters it depends on:
    // independent setters are a clash that a later pack settles by depending on and declaring both
    // (`docs/decisions/0007-typed-field-patches.md`, "Conflicts").
    history.forEach((setter, index) => {
      const last = index === history.length - 1;
      for (const owner of history.slice(0, index)) {
        const depends = dependencies.get(setter.manifest.id)!.has(owner.manifest.id);
        if (last || depends) {
          checkOverride({ setter, owner, entry, depends }, fail);
        }
      }
    });
  }
};

const patchTargets = (data: unknown): string[] =>
  isPlainRecord(data) && Array.isArray(data.patches)
    ? data.patches
        .filter((patch) => isPlainRecord(patch) && typeof patch.section === 'string' && typeof patch.id === 'string')
        .map((patch) => `${patch.section}:${patch.id}`)
    : [];

/**
 * Additions commute, so a patch declares no override, but it may add only to an entry its own pack or a dependency
 * sets. A target no pack sets is left to the content merge, which reports it at the patch.
 */
const checkPatches = (
  packs: readonly PackInput[],
  setters: ReadonlyMap<string, readonly PackInput[]>,
  dependencies: ReadonlyMap<string, ReadonlySet<string>>,
  fail: Report,
): void => {
  for (const pack of packs) {
    const reach = dependencies.get(pack.manifest.id)!;
    for (const target of new Set(packSources(pack).flatMap(({ data }) => patchTargets(data)))) {
      const history = setters.get(target);
      if (history && !history.some((setter) => setter === pack || reach.has(setter.manifest.id))) {
        fail(
          pack,
          'dependencies',
          `Pack ${pack.manifest.id}: patch ${target} targets an entry pack ${history.at(-1)!.manifest.id} sets; declare the dependency`,
        );
      }
    }
  }
};

interface ContentReference {
  /** The referring entry, as `section:id`. */
  from: string;
  /** The referenced entry, as `section:id`. */
  target: string;
}

// Raw reads: a malformed row is the content merge's to report, so a reference that is not a plain id is skipped.
const recordsAt = (data: unknown, field: string): Record<string, unknown>[] =>
  isPlainRecord(data) && Array.isArray(data[field]) ? data[field].filter(isPlainRecord) : [];
const idAt = (data: unknown, ...fields: string[]): string | undefined => {
  const value = fields.reduce<unknown>((at, field) => (isPlainRecord(at) ? at[field] : undefined), data);
  return typeof value === 'string' ? value : undefined;
};
type Target = readonly [section: string, id: string | undefined];
const referencesFrom = (from: string, targets: readonly Target[]): ContentReference[] =>
  targets.flatMap(([section, id]) => (id === undefined ? [] : [{ from, target: `${section}:${id}` }]));

/** Granted start rows, whether a start defines them or a patch adds them. */
const startGrantReferences = (from: string, rows: unknown): ContentReference[] =>
  referencesFrom(from, [
    ...recordsAt(rows, 'abilities').map((row): Target => ['abilities', idAt(row, 'ability')]),
    ...recordsAt(rows, 'pools').map((row): Target => ['pools', idAt(row, 'pool')]),
  ]);

/** References whose target a pack must reach through its own entries or declared dependencies. */
const contentReferences = (data: unknown): ContentReference[] => [
  ...recordsAt(data, 'rules').flatMap((rule) =>
    referencesFrom(
      `rules:${idAt(rule, 'id')}`,
      recordsAt(rule, 'effects').map((effect): Target => ['damageKinds', idAt(effect, 'damageKind')]),
    ),
  ),
  ...recordsAt(data, 'abilities').flatMap((ability) =>
    referencesFrom(`abilities:${idAt(ability, 'id')}`, [
      ['rules', idAt(ability, 'rule')],
      ['pools', idAt(ability, 'cost', 'pool')],
    ]),
  ),
  ...recordsAt(data, 'items').flatMap((item) =>
    referencesFrom(`items:${idAt(item, 'id')}`, [['abilities', idAt(item, 'casting', 'ability')]]),
  ),
  ...recordsAt(data, 'starts').flatMap((start) => startGrantReferences(`starts:${idAt(start, 'id')}`, start)),
  ...recordsAt(data, 'patches')
    .filter((patch) => patch.section === 'starts')
    .flatMap((patch) => startGrantReferences(`patch starts:${idAt(patch, 'id')}`, patch.add)),
];

const checkReferenceDependencies = (
  packs: readonly PackInput[],
  setters: ReadonlyMap<string, readonly PackInput[]>,
  dependencies: ReadonlyMap<string, ReadonlySet<string>>,
  fail: Report,
): void => {
  for (const pack of packs) {
    const reach = dependencies.get(pack.manifest.id)!;
    const links = packSources(pack).flatMap(({ data }) => contentReferences(data));
    for (const { from, target } of links) {
      const owners = setters.get(target);
      if (owners && !owners.some((owner) => owner === pack || reach.has(owner.manifest.id))) {
        fail(
          pack,
          'dependencies',
          `Pack ${pack.manifest.id}: ${from} references ${target} outside its declared dependencies`,
        );
      }
    }
  }
};

export const admitPacks = (
  inputs: readonly PackInput[],
): { packs: PackInput[]; sources: ContentSource[]; issues: ContentIssue[] } => {
  const issues: ContentIssue[] = [];
  const fail: Report = (pack, path, message) => issues.push({ source: pack.source, path, message });
  const byId = indexPacks(inputs, fail);
  if (issues.length > 0) {
    return { packs: [], sources: [], issues };
  }
  const { packs, dependencies } = dependencyOrder(byId, fail);
  if (issues.length === 0) {
    const setters = entrySetters(packs, fail);
    checkOverrides(setters, dependencies, fail);
    checkPatches(packs, setters, dependencies, fail);
    checkReferenceDependencies(packs, setters, dependencies, fail);
  }
  return issues.length > 0
    ? { packs: [], sources: [], issues }
    : { packs, sources: packs.flatMap(packSources), issues };
};
