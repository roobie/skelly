import { createArcadeModel } from './arcadeModel.ts';
import type { ContactModelFactory } from './contactModel.ts';
import { createRaycastModel } from './raycastModel.ts';

/** @internal Exported for tests, which run one scenario under each contact model. */
export const CONTACT_MODELS = {
  arcade: createArcadeModel,
  raycast: createRaycastModel,
} as const satisfies Record<string, ContactModelFactory>;

/** @internal Exported for tests. */
export type ContactModelName = keyof typeof CONTACT_MODELS;

/** @internal Exported for tests, which list the models in this order. */
export const CONTACT_MODEL_NAMES = Object.keys(CONTACT_MODELS) as readonly ContactModelName[];

/** A contact model with the name a save of its state is read back by. */
export interface NamedContactModel {
  readonly name: ContactModelName;
  readonly create: ContactModelFactory;
}
