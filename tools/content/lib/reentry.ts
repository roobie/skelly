// The TypeScript copy of `tools/jsonnet/lib/reentry.libsonnet`, paired with it while Jsonnet still imports that
// library; see `test/content-library-pairs.test.mjs`, `PAIRS`.
//
// The recipe sources are not migrated yet, so this reads their compiled outputs.
import constructionRecipes from '../../../packages/mods/skelly.basic-recipes/basic-recipes-construction.json' with {
  type: 'json',
};
import itemRecipes from '../../../packages/mods/skelly.basic-recipes/basic-recipes-items.json' with { type: 'json' };
import meleeItems from '../../../packages/mods/skelly.melee/melee-items.json' with { type: 'json' };

type KitDestination =
  | { readonly kind: 'worn' }
  | { readonly kind: 'pile'; readonly pos: readonly [number, number, number] }
  | { readonly kind: 'hand'; readonly role: 'dominant' | 'off' }
  | { readonly kind: 'pocket'; readonly parent: string; readonly pocket: number }
  | { readonly kind: 'slot'; readonly parent: string; readonly slot: string };

export interface StartKitEntry {
  readonly id: string;
  readonly item: string;
  readonly count?: number;
  readonly condition?: number;
  readonly fill?: number;
  readonly lit?: true;
  readonly paperMap?: { readonly x: number; readonly z: number };
  readonly cartridges?: readonly string[];
  readonly tube?: readonly string[];
  readonly cylinder?: {
    readonly chambers: readonly (
      | { readonly state: 'empty' | 'case' }
      | { readonly state: 'round'; readonly roundType: string }
    )[];
    readonly aligned: number;
    readonly open: boolean;
    readonly cocked: boolean;
  };
  readonly destination: KitDestination;
  readonly emptySlots?: readonly string[];
}

export interface StartWound {
  readonly region: string;
  readonly bleeding: string;
}

export interface StartAbility {
  readonly ability: string;
  readonly level: number;
}

export interface StartPool {
  readonly pool: string;
}

export interface Reentry {
  readonly id: string;
  readonly kit: readonly StartKitEntry[];
  readonly wounds: readonly StartWound[];
  readonly allSkills?: number | null;
  readonly skills: Readonly<Record<string, number>>;
  readonly attributes: Readonly<Record<string, number>>;
  readonly abilities: readonly StartAbility[];
  readonly pools: readonly StartPool[];
  readonly recipes: readonly string[];
  readonly blockedSpawnRadiusMetres: number;
  readonly spawnAttemptsPerFrame: number;
}

/** Ordinary new-character reentry: the shared starting kit, recipes and respawn search parameters. */
export const reentry: Reentry = {
  id: 'ordinary_reentry',
  kit: [
    { id: 'jeans', item: 'jeans', count: 1, condition: 0.7, destination: { kind: 'worn' } },
    { id: 'sneakers', item: 'sneakers', count: 1, condition: 0.8, destination: { kind: 'worn' } },
    { id: 'hoodie', item: 'hoodie', count: 1, condition: 0.8, destination: { kind: 'worn' } },
    { id: 'beans', item: 'canned_beans', destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 } },
    { id: 'matches', item: 'matches', destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 } },
    { id: 'bandages', item: 'bandage', count: 2, destination: { kind: 'pocket', parent: 'jeans', pocket: 2 } },
  ],
  wounds: [],
  skills: {},
  attributes: {},
  abilities: [],
  pools: [],
  recipes: [
    'torch',
    'candle',
    'repair_kit',
    'repair_crowbar',
    'repair_brick',
    'repair_planks',
    'door_bar',
    'build_sawhorse',
    'make_rope',
    'assemble_fastener_pack',
    'rag_to_cloth_strip',
    ...constructionRecipes.recipes.map((recipe) => recipe.id),
    'cut_sheet_steel_torch',
    'cut_sheet_steel_saw',
    'cut_small_sheet_steel_torch',
    'cut_small_sheet_steel_saw',
    ...[...itemRecipes.recipes, ...meleeItems.recipes]
      .filter((recipe) => 'activation' in recipe && recipe.activation === 'sharpen')
      .map((recipe) => recipe.id),
  ],
  blockedSpawnRadiusMetres: 100,
  spawnAttemptsPerFrame: 16,
};
