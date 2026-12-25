import type { Vec3 } from './coords.ts';
import type { RecipeDef } from './schema.ts';
import type { Facing } from './templates.ts';

/** A door's face: the facing side is the front. */
export type DoorSide = 'front' | 'back';

export type WorldDestination =
  | { kind: 'cell'; pos: Vec3 }
  | { kind: 'run'; pos: Vec3; axis: 'x' | 'z'; length: number }
  | { kind: 'entity'; pos: Vec3; facing: Facing }
  | { kind: 'opening'; uid: number; side: DoorSide };
export const copyWorldDestination = (destination: WorldDestination): WorldDestination => {
  switch (destination.kind) {
    case 'cell':
      return { kind: 'cell', pos: [...destination.pos] };
    case 'run':
      return { kind: 'run', pos: [...destination.pos], axis: destination.axis, length: destination.length };
    case 'entity':
      return { kind: 'entity', pos: [...destination.pos], facing: destination.facing };
    default:
      return { kind: 'opening', uid: destination.uid, side: destination.side };
  }
};

export const validWorldDestination = (destination: WorldDestination | undefined, recipe: RecipeDef): boolean => {
  if ('item' in recipe.result) {
    return destination === undefined;
  }
  if ('boarding' in recipe.result || destination?.kind === 'opening') {
    return (
      'boarding' in recipe.result &&
      destination?.kind === 'opening' &&
      Number.isSafeInteger(destination.uid) &&
      destination.uid > 0 &&
      (destination.side === 'front' || destination.side === 'back')
    );
  }
  return Boolean(
    destination &&
      Array.isArray(destination.pos) &&
      destination.pos.length === 3 &&
      destination.pos.every((value) => Number.isFinite(value) && Math.abs(value) < Number.MAX_SAFE_INTEGER) &&
      ('block' in recipe.result
        ? destination.pos.every(Number.isSafeInteger) &&
          (recipe.facingBlocks
            ? destination.kind === 'run' &&
              (destination.axis === 'x' || destination.axis === 'z') &&
              Number.isSafeInteger(destination.length) &&
              destination.length > 0
            : destination.kind === 'cell')
        : destination.kind === 'entity' && ['n', 's', 'e', 'w'].includes(destination.facing)),
  );
};

const scaledRunRecipes = new WeakMap<RecipeDef, { readonly source: RecipeDef; readonly scale: bigint }>();

export const recipeForDestination = (recipe: RecipeDef, destination?: WorldDestination): RecipeDef => {
  if (
    destination?.kind !== 'run' ||
    !recipe.facingBlocks ||
    !Number.isSafeInteger(destination.length) ||
    destination.length <= 0
  ) {
    return recipe;
  }
  const base = scaledRunRecipes.get(recipe);
  const source = base?.source ?? recipe;
  const scale = (base?.scale ?? 1n) * BigInt(destination.length);
  const scaled: RecipeDef = {
    ...recipe,
    timeGameMinutes: (recipe.timeGameMinutes * destination.length) as RecipeDef['timeGameMinutes'],
    components: recipe.components.map((group) =>
      group.map((input) =>
        'item' in input
          ? { ...input, count: input.count * destination.length }
          : { ...input, volumeMicrolitres: input.volumeMicrolitres * destination.length },
      ),
    ),
  };
  scaledRunRecipes.set(scaled, { source, scale });
  return scaled;
};

/** Exact item component requirement in bigint, preserving precision for run-scaled recipes above MAX_SAFE_INTEGER. */
export const exactComponentCount = (recipe: RecipeDef, groupIndex: number, altIndex: number): bigint => {
  const scaled = scaledRunRecipes.get(recipe);
  const input = (scaled?.source ?? recipe).components[groupIndex]![altIndex]!;
  if (!('item' in input)) {
    throw new Error('Expected item component');
  }
  return BigInt(input.count) * (scaled?.scale ?? 1n);
};

/** Exact liquid component demand in bigint microlitres, preserving precision for run-scaled recipes. */
export const exactLiquidVolume = (recipe: RecipeDef, groupIndex: number, altIndex: number): bigint => {
  const scaled = scaledRunRecipes.get(recipe);
  const input = (scaled?.source ?? recipe).components[groupIndex]![altIndex]!;
  if (!('liquid' in input)) {
    throw new Error('Expected liquid component');
  }
  return BigInt(input.volumeMicrolitres) * (scaled?.scale ?? 1n);
};

export interface PlacementBox {
  pos: Vec3;
  size: Vec3;
}
/** All cell-based consumers reserve the cells touched by a finer entity box. */

export function* placementCells({ pos, size }: PlacementBox): Generator<Vec3> {
  for (let x = Math.floor(pos[0]); x < Math.ceil(pos[0] + size[0]); x++) {
    for (let y = Math.floor(pos[1]); y < Math.ceil(pos[1] + size[1]); y++) {
      for (let z = Math.floor(pos[2]); z < Math.ceil(pos[2] + size[2]); z++) {
        yield [x, y, z];
      }
    }
  }
}
