import { modelMassKg } from '@skelly/thing-core/mass';
import type { ModelParts } from '@skelly/thing-core/schema';
import { piecesOf } from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import type { ModelDef } from './schema.ts';

/** The parts that are the model's own body, which its item weighs by. */
export const modelBodyParts = (model: ModelDef): ModelParts => {
  const { parts } = model;
  if (parts === undefined) {
    throw new Error(`Atom model ${model.id} has no assembly parts`);
  }
  // Baked replaceable geometry is owned by the fitted child item, even when that slot is empty.
  const replaced = new Set([
    ...(model.gun?.attachments ?? []).map((part) => part.node),
    ...Object.values(model.gun?.slots ?? {}).flatMap((slot) => (slot ? [slot.node] : [])),
  ]);
  return Object.fromEntries(
    Object.entries(parts).filter(([, part]) => part.node === undefined || !replaced.has(part.node)),
  );
};

export const modelBodyMassKg = (model: ModelDef): number => modelMassKg({ parts: modelBodyParts(model) });

/** Where masses balance: each centre weighted by its mass, or the origin when they weigh nothing. */
export const massCentre = (
  masses: readonly { readonly massKg: number; readonly centreOfMass: Readonly<Vec3> }[],
): Vec3 => {
  const total = masses.reduce((sum, { massKg }) => sum + massKg, 0);
  const moment = (axis: 0 | 1 | 2) =>
    masses.reduce((sum, { massKg, centreOfMass }) => sum + massKg * centreOfMass[axis], 0) / (total || 1);
  return [moment(0), moment(1), moment(2)];
};

/** How many of a body's boxes and pieces one model part gave, so a reader can take them part by part. */
export interface ModelPartShape {
  readonly part: string;
  readonly boxes: number;
  readonly pieces: number;
}

export const modelPartShapes = (parts: Readonly<ModelParts>): ModelPartShape[] =>
  Object.entries(parts).map(([part, shape]) => ({
    part,
    boxes: shape.collision?.length ?? 0,
    pieces: piecesOf(shape).length,
  }));
