import { createArcadeModel } from './arcadeModel.ts';
import type { ContactModelFactory } from './contactModel.ts';
import { createJointedModel } from './jointedModel.ts';
import { createRaycastModel } from './raycastModel.ts';

/** The contact models the spike compares, in the order the debug action cycles them. */
export const CONTACT_MODELS = {
  arcade: createArcadeModel,
  raycast: createRaycastModel,
  jointed: createJointedModel,
} as const satisfies Record<string, ContactModelFactory>;

export type ContactModelName = keyof typeof CONTACT_MODELS;

export const CONTACT_MODEL_NAMES = Object.keys(CONTACT_MODELS) as readonly ContactModelName[];
