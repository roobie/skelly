import { createArcadeModel } from './arcadeModel.ts';
import type { ContactModelFactory } from './contactModel.ts';
import { createRaycastModel } from './raycastModel.ts';

/** The contact models, in a fixed order, which whatever cycles or lists them keeps. */
export const CONTACT_MODELS = {
  arcade: createArcadeModel,
  raycast: createRaycastModel,
} as const satisfies Record<string, ContactModelFactory>;

export type ContactModelName = keyof typeof CONTACT_MODELS;

export const CONTACT_MODEL_NAMES = Object.keys(CONTACT_MODELS) as readonly ContactModelName[];

/** A contact model with the name a save of its state is read back by. */
export interface NamedContactModel {
  readonly name: ContactModelName;
  readonly create: ContactModelFactory;
}

export const contactModelNamed = (name: ContactModelName): NamedContactModel => ({
  name,
  create: CONTACT_MODELS[name],
});
