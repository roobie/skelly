// The asset manifest: where each file under a pack's assets directory came from (`packages/deadvox/DESIGN.md`, "Assets and credits"). A source is one download; the credits screen is drawn from
// it. Only licences we accept are allowed, and the ones that need credit need an
// author and a link. The checks against the files themselves take a list of them, so
// they stay pure; the validator reads the disk.

import {
  array,
  type InferOutput,
  nonEmpty,
  nullable,
  optional,
  picklist,
  pipe,
  regex,
  safeParse,
  strictObject,
  string,
} from 'valibot';
import { type ContentIssue, type Registry, schemaIssues } from './content.ts';

export const LICENCES = {
  'CC0-1.0': { name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/', credit: false },
  'CC-BY-3.0': { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/', credit: true },
  'CC-BY-4.0': { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', credit: true },
  'CC-BY-NC-SA-4.0': {
    name: 'CC BY-NC-SA 4.0',
    url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    credit: true,
  },
  'OFL-1.1': { name: 'SIL OFL 1.1', url: 'https://openfontlicense.org', credit: true },
  NONE: { name: 'No licence required', url: null, credit: false },
} as const;

type LicenceId = keyof typeof LICENCES;

const LICENCE_IDS = Object.keys(LICENCES) as LicenceId[];
const Text = pipe(string(), nonEmpty('must not be empty'));
const Page = pipe(string(), regex(/^https:\/\/\S+$/, 'expected an https URL'));

const SourceSchema = strictObject({
  title: Text,
  /** The page it came from. */
  url: nullable(Page),
  /** The pages of the other works it holds. A file has one source, so a layered one names them all here. */
  alsoFrom: optional(array(Page)),
  author: nullable(Text),
  licence: picklist(LICENCE_IDS, `must be one of: ${LICENCE_IDS.join(', ')}`),
  /** The file downloaded from the page. */
  download: nullable(Text),
  /** The pack's files made from it, as paths within the pack; a released sound's takes keep the release's sounds/. */
  files: pipe(
    array(
      pipe(
        string(),
        regex(/^(?:assets|sounds)\/[a-z0-9_./-]+$/, 'expected a path under assets/ or sounds/, in lowercase'),
      ),
    ),
    nonEmpty('needs at least one file'),
  ),
  /** What we changed, which CC BY asks us to say. */
  changes: nullable(Text),
});

const ManifestSchema = strictObject({ sources: array(SourceSchema) });

export type AssetSource = InferOutput<typeof SourceSchema>;
export type Manifest = InferOutput<typeof ManifestSchema>;

/** Checks a pack's manifest. An unusable manifest comes back empty, with its issues. */
export const validateManifest = (source: string, data: unknown): { manifest: Manifest; issues: ContentIssue[] } => {
  const result = safeParse(ManifestSchema, data);
  if (!result.success) {
    return { manifest: { sources: [] }, issues: schemaIssues(source, result.issues) };
  }
  const issues: ContentIssue[] = [];
  const claimed = new Map<string, number>();
  result.output.sources.forEach((asset, i) => {
    const path = `sources[${i}]`;
    if (LICENCES[asset.licence].credit) {
      if (asset.author === null) {
        issues.push({ source, path: `${path}.author`, message: `${asset.licence} needs an author` });
      }
      if (asset.url === null) {
        issues.push({ source, path: `${path}.url`, message: `${asset.licence} needs a link to the source` });
      }
    }
    asset.files.forEach((file, j) => {
      const first = claimed.get(file);
      if (first === undefined) {
        claimed.set(file, i);
      } else {
        issues.push({
          source,
          path: `${path}.files[${j}]`,
          message: `"${file}" is already listed by sources[${first}]`,
        });
      }
    });
  });
  return { manifest: result.output, issues };
};

/** The compiled manifest's path within its pack. */
export const MANIFEST_PATH = 'assets/manifest.json';

/** The pack holding a content file, which sits at its pack's top level. */
export const contentFilePack = (file: string): string => file.slice(0, Math.max(file.lastIndexOf('/'), 0));

const manifestPack = (source: string): string =>
  source.endsWith(`/${MANIFEST_PATH}`) ? source.slice(0, -MANIFEST_PATH.length - 1) : source;

/** A manifest of several packs, whose sources keep their pack because a pack path is unique only within its pack. */
export interface PackedManifest {
  sources: (AssetSource & { pack: string })[];
}

/** Checks each pack's manifest on its own, then lists every source with its pack. */
export const mergeManifests = (
  manifests: readonly { source: string; data: unknown }[],
): { manifest: PackedManifest; issues: ContentIssue[] } => {
  const checked = manifests.map(({ source, data }) => ({ source, ...validateManifest(source, data) }));
  return {
    manifest: {
      sources: checked.flatMap(({ source, manifest }) =>
        manifest.sources.map((asset) => ({ ...asset, pack: manifestPack(source) })),
      ),
    },
    issues: checked.flatMap(({ issues }) => issues),
  };
};

// Jsonnet and TypeScript authoring files are build inputs, not runtime assets requiring a separate asset credit.
const AUTHORING_FILE = /\.(?:jsonnet|libsonnet|ts)$/;

/**
 * Checks a pack's files against its manifest: every file in the assets directory comes from a
 * listed source, and every file a source lists exists. `files` are the pack's files
 * in that directory, as paths within the pack.
 */
export const assetFileIssues = (source: string, manifest: Manifest, files: readonly string[]): ContentIssue[] => {
  const present = new Set(files);
  const listed = new Set(manifest.sources.flatMap((s) => s.files));
  const issues: ContentIssue[] = [];
  manifest.sources.forEach((asset, i) => {
    asset.files.forEach((file, j) => {
      if (!present.has(file)) {
        issues.push({ source, path: `sources[${i}].files[${j}]`, message: `"${file}" is not in the pack` });
      }
    });
  });
  for (const file of [...present].sort()) {
    if (file !== MANIFEST_PATH && !AUTHORING_FILE.test(file) && !listed.has(file)) {
      issues.push({ source, path: 'sources', message: `"${file}" is in the pack but no source lists it` });
    }
  }
  return issues;
};

/** Checks that every model's file exists; `exists` answers for a path within the pack of the content file. */
export const soundFileIssues = (
  registry: Registry,
  exists: (contentFile: string, file: string) => boolean,
): ContentIssue[] =>
  [...registry.sounds.values()].flatMap((sound) => {
    const origin = registry.soundOrigins.get(sound.id)!;
    return sound.variants.flatMap((file, i) =>
      typeof file !== 'string' || exists(origin.source, file)
        ? []
        : [{ source: origin.source, path: `${origin.path}.variants[${i}]`, message: `"${file}" is not in the pack` }],
    );
  });

export const cursorFileIssues = (
  registry: Registry,
  exists: (contentFile: string, file: string) => boolean,
): ContentIssue[] =>
  [...registry.cursors.values()].flatMap((cursor) => {
    const origin = registry.contentOrigins.get(`cursors:${cursor.id}`)!;
    return exists(origin.source, cursor.image)
      ? []
      : [{ source: origin.source, path: `${origin.path}.image`, message: `"${cursor.image}" is not in the pack` }];
  });

export const fontFileIssues = (
  registry: Registry,
  exists: (contentFile: string, file: string) => boolean,
): ContentIssue[] =>
  [...registry.fonts.values()].flatMap((font) => {
    const origin = registry.contentOrigins.get(`fonts:${font.id}`)!;
    return exists(origin.source, font.file)
      ? []
      : [{ source: origin.source, path: `${origin.path}.file`, message: `"${font.file}" is not in the pack` }];
  });

export const modelFileIssues = (
  registry: Registry,
  exists: (contentFile: string, file: string) => boolean,
): ContentIssue[] =>
  [...registry.models.values()].flatMap((model) => {
    const origin = registry.modelOrigins.get(model.id)!;
    return exists(origin.source, model.file)
      ? []
      : [{ source: origin.source, path: `${origin.path}.file`, message: `"${model.file}" is not in the pack` }];
  });
