import { createArcadeModel } from './arcadeModel.ts';
import type { ContactModelFactory } from './contactModel.ts';
import { createRaycastModel } from './raycastModel.ts';

/** The contact models, in the order the bench cycles them. */
export const CONTACT_MODELS = {
  arcade: createArcadeModel,
  raycast: createRaycastModel,
} as const satisfies Record<string, ContactModelFactory>;

export type ContactModelName = keyof typeof CONTACT_MODELS;

export const CONTACT_MODEL_NAMES = Object.keys(CONTACT_MODELS) as readonly ContactModelName[];
