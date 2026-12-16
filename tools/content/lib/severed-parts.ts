import built from '../../../packages/skelly-assets/built/manifest.json' with { type: 'json' };
import index from '../../../packages/skelly-assets/built/skelly.body/severed/index.json' with { type: 'json' };
import { sorted } from './order.ts';

const titles = new Map(built.models.filter((row) => row.kind === 'severed-part').map((row) => [row.id, row.title]));

export function title(id: string) {
  const name = titles.get(id);
  if (name === undefined) {
    throw new Error(`Missing severed part title for ${id}`);
  }
  return name;
}

function entries<T>(record: Record<string, T>) {
  return sorted(Object.keys(record)).map((key) => [key, record[key] as T] as const);
}

// A cut must not carry mass another cut already took. The release bakes variants for each set
// of missing parts below the cut point, so the game need not name specific bones.
interface Variant {
  without: string[];
  model: {
    id: string;
    file: string;
    parts: Record<string, { massKg: number; centreOfMass: number[] }>;
    paintable?: string[];
  };
}

const byType: Record<string, Record<string, Variant[]>> = index;
export const parts = entries(byType).flatMap(([type, bones]) =>
  entries(bones).flatMap(([bone, variants]) => variants.map(({ without, model }) => ({ type, bone, without, model }))),
);
export const models = parts.map((part) => part.model);
export const ids = models.map((model) => model.id);

export const itemsOf = (type: string) =>
  Object.fromEntries(
    entries(byType[type] ?? {}).map(([bone, variants]) => [
      bone,
      variants.map(({ without, model }) => ({ without, item: model.id })),
    ]),
  );
