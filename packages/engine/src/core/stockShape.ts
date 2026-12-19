import type { BlockEntity } from './blockEntities.ts';
import type { FurnitureDef } from './schema.ts';

export type ShapeBox = NonNullable<FurnitureDef['shape']>[number];

/** The stock look a piece draws at its fill: the last step whose share its pockets' item count reaches. */
export const stockShapeStep = (entity: Pick<BlockEntity, 'pockets'>, def: FurnitureDef): number => {
  const look = def.stockAppearance;
  if (!look) {
    return 0;
  }
  const count = (entity.pockets ?? []).flat().reduce((sum, { item }) => sum + item.count, 0);
  const share = Math.min(1, count / look.fullCount);
  return look.steps.findLastIndex(({ from }) => share >= from);
};

/** The body boxes a piece draws at stock `step`, or its own shape when it has no stock look. */
export const shapeAtStep = (def: FurnitureDef, step: number): readonly ShapeBox[] | undefined =>
  def.stockAppearance ? def.stockAppearance.steps[step]!.shape : def.shape;
