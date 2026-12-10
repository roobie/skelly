// `metadata` is the calling mod's generated item material file, so a mod classifies only its own models.
// A model's `pieces` are the distinct primitive `piece` names its GLB draws, which a worn model may cover.
// `overrides` name wear classes per model file and `supplies` a model's supply; both belong to that mod.
export type WearClass =
  | 'metal'
  | 'cloth'
  | 'polymer'
  | 'wood'
  | 'glass'
  | 'paper'
  | 'organic'
  | 'wax'
  | 'mineral'
  | 'fuel';

export interface AssetMetadata {
  materials: (string | null)[];
  bounds?: { min: number[]; max: number[] };
  pieces?: string[];
}

export interface Supply {
  kind: string;
  [key: string]: unknown;
}

export interface PresentedModel {
  id: string;
  file: string;
}

export interface ItemPresentation {
  materials: WearClass[];
  wear: 'core';
  supply: Supply;
}

const prefixes: Record<string, WearClass> = {
  steel: 'metal',
  iron: 'metal',
  alu: 'metal',
  brass: 'metal',
  copper: 'metal',
  scrap: 'metal',
  paint: 'metal',
  cloth: 'cloth',
  cord: 'cloth',
  webbing: 'cloth',
  reflective: 'polymer',
  wood: 'wood',
  rubber: 'polymer',
  plastic: 'polymer',
  polymer: 'polymer',
  glass: 'glass',
  paperboard: 'paper',
  'paper-': 'paper',
  body: 'organic',
  wax: 'wax',
  tape: 'polymer',
  stone: 'mineral',
  fuel: 'fuel',
};

function classify(material: string | null): WearClass {
  const matches = Object.keys(prefixes)
    .sort()
    .filter((prefix) => material !== null && material.startsWith(prefix))
    .map((prefix) => prefixes[prefix]);
  if (matches.length !== 1) throw new Error('Material needs an explicit wear class: ' + String(material));
  return matches[0];
}

export function itemPresentation(
  metadata: Record<string, AssetMetadata>,
  overrides: Record<string, WearClass[]> = {},
  supplies: Record<string, Supply> = {},
) {
  const decorate = <M extends PresentedModel>(model: M) => {
    const asset = metadata[model.file];
    if (!Object.hasOwn(metadata, model.file)) throw new Error(`Field does not exist: ${model.file}`);
    const filename = model.file.replaceAll('assets/models/', '').replaceAll('.glb', '');
    const materials = Object.hasOwn(overrides, filename) ? overrides[filename] : asset.materials.map(classify);
    if (materials.length !== asset.materials.length)
      throw new Error('Wear classes must cover every material: ' + model.id);
    const itemPresentation: ItemPresentation = {
      materials,
      wear: 'core',
      supply: Object.hasOwn(supplies, model.id) ? supplies[model.id] : { kind: 'none' },
    };
    return {
      ...model,
      ...(asset.bounds === undefined ? {} : { drawnBounds: asset.bounds }),
      ...(asset.pieces === undefined ? {} : { pieces: asset.pieces }),
      itemPresentation,
    };
  };
  return {
    pack: <M extends PresentedModel, P extends { models: M[] }>(pack: P) => ({
      ...pack,
      models: pack.models.map(decorate),
    }),
  };
}
