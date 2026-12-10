import built from '../../../packages/skelly-assets/built/manifest.json' with { type: 'json' };

interface Credits {
  author: string;
  licence: string;
}
interface ModelRow {
  id: string;
  pack: string;
  path: string;
  credits: Credits;
  body?: string;
  clips?: string;
}
interface SoundRow {
  pack: string;
  variants: { path: string }[];
  credits: Credits;
}
interface MotionRow {
  id: string;
  pack: string;
  path: string;
  rig: string;
}
export interface Release {
  packs: Record<string, { files: string[] }>;
  models: ModelRow[];
  sounds: SoundRow[];
  motions: MotionRow[];
}
export interface ActorFigure {
  id: string;
  body: string;
  clips: string;
  mesh: string;
}

const release: Release = built;

const rows = (id: string): ModelRow[] => release.models.filter((model) => model.pack === id);
const credit = (row: { credits: Credits }): string => row.credits.author + '\n' + row.credits.licence;
function references(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(references);
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return Object.keys(object)
      .sort()
      .flatMap((key) => references(object[key]));
  }
  return [];
}
// Membership by key: a list test scans, and these lists run to thousands.
const lookup = (values: string[]): Set<string> => new Set(values);
const sortedSet = (values: string[]): string[] => [...new Set(values)].sort();
const lastSegment = (path: string): string => {
  const parts = path.split('/');
  return parts[parts.length - 1];
};

export function consumed(id: string, consumers: { models?: { id: string }[] }[], from: Release = release) {
  const declared = Object.hasOwn(from.packs, id) ? from.packs[id].files : [];
  const models = consumers.flatMap((consumer) => (Object.hasOwn(consumer, 'models') ? consumer.models! : []));
  const sidecarNames = lookup(models.map((model) => model.id + '.model.json'));
  const wanted = lookup(references(consumers));
  const files = declared.filter((path) => wanted.has(path) || sidecarNames.has(lastSegment(path)));
  const selectedFiles = lookup(files);
  // Each selected released file with the credit of the row that ships it: a model's mesh or a sound's takes.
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
    sources: sortedSet(selected.map(credit)).map((key) => {
      const matching = selected.filter((row) => credit(row) === key);
      return {
        title: 'skelly-assets built assets',
        url: 'https://github.com/roobie/skelly-assets',
        author: matching[0].credits.author,
        licence: matching[0].credits.licence,
        download: null,
        files: matching.map((row) => row.path).sort(),
        changes: null,
      };
    }),
  };
}

// One actor figure row per built model with a body: its key and the declared files holding its body, clips and mesh.
export const figures = (id: string): ActorFigure[] =>
  rows(id)
    .filter((row) => Object.hasOwn(row, 'body'))
    .map((row) => {
      if (row.body === undefined || row.clips === undefined)
        throw new Error(`Field does not exist: ${row.body === undefined ? 'body' : 'clips'}`);
      return { id: row.id, body: row.body, clips: row.clips, mesh: row.path };
    });

// The pack's released motions entry `motions`: its key and the declared files holding the rig and the clips.
export const motions = (id: string, motionsId: string) =>
  release.motions
    .filter((entry) => entry.pack === id && entry.id === motionsId)
    .map((entry) => ({ id: entry.id, rig: entry.rig, clips: entry.path }));
