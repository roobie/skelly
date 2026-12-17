// Why a pack declares only the released files its content consumes: `docs/jsonnet.md`, "Source boundaries".
import built from '../../../packages/skelly-assets/built/manifest.json' with { type: 'json' };
import { sorted, sortedSet } from './order.ts';

interface Credits {
  readonly author: string;
  readonly licence: string;
}

/** The part of the asset release a pack's declarations read; each function takes only the fields it reads. */
export interface Release {
  readonly packs: Readonly<Record<string, { readonly files: readonly string[] } | undefined>>;
  readonly models: readonly {
    readonly id: string;
    readonly pack: string;
    readonly path: string;
    readonly credits: Credits;
    readonly body?: string;
    readonly clips?: string;
  }[];
  readonly sounds: readonly {
    readonly pack: string;
    readonly credits: Credits;
    readonly variants: readonly { readonly path: string }[];
  }[];
  readonly motions: readonly {
    readonly id: string;
    readonly pack: string;
    readonly rig: string;
    readonly path: string;
  }[];
}

/** A credits entry of an asset manifest's `sources`. */
export interface Source {
  readonly title: string;
  readonly url: string | null;
  readonly author: string;
  readonly licence: string;
  readonly download: string | null;
  readonly files: readonly string[];
  readonly changes: string | null;
}

const release: Release = built;

const references = (value: unknown): string[] => {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(references);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap(references);
  }
  return [];
};

const credit = (credits: Credits): string => `${credits.author}\n${credits.licence}`;

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * The released files of pack `id` that `consumers`, the pack's compiled content documents, name or carry a model
 * sidecar for, and one credits source per distinct author and licence among them.
 */
export function consumed(
  id: string,
  consumers: readonly unknown[],
  from: Pick<Release, 'packs' | 'models' | 'sounds'> = release,
): { files: string[]; sources: Source[] } {
  const declared = from.packs[id]?.files ?? [];
  const models = consumers.flatMap((consumer) =>
    typeof consumer === 'object' && consumer !== null && 'models' in consumer && Array.isArray(consumer.models)
      ? (consumer.models as readonly { id: string }[])
      : [],
  );
  const sidecarNames = new Set(models.map((model) => `${model.id}.model.json`));
  const wanted = new Set(references(consumers));
  const files = declared.filter((path) => wanted.has(path) || sidecarNames.has(fileName(path)));
  const selectedFiles = new Set(files);
  const selected = [
    ...from.models
      .filter((row) => row.pack === id && selectedFiles.has(row.path))
      .map((row) => ({ path: row.path, credits: row.credits })),
    ...from.sounds
      .filter((row) => row.pack === id)
      .flatMap((row) =>
        row.variants
          .filter((variant) => selectedFiles.has(variant.path))
          .map((variant) => ({ path: variant.path, credits: row.credits })),
      ),
  ];
  return {
    files,
    sources: sortedSet(selected.map((row) => credit(row.credits))).map((key) => {
      const matching = selected.filter((row) => credit(row.credits) === key);
      const [first] = matching;
      if (first === undefined) {
        throw new Error(`no released file has the credit ${key}`);
      }
      return {
        title: 'skelly-assets built assets',
        url: 'https://github.com/roobie/skelly-assets',
        author: first.credits.author,
        licence: first.credits.licence,
        download: null,
        files: sorted(matching.map((row) => row.path)),
        changes: null,
      };
    }),
  };
}

/** An actor figure row: its key and the declared files holding its body, clips and mesh. */
export interface Figure {
  readonly id: string;
  readonly body: string;
  readonly clips: string;
  readonly mesh: string;
}

/**
 * One actor figure row per built model of pack `id` that declares a body and clips. A model with neither is no actor
 * figure and is skipped; one with only one of them is an authoring error and throws.
 */
export function figures(id: string, from: Pick<Release, 'models'> = release): Figure[] {
  return from.models.flatMap((row) => {
    if (row.pack !== id || (row.body === undefined && row.clips === undefined)) {
      return [];
    }
    if (row.body === undefined || row.clips === undefined) {
      throw new Error(`model ${row.id} of ${id} declares only one of body and clips`);
    }
    return [{ id: row.id, body: row.body, clips: row.clips, mesh: row.path }];
  });
}

/** A released motions entry: its key and the declared files holding the rig and the clips. */
export interface Motion {
  readonly id: string;
  readonly rig: string;
  readonly clips: string;
}

/** The pack's released motions entry `motionsId`. */
export function motions(id: string, motionsId: string, from: Pick<Release, 'motions'> = release): Motion[] {
  return from.motions
    .filter((entry) => entry.pack === id && entry.id === motionsId)
    .map((entry) => ({ id: entry.id, rig: entry.rig, clips: entry.path }));
}
