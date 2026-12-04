import type { DirectedEffect } from '../modifiers.ts';
import { attributeFeeds } from './attributes.ts';
import { skillFeeds } from './skillFeeds.ts';

export const effectFeeds = (effect: DirectedEffect) => ({
  attributes: attributeFeeds(effect),
  skills: skillFeeds(effect),
});
