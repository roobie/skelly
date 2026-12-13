import prefixes from './item-material-prefixes.json' with { type: 'json' };

interface Model {
  readonly id: string;
  readonly file: string;
}

/** A model the asset release does not index: its file sits at the mod's standard model path. */
export function glb(id: string) {
  return { id, file: `assets/models/${id}.glb` };
}

export type Supply =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'fill';
      readonly piece: string;
      readonly axis: 'x' | 'y' | 'z';
      readonly bands: readonly { readonly from: number; readonly scale: number }[];
    };

interface Asset {
  readonly materials: readonly (string | null)[];
  readonly bounds?: { readonly min: readonly number[]; readonly max: readonly number[] };
  readonly pieces?: readonly string[];
}

const classes = Object.entries(prefixes);

function classify(material: string | null): string {
  const matches = classes.filter(([prefix]) => material?.startsWith(prefix));
  const [match] = matches;
  if (match === undefined || matches.length !== 1) {
    throw new Error(`Material needs an explicit wear class: ${material}`);
  }
  return match[1];
}

/** A mod classifies only its own models, using its generated metadata and per-file wear overrides. */
export function itemPresentation(
  metadata: Readonly<Record<string, Asset>>,
  overrides: Readonly<Record<string, readonly string[]>> = {},
  supplies: Readonly<Record<string, Supply>> = {},
) {
  const wearByFile = new Map(Object.entries(overrides));
  const supplyById = new Map(Object.entries(supplies));

  function decorate<T extends Model>(model: T) {
    const asset = metadata[model.file];
    if (asset === undefined) {
      throw new Error(`Missing item material metadata: ${model.file}`);
    }
    const filename = model.file.replaceAll('assets/models/', '').replaceAll('.glb', '');
    const materials = wearByFile.get(filename) ?? asset.materials.map(classify);
    if (materials.length !== asset.materials.length) {
      throw new Error(`Wear classes must cover every material: ${model.id}`);
    }
    const supply: Supply = supplyById.get(model.id) ?? { kind: 'none' };
    return {
      ...model,
      ...(asset.bounds === undefined ? {} : { drawnBounds: asset.bounds }),
      ...(asset.pieces === undefined ? {} : { pieces: asset.pieces }),
      itemPresentation: { materials, wear: 'core', supply },
    };
  }

  return {
    pack<M extends Model, T extends object>({ models, ...rest }: T & { readonly models: readonly M[] }) {
      return { ...rest, models: models.map(decorate) };
    },
  };
}
