import { claimed } from './capabilities.ts';
import type { ModelDef, Registry } from './content.ts';

const bandIssues = (bands: readonly { readonly from: number }[]): string[] =>
  bands[0]?.from !== 0 || bands.some((band, index) => index > 0 && band.from <= bands[index - 1]!.from)
    ? ['bands must start at zero and increase strictly']
    : [];

type ItemWearDef = NonNullable<ReturnType<Registry['itemWear']['get']>>;

/** A part in better condition never shows more wear, so a player can compare spares by eye. */
const strengthIssues = (registry: Registry, { recipes, strengths }: ItemWearDef): string[] => {
  if ((recipes === undefined) !== (strengths === undefined)) {
    return ['wear recipes and their strengths come together'];
  }
  if (!strengths) {
    return [];
  }
  const issues: string[] = [];
  const bands = claimed(registry.inventory, 'player')?.conditionBands;
  if (bands && strengths.length !== bands.length) {
    issues.push('wear strengths need one value per inventory condition band');
  }
  if (strengths.some((strength, index) => index > 0 && strength > strengths[index - 1]!)) {
    issues.push('wear strengths must not increase with condition');
  }
  return issues;
};

const recipeIssues = (wear: ItemWearDef | undefined, materials: number, recipes: readonly string[]): string[] => [
  ...(recipes.length === materials ? [] : ['every material class must have exactly one wear recipe']),
  ...recipes
    .filter((recipe) => !(wear?.recipes && Object.hasOwn(wear.recipes, recipe)))
    .map((recipe) => `wear look has no recipe "${recipe}"`),
];

const modelIssues = (registry: Registry, model: ModelDef): string[] => {
  const presentation = model.itemPresentation;
  if (!presentation) {
    return [];
  }
  const issues: string[] = [];
  const wear = registry.itemWear.get(presentation.wear);
  if (!wear) {
    issues.push(`no item wear look "${presentation.wear}"`);
  }
  for (const material of presentation.materials) {
    if (wear?.bands.some((band) => !Object.hasOwn(band.tints, material))) {
      issues.push(`wear band has no tint for material class "${material}"`);
    }
  }
  if (presentation.recipes) {
    issues.push(...recipeIssues(wear, presentation.materials.length, presentation.recipes));
  }
  if (presentation.supply.kind === 'fill') {
    issues.push(...bandIssues(presentation.supply.bands));
  }
  return issues;
};

/** A vehicle part shows its condition by surface marks, so its model has to choose them. */
const unmarkedPartModels = (registry: Registry): ModelDef[] => [
  ...new Set(
    [...registry.items.values()].flatMap((item) => {
      const model = item.vehicle && registry.models.get(item.model ?? '');
      return model && !model.itemPresentation?.recipes ? [model] : [];
    }),
  ),
];

export const itemPresentationIssues = (
  registry: Registry,
): { id: string; section: 'models' | 'itemWear'; message: string }[] => [
  ...unmarkedPartModels(registry).map((model) => ({
    id: model.id,
    section: 'models' as const,
    message: "a vehicle part's model needs a wear recipe for each material",
  })),
  ...[...registry.itemWear.values()].flatMap((wear) =>
    [...bandIssues(wear.bands), ...strengthIssues(registry, wear)].map((message) => ({
      id: wear.id,
      section: 'itemWear' as const,
      message,
    })),
  ),
  ...[...registry.models.values()].flatMap((model) =>
    modelIssues(registry, model).map((message) => ({ id: model.id, section: 'models' as const, message })),
  ),
];

interface PresentationAsset {
  readonly materials?: readonly { readonly name?: string }[];
  readonly nodes?: readonly { readonly name?: string }[];
  readonly meshes?: readonly { readonly primitives: readonly { readonly material?: number }[] }[];
}

/** Material indices belong to glTF, including unnamed materials; names alone cannot cover every surface. */
export const modelPresentationAssetIssues = (model: ModelDef, asset: PresentationAsset): string[] => {
  const presentation = model.itemPresentation;
  if (!presentation) {
    return ['model needs explicit item material classes and supply selection'];
  }
  const issues: string[] = [];
  const defaultMaterial = asset.meshes?.some((mesh) =>
    mesh.primitives.some((primitive) => primitive.material === undefined),
  )
    ? 1
    : 0;
  const slots = (asset.materials?.length ?? 0) + defaultMaterial;
  if (presentation.materials.length !== slots) {
    issues.push('every model material must have exactly one wear class');
  }
  if (presentation.recipes && presentation.recipes.length !== slots) {
    issues.push('every model material must have exactly one wear recipe');
  }
  if (model.emissiveMaterial && !asset.materials?.some((material) => material.name === model.emissiveMaterial)) {
    issues.push(`no emissive material "${model.emissiveMaterial}"`);
  }
  if (presentation.supply.kind === 'fill') {
    const { piece } = presentation.supply;
    if (!asset.nodes?.some((node) => node.name === piece)) {
      issues.push(`no fill piece "${piece}"`);
    }
  }
  return issues;
};
